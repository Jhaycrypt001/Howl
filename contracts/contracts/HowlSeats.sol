// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {FHE, ebool, euint64} from "@fhevm/solidity/lib/FHE.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {MessageHashUtils} from "@openzeppelin/contracts/utils/cryptography/MessageHashUtils.sol";
import {IHowl} from "./IHowl.sol";
import {Phase, Seat, SeatPass, SeatState, SEATS, STAKE, Table} from "./HowlTypes.sol";

/// @notice Taking, confirming and giving up seats. Runs inside Howl (delegatecall), so storage,
///         FHE permissions and msg.sender are Howl's.
///
///         A confidential transfer never fails when the sender is short: it silently moves 0. So a
///         stake only makes a seat Pending. The contract checks `amount == 10 cUSDT` under
///         encryption, publishes that one bit, and the seat is Confirmed only by a KMS-signed proof
///         that the bit is true. A false bit makes cUSDT refund whatever moved, in the same transfer.
library HowlSeats {
    bytes32 internal constant SEAT_PASS_TYPEHASH =
        keccak256("SeatPass(uint256 table,address player,bytes32 xIdHash,bool isBot,uint64 deadline)");

    /// @dev Called from Howl.onConfidentialTransferReceived; msg.sender is cUSDT.
    function take(
        Table storage t,
        uint256 id,
        address player,
        euint64 amount,
        SeatPass memory pass,
        address passSigner,
        bytes32 domainSeparator
    ) external returns (ebool ok) {
        if (t.phase != Phase.Filling) revert IHowl.TableNotFilling();
        if (t.seatOf[player] != 0) revert IHowl.AlreadySeated();
        if (t.taken == SEATS) revert IHowl.TableFull();

        uint8 s;
        while (t.seats[s].state != SeatState.Empty) s++;

        bool blind;
        if (pass.signature.length != 0) {
            if (block.timestamp > pass.deadline) revert IHowl.SeatPassExpired();
            bytes32 digest = MessageHashUtils.toTypedDataHash(
                domainSeparator,
                keccak256(abi.encode(SEAT_PASS_TYPEHASH, id, player, pass.xIdHash, pass.isBot, pass.deadline))
            );
            (address signer, ECDSA.RecoverError err, ) = ECDSA.tryRecover(digest, pass.signature);
            if (err != ECDSA.RecoverError.NoError || signer != passSigner || pass.xIdHash == 0) {
                revert IHowl.SeatPassInvalid();
            }
            if (t.xIdUsed[pass.xIdHash]) revert IHowl.XAccountAlreadySeated();
            if (pass.isBot && !t.botsFill) revert IHowl.NoBotsAtThisTable();
            t.xIdUsed[pass.xIdHash] = true;
            t.xIds[s] = pass.xIdHash;
            blind = pass.isBot;
        } else if (t.verified) {
            revert IHowl.SeatPassRequired();
        }

        t.seats[s] = Seat({player: player, state: SeatState.Pending, blind: blind, paid: false, sealedMask: 0, owed: 0});
        t.seatOf[player] = s + 1;
        t.taken++;

        ok = FHE.eq(amount, STAKE);
        FHE.allowThis(ok); // cUSDT requires the receiver to hold the handle it returns
        FHE.allowTransient(ok, msg.sender); // cUSDT computes the refund from it
        FHE.makePubliclyDecryptable(ok); // the seat waits on this one bit, never on the amount
        t.secrets[s].stakeOk = ok;
        emit IHowl.SeatTaken(id, s, player, blind, FHE.toBytes32(ok));
    }

    /// @return full True when this was the 15th confirmed seat: Howl deals in the same transaction.
    function confirm(
        Table storage t,
        uint256 id,
        uint8 s,
        bytes calldata cleartexts,
        bytes calldata proof
    ) external returns (bool full) {
        if (t.phase != Phase.Filling) revert IHowl.TableNotFilling();
        if (s >= SEATS) revert IHowl.BadSeatRange();
        Seat storage seat = t.seats[s];
        if (seat.state != SeatState.Pending) revert IHowl.SeatNotPending();

        bytes32[] memory handles = new bytes32[](1);
        handles[0] = FHE.toBytes32(t.secrets[s].stakeOk);
        FHE.checkSignatures(handles, cleartexts, proof);

        address player = seat.player;
        if (abi.decode(cleartexts, (bool))) {
            seat.state = SeatState.Confirmed;
            emit IHowl.SeatConfirmed(id, s, player);
            return ++t.confirmed == SEATS;
        }
        _free(t, s);
        emit IHowl.SeatRefused(id, s, player);
    }

    /// @dev Howl sends the 10 cUSDT back after this returns.
    function leave(Table storage t, uint256 id, address player) external {
        if (t.phase != Phase.Filling) revert IHowl.TableNotFilling();
        uint8 n = t.seatOf[player];
        if (n == 0) revert IHowl.NotSeated();
        uint8 s = n - 1;
        if (t.seats[s].state != SeatState.Confirmed) revert IHowl.StakeNotConfirmed();
        t.confirmed--;
        _free(t, s);
        emit IHowl.SeatLeft(id, s, player);
    }

    function _free(Table storage t, uint8 s) private {
        delete t.seatOf[t.seats[s].player];
        bytes32 xId = t.xIds[s];
        if (xId != 0) {
            delete t.xIdUsed[xId];
            delete t.xIds[s];
        }
        delete t.seats[s];
        t.secrets[s].stakeOk = ebool.wrap(0);
        t.taken--;
    }
}

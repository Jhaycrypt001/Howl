// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {FHE, euint8, euint64} from "@fhevm/solidity/lib/FHE.sol";
import {IERC7984} from "@openzeppelin/confidential-contracts/interfaces/IERC7984.sol";
import {IHowl} from "./IHowl.sol";
import {HowlPayout} from "./HowlPayout.sol";
import {MOONS, nightEnd, Phase, revealList, Seat, SeatState, SEATS, STAKE, Table} from "./HowlTypes.sol";

/// @notice The reveal, the settlement and the payouts. Runs inside Howl (delegatecall).
library HowlEnd {
    /// @notice Once Moon 3 has set, makes the results publicly decryptable: the wolves' seats,
    ///         how many villagers found each, every seat's points, and every accusation (so anyone
    ///         can recompute the scores from scratch). Cards stay private.
    function beginReveal(Table storage t, uint256 id) external {
        if (t.phase != Phase.Night) revert IHowl.NotInPlay();
        if (block.timestamp < nightEnd(t)) revert IHowl.NightNotOver();
        t.phase = Phase.Revealing;

        bytes32[] memory list = revealList(t);
        for (uint256 i; i < list.length; i++) FHE.makePubliclyDecryptable(euint8.wrap(list[i]));
        for (uint256 s; s < SEATS; s++) {
            for (uint256 m; m < MOONS; m++) {
                euint8 pick = t.secrets[s].picks[m];
                if (FHE.isInitialized(pick)) FHE.makePubliclyDecryptable(pick);
            }
        }
        emit IHowl.RevealBegun(id);
    }

    /// @notice Takes the KMS-signed cleartexts of revealList(), checks the signatures, and writes
    ///         what every seat is owed using HowlPayout (the mirror of shared/src/payout.ts).
    /// @return house This table's fee plus rounding dust.
    function settle(
        Table storage t,
        uint256 id,
        bytes calldata cleartexts,
        bytes calldata proof
    ) external returns (uint64 house) {
        if (t.phase != Phase.Revealing) revert IHowl.NotRevealing();
        bytes32[] memory list = revealList(t);
        FHE.checkSignatures(list, cleartexts, proof);

        uint8 wolfA = _word(cleartexts, 0);
        uint8 wolfB = _word(cleartexts, 1);
        uint8 foundA;
        uint8 foundB;
        uint8[SEATS] memory points;
        if (list.length > 2) {
            foundA = _word(cleartexts, 2);
            foundB = _word(cleartexts, 3);
            uint256 next = 4;
            for (uint256 s; s < SEATS; s++) {
                if (t.seats[s].sealedMask != 0) points[s] = _word(cleartexts, next++);
            }
        }

        uint64[SEATS] memory owed;
        (owed, house) = HowlPayout.split(points, wolfA, wolfB, foundA, foundB);
        for (uint256 s; s < SEATS; s++) t.seats[s].owed = owed[s];
        t.wolfA = wolfA;
        t.wolfB = wolfB;
        t.house = house;
        t.phase = Phase.Settled;
        emit IHowl.Settled(id, wolfA, wolfB, house);
    }

    /// @notice Sends what seats [from, to) are owed: winnings after settle(), or the full stake back
    ///         after cancel() or abort(). Each seat is handled once; seats owed nothing are skipped.
    function pay(Table storage t, uint256 id, uint8 from, uint8 to, address token) external {
        Phase phase = t.phase;
        if (phase != Phase.Settled && phase != Phase.Cancelled && phase != Phase.Aborted) revert IHowl.NothingToPay();
        if (from >= to || to > SEATS) revert IHowl.BadSeatRange();
        for (uint8 s = from; s < to; s++) {
            Seat storage seat = t.seats[s];
            if (seat.paid || seat.state == SeatState.Empty) continue;
            seat.paid = true; // before the transfer
            if (phase == Phase.Settled) {
                uint64 owed = seat.owed;
                if (owed == 0) continue;
                send(token, seat.player, FHE.asEuint64(owed));
                emit IHowl.Paid(id, s, seat.player, owed);
            } else {
                euint64 back = FHE.asEuint64(STAKE);
                // A stake still being checked comes back only if it really was 10 cUSDT; if it
                // wasn't, cUSDT already returned it the moment it arrived.
                if (seat.state == SeatState.Pending) back = FHE.select(t.secrets[s].stakeOk, back, FHE.asEuint64(0));
                send(token, seat.player, back);
                emit IHowl.Refunded(id, s, seat.player);
            }
        }
    }

    /// Sends cUSDT this contract holds. cUSDT must be allowed to use the amount's handle.
    function send(address token, address to, euint64 amount) internal {
        FHE.allowTransient(amount, token);
        IERC7984(token).confidentialTransfer(to, amount);
    }

    /// The i-th value of the ABI-encoded cleartexts (each one a 32-byte word holding a uint8).
    function _word(bytes calldata cleartexts, uint256 i) private pure returns (uint8) {
        return uint8(uint256(bytes32(cleartexts[i * 32:(i + 1) * 32])));
    }
}

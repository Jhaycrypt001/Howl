// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {FHE, ebool, euint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaEthereumConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {IERC7984} from "@openzeppelin/confidential-contracts/interfaces/IERC7984.sol";
import {IERC7984Receiver} from "@openzeppelin/confidential-contracts/interfaces/IERC7984Receiver.sol";

/// @title Stage 0 probe 2: the short stake
/// @notice A confidential transfer never reverts when the sender is short: it silently moves 0.
///         So a seat can never be granted just because a transfer went through. This probe takes the
///         stake with confidentialTransferAndCall, checks `amount == 10 cUSDT` under encryption, hands
///         the token that check (a false check makes the token refund whatever moved), and only seats
///         the player once the check has been publicly decrypted and proven true.
contract ProbeStake is ZamaEthereumConfig, IERC7984Receiver {
    uint64 public constant STAKE = 10_000_000; // 10 cUSDT, 6 decimals

    address public immutable token;

    struct Pending {
        ebool ok;
        bool open;
    }

    mapping(address => Pending) private _pending;
    mapping(address => bool) public seated;
    uint256 public seatedCount;
    uint256 public refusedCount;

    event StakeReceived(address indexed from, bytes32 okHandle);
    event SeatConfirmed(address indexed from);
    event SeatRefused(address indexed from);
    event PotRevealed(bytes32 handle);

    constructor(address token_) {
        token = token_;
    }

    function onConfidentialTransferReceived(
        address,
        address from,
        euint64 amount,
        bytes calldata
    ) external returns (ebool) {
        require(msg.sender == token, "only cUSDT");
        require(!_pending[from].open && !seated[from], "already staked");

        ebool ok = FHE.eq(amount, STAKE);
        FHE.allowThis(ok); // the token requires the receiver to hold the returned handle
        FHE.allowTransient(ok, msg.sender); // the token computes the refund from it
        FHE.makePubliclyDecryptable(ok); // the seat waits on this one bit, never on the amount
        _pending[from] = Pending(ok, true);

        emit StakeReceived(from, FHE.toBytes32(ok));
        return ok;
    }

    function pendingOf(address who) external view returns (ebool ok, bool open) {
        Pending memory p = _pending[who];
        return (p.ok, p.open);
    }

    /// @notice Anyone may settle a pending stake with the KMS-signed answer to "was it exactly 10?".
    function confirmSeat(address who, bytes calldata abiEncodedCleartexts, bytes calldata decryptionProof) external {
        Pending memory p = _pending[who];
        require(p.open, "nothing pending");
        bytes32[] memory handles = new bytes32[](1);
        handles[0] = FHE.toBytes32(p.ok);
        FHE.checkSignatures(handles, abiEncodedCleartexts, decryptionProof);
        delete _pending[who];

        if (abi.decode(abiEncodedCleartexts, (bool))) {
            seated[who] = true;
            seatedCount++;
            emit SeatConfirmed(who);
        } else {
            refusedCount++;
            emit SeatRefused(who); // the token already refunded whatever moved
        }
    }

    /// @notice Probe only: opens this contract's cUSDT balance so the test can check the pot.
    function revealPot() external returns (euint64 pot) {
        pot = IERC7984(token).confidentialBalanceOf(address(this));
        FHE.makePubliclyDecryptable(pot);
        emit PotRevealed(FHE.toBytes32(pot));
    }
}

// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {FHE, ebool, euint8, euint64, externalEuint8} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaEthereumConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {IERC7984Receiver} from "@openzeppelin/confidential-contracts/interfaces/IERC7984Receiver.sol";
import {IHowl} from "./IHowl.sol";
import {HowlEnd} from "./HowlEnd.sol";
import {HowlNight} from "./HowlNight.sol";
import {HowlSeats} from "./HowlSeats.sol";
import "./HowlTypes.sol";

/// @title Howl: 15 players, 2 hidden werewolves, 3 moons, 10 cUSDT a seat.
/// @notice The referee. It deals encrypted roles nobody can read but their owner, scores encrypted
///         accusations without ever seeing a role, and pays out from results anyone can verify.
///
///         Life of a table:
///           createTable -> 15 stakes (cUSDT transferAndCall) -> confirmSeat x15 (the 15th deals)
///           -> 60 s grace -> Moon 1, 2, 3 by the clock, one seal() per player per moon
///           -> beginReveal -> settle (KMS-signed results) -> pay
///         An unfilled table can be cancelled after 24 h, and an unsettled game aborted 24 h after
///         Moon 3 sets; both refund every stake in full.
///
///         The owner can withdraw the house's cut, rotate the seat-pass signer, and stop new tables
///         from opening. Nothing else: no access to running tables, stakes, roles or payouts.
contract Howl is IHowl, IERC7984Receiver, ZamaEthereumConfig, Ownable {
    /// Zama's confidential USDT.
    address public immutable token;
    /// EIP-712 domain for seat passes: name "Howl", version "1", this chain, this contract.
    bytes32 public immutable seatPassDomain;

    address public passSigner;
    bool public newTablesPaused;
    /// Fees plus rounding dust from settled tables, not yet withdrawn.
    uint64 public houseBalance;
    uint256 public tableCount;
    /// Howl's read-only functions (HowlViews). See fallback(). Tables live at TABLES_SLOT.
    address public immutable views;

    constructor(address token_, address passSigner_, address views_, address owner_) Ownable(owner_) {
        if (token_ == address(0) || passSigner_ == address(0) || views_ == address(0)) revert ZeroAddress();
        token = token_;
        views = views_;
        passSigner = passSigner_;
        seatPassDomain = keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                keccak256("Howl"),
                keccak256("1"),
                block.chainid,
                address(this)
            )
        );
        emit PassSignerSet(passSigner_);
    }

    // ----------------------------------------------------------------------------------------- tables

    /// @param name Up to 32 bytes of UTF-8.
    /// @param moonSecs How long each moon lasts: 60 to 3600 seconds.
    /// @param verified Every seat needs a seat pass (one seat per X account).
    /// @param botsFill Bots may take seats.
    function createTable(bytes32 name, uint32 moonSecs, bool verified, bool botsFill) external returns (uint256 id) {
        if (newTablesPaused) revert NewTablesArePaused();
        if (moonSecs < MIN_MOON_SECS || moonSecs > MAX_MOON_SECS) revert BadMoonLength();
        id = ++tableCount;
        Table storage t = tables()[id];
        t.creator = msg.sender;
        t.createdAt = uint40(block.timestamp);
        t.phase = Phase.Filling;
        t.moonSecs = moonSecs;
        t.verified = verified;
        t.botsFill = botsFill;
        t.name = name;
        emit TableCreated(id, msg.sender, name, moonSecs, verified, botsFill);
    }

    /// @notice The stake: cUSDT.confidentialTransferAndCall(howl, 10 cUSDT, abi.encode(table, pass)).
    ///         Takes the lowest free seat as Pending and returns the encrypted "exactly 10?" check;
    ///         cUSDT refunds the transfer in full if it is false.
    function onConfidentialTransferReceived(
        address,
        address from,
        euint64 amount,
        bytes calldata data
    ) external returns (ebool) {
        if (msg.sender != token) revert OnlyCusdt();
        (uint256 id, SeatPass memory pass) = abi.decode(data, (uint256, SeatPass));
        return HowlSeats.take(_table(id), id, from, amount, pass, passSigner, seatPassDomain);
    }

    /// @notice Anyone may confirm a pending seat with the KMS-signed answer to "was it exactly 10?".
    ///         The 15th confirmation deals the cards in the same transaction.
    function confirmSeat(uint256 id, uint8 seat, bytes calldata cleartexts, bytes calldata proof) external {
        Table storage t = _table(id);
        if (HowlSeats.confirm(t, id, seat, cleartexts, proof)) HowlNight.deal(t, id);
    }

    /// @notice Give up your seat before the table fills; your 10 cUSDT comes straight back.
    function leave(uint256 id) external {
        HowlSeats.leave(_table(id), id, msg.sender);
        _send(msg.sender, FHE.asEuint64(STAKE));
    }

    /// @notice Your accusation for the moon that is up: an encrypted seat number.
    function seal(uint256 id, externalEuint8 pick, bytes calldata proof) external {
        HowlNight.seal(_table(id), id, pick, proof);
    }

    /// @notice Anyone, once Moon 3 has set.
    function beginReveal(uint256 id) external {
        HowlEnd.beginReveal(_table(id), id);
    }

    /// @notice Anyone, with the KMS-signed cleartexts of revealHandles(id).
    function settle(uint256 id, bytes calldata cleartexts, bytes calldata proof) external {
        houseBalance += HowlEnd.settle(_table(id), id, cleartexts, proof);
    }

    /// @notice Anyone. Sends what seats [from, to) are owed: winnings after settle(), or the full
    ///         stake back after cancel() or abort(). Each seat is paid once.
    function pay(uint256 id, uint8 from, uint8 to) external {
        HowlEnd.pay(_table(id), id, from, to, token);
    }

    /// @notice Anyone, if the table hasn't filled 24 hours after it opened. Then pay() refunds.
    function cancel(uint256 id) external {
        Table storage t = _table(id);
        if (t.phase != Phase.Filling) revert TableNotFilling();
        if (block.timestamp < uint256(t.createdAt) + FILL_TIMEOUT_SECS) revert TooEarlyToCancel();
        t.phase = Phase.Cancelled;
        emit TableCancelled(id);
    }

    /// @notice Anyone, if the game isn't settled 24 hours after Moon 3 sets. Then pay() refunds
    ///         every stake in full; the house takes nothing.
    function abort(uint256 id) external {
        Table storage t = _table(id);
        if (t.phase != Phase.Night && t.phase != Phase.Revealing) revert NotInPlay();
        if (block.timestamp < nightEnd(t) + SETTLE_TIMEOUT_SECS) revert TooEarlyToAbort();
        t.phase = Phase.Aborted;
        emit TableAborted(id);
    }

    // ------------------------------------------------------------------------------------------ owner

    function withdrawHouse(address to) external onlyOwner {
        if (to == address(0)) revert ZeroAddress();
        uint64 amount = houseBalance;
        if (amount == 0) revert NothingToWithdraw();
        houseBalance = 0;
        _send(to, FHE.asEuint64(amount));
        emit HouseWithdrawn(to, amount);
    }

    function setPassSigner(address signer) external onlyOwner {
        if (signer == address(0)) revert ZeroAddress();
        passSigner = signer;
        emit PassSignerSet(signer);
    }

    /// @notice Stops new tables from opening. Tables already open or playing carry on untouched.
    function pauseNewTables(bool paused) external onlyOwner {
        newTablesPaused = paused;
        emit NewTablesPaused(paused);
    }

    // ------------------------------------------------------------------------------------------ reads

    /// @notice tableInfo, seatsOf, seatOf, handlesOf, revealHandles and rules live in HowlViews.sol:
    ///         call them here, at Howl's address, with HowlViews's ABI. This runs HowlViews's code
    ///         against Howl's storage. HowlViews has only view and pure functions and no fallback of
    ///         its own, and its address is fixed at deploy, so nothing reached through here can
    ///         change state.
    fallback() external {
        address v = views;
        assembly {
            calldatacopy(0, 0, calldatasize())
            let ok := delegatecall(gas(), v, 0, calldatasize(), 0, 0)
            returndatacopy(0, 0, returndatasize())
            if iszero(ok) {
                revert(0, returndatasize())
            }
            return(0, returndatasize())
        }
    }

    // -------------------------------------------------------------------------------------- internals

    function _table(uint256 id) private view returns (Table storage t) {
        t = tables()[id];
        if (t.phase == Phase.None) revert NoSuchTable();
    }

    function _send(address to, euint64 amount) private {
        HowlEnd.send(token, to, amount);
    }
}

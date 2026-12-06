// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

/// @notice Every event and error Howl can produce. Howl's libraries emit and revert with these
///         (`emit IHowl.X()`), so they all appear in Howl's ABI. shared/src/errors.ts gives each
///         error the sentence a player sees; a test fails if one is missing.
///         No event ever carries a card, a role or an accusation.
interface IHowl {
    event TableCreated(
        uint256 indexed table,
        address indexed creator,
        bytes32 name,
        uint32 moonSecs,
        bool verified,
        bool botsFill
    );
    /// A stake arrived. `stakeCheck` is the encrypted "was it exactly 10 cUSDT?" anyone may decrypt.
    event SeatTaken(uint256 indexed table, uint8 seat, address indexed player, bool blind, bytes32 stakeCheck);
    event SeatConfirmed(uint256 indexed table, uint8 seat, address indexed player);
    /// The stake wasn't exactly 10 cUSDT; cUSDT already sent back whatever moved.
    event SeatRefused(uint256 indexed table, uint8 seat, address indexed player);
    event SeatLeft(uint256 indexed table, uint8 seat, address indexed player);
    event Dealt(uint256 indexed table, uint40 dealtAt);
    event Sealed(uint256 indexed table, uint8 seat, uint8 moon);
    event RevealBegun(uint256 indexed table);
    event Settled(uint256 indexed table, uint8 wolfA, uint8 wolfB, uint64 house);
    event Paid(uint256 indexed table, uint8 seat, address indexed player, uint64 amount);
    event Refunded(uint256 indexed table, uint8 seat, address indexed player);
    event TableCancelled(uint256 indexed table);
    event TableAborted(uint256 indexed table);
    event HouseWithdrawn(address indexed to, uint64 amount);
    event PassSignerSet(address indexed signer);
    event NewTablesPaused(bool paused);

    error NewTablesArePaused();
    error BadMoonLength();
    error NoSuchTable();
    error OnlyCusdt();
    error TableNotFilling();
    error TableFull();
    error AlreadySeated();
    error SeatPassRequired();
    error SeatPassExpired();
    error SeatPassInvalid();
    error XAccountAlreadySeated();
    error NoBotsAtThisTable();
    error SeatNotPending();
    error NotSeated();
    error StakeNotConfirmed();
    error NotInPlay();
    error MoonNotRisen();
    error NightIsOver();
    error AlreadySealedThisMoon();
    error NightNotOver();
    error NotRevealing();
    error NothingToPay();
    error BadSeatRange();
    error TooEarlyToCancel();
    error TooEarlyToAbort();
    error NothingToWithdraw();
    error ZeroAddress();
}

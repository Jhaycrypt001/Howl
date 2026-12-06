// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {ebool, euint8} from "@fhevm/solidity/lib/FHE.sol";

// The rules of Howl. shared/src/rules.ts holds the same numbers; a test reads them back from
// Howl.rules() and fails if the two ever drift apart.

uint8 constant SEATS = 15;
uint8 constant WOLVES = 2;
uint8 constant VILLAGERS = SEATS - WOLVES;

// Every seat costs exactly 10 cUSDT (6 decimals). A full table's pot is 150 cUSDT.
uint64 constant STAKE = 10_000_000;
uint256 constant POT = uint256(STAKE) * SEATS;

// The house keeps 10% of the pot plus any rounding dust.
uint256 constant HOUSE_BPS = 1_000;
// Of the rest, villagers share 75% by points and wolves share 25% by villagers fooled.
uint256 constant VILLAGER_SHARE_PCT = 75;

// Three moons; a first hit on a wolf scores 3 on Moon 1, 2 on Moon 2, 1 on Moon 3 (4 - moon).
uint8 constant MOONS = 3;

// After the deal, 60 seconds to read your card before Moon 1 rises.
uint32 constant GRACE_SECS = 60;
uint32 constant MIN_MOON_SECS = 60;
uint32 constant MAX_MOON_SECS = 3_600;

// An unfilled table can be cancelled by anyone 24 hours after it opened.
uint32 constant FILL_TIMEOUT_SECS = 86_400;
// A game not settled 24 hours after Moon 3 sets can be aborted by anyone.
uint32 constant SETTLE_TIMEOUT_SECS = 86_400;

// Signed by Howl's server: one seat per X account per table. Sent as the stake transfer's data,
// abi.encode(uint256 table, SeatPass pass). A table without `verified` takes an empty pass.
struct SeatPass {
    /// keccak256 of the X account id (or of a bot's own id). Never 0.
    bytes32 xIdHash;
    /// A bot seat: the contract makes its card readable by nobody.
    bool isBot;
    /// Unix seconds after which the pass is refused.
    uint64 deadline;
    /// EIP-712 signature over SeatPass(uint256 table,address player,bytes32 xIdHash,bool isBot,uint64 deadline).
    bytes signature;
}

enum Phase {
    None, // no table with this number
    Filling, // taking stakes
    Night, // dealt; the three moons run by the clock
    Revealing, // Moon 3 has set; results are publicly decryptable
    Settled, // payouts written; pay() sends them
    Cancelled, // never filled; pay() refunds every stake
    Aborted // never settled; pay() refunds every stake, no fee
}

enum SeatState {
    Empty,
    Pending, // stake received; waiting for the proof that it was exactly 10 cUSDT
    Confirmed
}

/// One seat, public. Exactly one storage slot.
struct Seat {
    address player;
    SeatState state;
    /// A bot seat. Nobody, not even the bot, may read its card.
    bool blind;
    /// pay() has handled this seat.
    bool paid;
    /// Bit (moon - 1) is set once the seat has sealed an accusation that moon.
    uint8 sealedMask;
    /// What settle() decided this seat is owed, in cUSDT base units.
    uint64 owed;
}

/// One seat's encrypted state.
struct Secrets {
    /// Was the stake exactly 10 cUSDT? Made publicly decryptable; nothing else about the stake is.
    ebool stakeOk;
    /// 0 = villager, 1..15 = wolf, and the value is the partner's seat + 1.
    euint8 card;
    /// Points so far. Readable by nobody until the reveal.
    euint8 points;
    /// Has this seat already found wolf A / wolf B?
    ebool hasA;
    ebool hasB;
    /// The accusation sealed on each moon. Readable by the seat's own player.
    euint8[3] picks;
}

struct Table {
    address creator;
    uint40 createdAt;
    uint40 dealtAt;
    Phase phase;
    /// Seats Pending or Confirmed.
    uint8 taken;
    uint8 confirmed;
    uint32 moonSecs;
    /// Every seat needs a seat pass from Howl's server (one seat per X account).
    bool verified;
    /// Bots may take seats (with a pass flagged isBot).
    bool botsFill;
    /// The wolves' seats, written by settle().
    uint8 wolfA;
    uint8 wolfB;
    /// This table's fee plus rounding dust, written by settle().
    uint64 house;
    bytes32 name;
    euint8 eWolfA;
    euint8 eWolfB;
    /// How many villagers have found wolf A / wolf B.
    euint8 eFoundA;
    euint8 eFoundB;
    Seat[SEATS] seats;
    Secrets[SEATS] secrets;
    /// The X account (hashed) holding each seat, so a refused or leaving seat frees it again.
    bytes32[SEATS] xIds;
    mapping(bytes32 xIdHash => bool) xIdUsed;
    /// Seat number + 1, so 0 means "not seated".
    mapping(address player => uint8) seatOf;
}

/// The moon at `time`: 0 during the grace minute, 1..3 while that moon is up, 4 once Moon 3 has set.
function moonAt(Table storage t, uint256 time) view returns (uint8) {
    uint256 graceEnd = uint256(t.dealtAt) + GRACE_SECS;
    if (time < graceEnd) return 0;
    uint256 moon = (time - graceEnd) / t.moonSecs + 1;
    return moon > MOONS ? MOONS + 1 : uint8(moon);
}

/// When Moon 3 sets.
function nightEnd(Table storage t) view returns (uint256) {
    return uint256(t.dealtAt) + GRACE_SECS + uint256(MOONS) * t.moonSecs;
}

/// The handles beginReveal() opens and settle() checks, in the order the cleartexts decode:
///   wolf A's seat, wolf B's seat,
///   then, if anyone sealed at all: how many villagers found A, how many found B,
///   then the points of every seat that sealed at least once, in seat order.
/// A seat that never sealed has 0 points, which its public sealedMask already proves, so its
/// (never created) points handle is left out. Every handle in the list is distinct.
function revealList(Table storage t) view returns (bytes32[] memory list) {
    uint256 sealers;
    for (uint256 s; s < SEATS; s++) if (t.seats[s].sealedMask != 0) sealers++;
    list = new bytes32[](sealers == 0 ? 2 : 4 + sealers);
    list[0] = euint8.unwrap(t.eWolfA);
    list[1] = euint8.unwrap(t.eWolfB);
    if (sealers == 0) return list;
    list[2] = euint8.unwrap(t.eFoundA);
    list[3] = euint8.unwrap(t.eFoundB);
    uint256 k = 4;
    for (uint256 s; s < SEATS; s++) {
        if (t.seats[s].sealedMask != 0) list[k++] = euint8.unwrap(t.secrets[s].points);
    }
}

// Where every table lives: one ERC-7201 namespaced mapping. Howl, its libraries and HowlViews (which
// runs inside Howl through Howl's fallback) all reach the same storage through tables(), so no
// contract's layout depends on another's inheritance chain. A test recomputes this slot.
// keccak256(abi.encode(uint256(keccak256("howl.storage.tables")) - 1)) & ~bytes32(uint256(0xff))
bytes32 constant TABLES_SLOT = 0x91e3a2288a62db6999158e50697e6ec3528ca50976be0213a911d4bd7084b800;

/// @custom:storage-location erc7201:howl.storage.tables
function tables() pure returns (mapping(uint256 id => Table) storage $) {
    assembly {
        $.slot := TABLES_SLOT
    }
}

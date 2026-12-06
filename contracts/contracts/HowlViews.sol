// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {ebool, euint8} from "@fhevm/solidity/lib/FHE.sol";
import {IHowl} from "./IHowl.sol";
import "./HowlTypes.sol";

/// @title Howl's read-only functions.
/// @notice Deployed once and never called directly: Howl's fallback runs this code inside Howl
///         (delegatecall), against Howl's storage. Call these functions at Howl's address, e.g.
///         `getContractAt("HowlViews", howl)`. Called at this contract's own address they see an
///         empty world and every table reverts NoSuchTable.
///
///         They live here, not in Howl, because Sepolia caps a transaction at 16,777,216 gas and
///         Howl with its views would not deploy under it. Every function is view or pure, and the
///         contract has no fallback, so nothing reached through Howl's fallback can change state.
contract HowlViews {
    struct TableView {
        bytes32 name;
        address creator;
        Phase phase;
        uint32 moonSecs;
        bool verified;
        bool botsFill;
        uint8 taken;
        uint8 confirmed;
        uint40 createdAt;
        uint40 dealtAt;
        /// 0 = grace, 1..3 = that moon is up, 4 = Moon 3 has set. 0 until the deal.
        uint8 moon;
        /// When Moon 3 sets. 0 until the deal.
        uint256 nightEnd;
        /// Settled tables only.
        uint8 wolfA;
        uint8 wolfB;
        uint64 house;
    }

    function tableInfo(uint256 id) external view returns (TableView memory v) {
        Table storage t = _table(id);
        v.name = t.name;
        v.creator = t.creator;
        v.phase = t.phase;
        v.moonSecs = t.moonSecs;
        v.verified = t.verified;
        v.botsFill = t.botsFill;
        v.taken = t.taken;
        v.confirmed = t.confirmed;
        v.createdAt = t.createdAt;
        v.dealtAt = t.dealtAt;
        if (t.dealtAt != 0) {
            v.moon = moonAt(t, block.timestamp);
            v.nightEnd = nightEnd(t);
        }
        v.wolfA = t.wolfA;
        v.wolfB = t.wolfB;
        v.house = t.house;
    }

    function seatsOf(uint256 id) external view returns (Seat[SEATS] memory) {
        return _table(id).seats;
    }

    /// @return seated Whether `player` holds a seat (Pending or Confirmed) at this table.
    function seatOf(uint256 id, address player) external view returns (bool seated, uint8 seat) {
        uint8 n = _table(id).seatOf[player];
        return (n != 0, n == 0 ? 0 : n - 1);
    }

    /// @notice A seat's encrypted handles. Handles are public; who may decrypt them is not:
    ///         stakeCheck by anyone, card by the seat's own player (never a blind seat), picks by the
    ///         seat's own player, points by nobody until the reveal.
    function handlesOf(
        uint256 id,
        uint8 seat
    ) external view returns (ebool stakeCheck, euint8 card, euint8 points, euint8[MOONS] memory picks) {
        Secrets storage sec = _table(id).secrets[seat];
        return (sec.stakeOk, sec.card, sec.points, sec.picks);
    }

    /// @notice What settle() needs decrypted, in order. See revealList() in HowlTypes.sol.
    function revealHandles(uint256 id) external view returns (bytes32[] memory) {
        return revealList(_table(id));
    }

    /// @notice The rules, as compiled in. A test compares these with shared/src/rules.ts.
    function rules()
        external
        pure
        returns (
            uint8 seats,
            uint8 wolves,
            uint64 stake,
            uint256 houseBps,
            uint256 villagerSharePct,
            uint8 moons,
            uint32 graceSecs,
            uint32 minMoonSecs,
            uint32 maxMoonSecs,
            uint32 fillTimeoutSecs,
            uint32 settleTimeoutSecs
        )
    {
        return (
            SEATS,
            WOLVES,
            STAKE,
            HOUSE_BPS,
            VILLAGER_SHARE_PCT,
            MOONS,
            GRACE_SECS,
            MIN_MOON_SECS,
            MAX_MOON_SECS,
            FILL_TIMEOUT_SECS,
            SETTLE_TIMEOUT_SECS
        );
    }

    function _table(uint256 id) private view returns (Table storage t) {
        t = tables()[id];
        if (t.phase == Phase.None) revert IHowl.NoSuchTable();
    }
}

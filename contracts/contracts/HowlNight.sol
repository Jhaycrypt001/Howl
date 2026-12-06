// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {FHE, ebool, euint8, externalEuint8} from "@fhevm/solidity/lib/FHE.sol";
import {IHowl} from "./IHowl.sol";
import {moonAt, MOONS, Phase, Seat, Secrets, SEATS, Table} from "./HowlTypes.sol";

/// @notice The deal and the three moons. Runs inside Howl (delegatecall).
library HowlNight {
    /// @notice Draws 2 distinct wolves and deals 15 encrypted cards, in one transaction.
    ///         Card: 0 = villager, 1..15 = wolf, and the value is the partner's seat + 1.
    ///         Each card is readable only by its own player; a blind (bot) seat's by nobody.
    function deal(Table storage t, uint256 id) external {
        // 16-bit randomness keeps the modulo bias below 1 in 30,000.
        euint8 a = FHE.asEuint8(FHE.rem(FHE.randEuint16(), SEATS)); // 0..14
        euint8 k = FHE.asEuint8(FHE.rem(FHE.randEuint16(), SEATS - 1)); // 0..13
        // b = a + 1 + k, wrapped into 0..14, so b can never equal a.
        euint8 sum = FHE.add(a, FHE.add(k, 1)); // 1..28
        euint8 b = FHE.select(FHE.ge(sum, SEATS), FHE.sub(sum, SEATS), sum);

        euint8 aCard = FHE.add(b, 1); // wolf A is told B's seat
        euint8 bCard = FHE.add(a, 1); // wolf B is told A's seat
        euint8 zero = FHE.asEuint8(0);
        for (uint8 i; i < SEATS; i++) {
            euint8 card = FHE.select(FHE.eq(a, i), aCard, FHE.select(FHE.eq(b, i), bCard, zero));
            FHE.allowThis(card);
            Seat storage seat = t.seats[i];
            if (!seat.blind) FHE.allow(card, seat.player);
            t.secrets[i].card = card;
        }

        FHE.allowThis(a);
        FHE.allowThis(b);
        FHE.allowThis(zero);
        t.eWolfA = a;
        t.eWolfB = b;
        // Both counts start at 0 now, so every seat's first seal does exactly the same work.
        t.eFoundA = zero;
        t.eFoundB = zero;
        t.dealtAt = uint40(block.timestamp);
        t.phase = Phase.Night;
        emit IHowl.Dealt(id, uint40(block.timestamp));
    }

    /// @notice One encrypted accusation per moon. Scoring happens on encrypted data:
    ///         - only villagers score (a wolf's seal runs the same operations and scores 0);
    ///         - the first time a villager names a wolf it scores 3, 2 or 1 by moon;
    ///         - naming a wolf you've already found scores 0.
    ///         Nothing here branches on a secret, so every seal costs the same gas.
    function seal(Table storage t, uint256 id, externalEuint8 pick, bytes calldata proof) external {
        (uint8 s, uint8 moon) = _claimMoon(t);
        _score(t, t.secrets[s], FHE.fromExternal(pick, proof), moon);
        emit IHowl.Sealed(id, s, moon);
    }

    /// The caller's seat and the moon that is up, marking the moon as sealed for that seat.
    function _claimMoon(Table storage t) private returns (uint8 s, uint8 moon) {
        if (t.phase != Phase.Night) revert IHowl.NotInPlay();
        moon = moonAt(t, block.timestamp);
        if (moon == 0) revert IHowl.MoonNotRisen();
        if (moon > MOONS) revert IHowl.NightIsOver();
        uint8 n = t.seatOf[msg.sender];
        if (n == 0) revert IHowl.NotSeated();
        s = n - 1;
        Seat storage seat = t.seats[s];
        uint8 bit = uint8(1) << (moon - 1);
        if (seat.sealedMask & bit != 0) revert IHowl.AlreadySealedThisMoon();
        seat.sealedMask |= bit;
    }

    function _score(Table storage t, Secrets storage sec, euint8 target, uint8 moon) private {
        ebool villager = FHE.eq(sec.card, 0);
        ebool newA = FHE.and(FHE.and(FHE.eq(target, t.eWolfA), villager), FHE.not(sec.hasA));
        ebool newB = FHE.and(FHE.and(FHE.eq(target, t.eWolfB), villager), FHE.not(sec.hasB));
        // The wolves sit on different seats, so at most one of newA / newB is true.
        sec.hasA = FHE.or(sec.hasA, newA);
        sec.hasB = FHE.or(sec.hasB, newB);
        sec.points = FHE.add(sec.points, FHE.mul(FHE.asEuint8(FHE.or(newA, newB)), MOONS + 1 - moon));
        t.eFoundA = FHE.add(t.eFoundA, FHE.asEuint8(newA));
        t.eFoundB = FHE.add(t.eFoundB, FHE.asEuint8(newB));
        sec.picks[moon - 1] = target;

        FHE.allowThis(sec.hasA);
        FHE.allowThis(sec.hasB);
        FHE.allowThis(sec.points);
        FHE.allowThis(t.eFoundA);
        FHE.allowThis(t.eFoundB);
        FHE.allowThis(target);
        FHE.allow(target, msg.sender); // you may re-read your own accusation, and only yours
    }
}

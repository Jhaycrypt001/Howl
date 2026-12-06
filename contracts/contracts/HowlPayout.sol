// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {HOUSE_BPS, POT, SEATS, VILLAGER_SHARE_PCT, VILLAGERS} from "./HowlTypes.sol";

/// @notice How the pot is split. A mirror of shared/src/payout.ts; the test runs every endgame in
///         shared/fixtures/payouts.json through both and demands the same numbers to the last unit.
///
///         - The house takes 10% of the 150 cUSDT pot.
///         - Villagers share 75% of the rest in proportion to their points.
///         - Wolves share 25% of the rest in proportion to how many villagers each one fooled
///           (a villager "fooled" by a wolf is one who never found that wolf).
///         - If villagers scored no points at all, the villager pot goes to the wolves.
///         - If every villager found both wolves, the wolf pot goes to the villagers.
///         - Every share rounds down; the dust goes to the house.
library HowlPayout {
    uint256 internal constant FEE = (POT * HOUSE_BPS) / 10_000;
    uint256 internal constant VILLAGER_POT = ((POT - FEE) * VILLAGER_SHARE_PCT) / 100;
    uint256 internal constant WOLF_POT = POT - FEE - VILLAGER_POT;

    function split(
        uint8[SEATS] memory points,
        uint8 wolfA,
        uint8 wolfB,
        uint8 foundA,
        uint8 foundB
    ) internal pure returns (uint64[SEATS] memory payouts, uint64 house) {
        uint256 villagerPot = VILLAGER_POT;
        uint256 wolfPot = WOLF_POT;

        // Wolves never score, whatever the input says.
        points[wolfA] = 0;
        points[wolfB] = 0;
        uint256 totalPoints = _sum(points);
        uint256 fooledA = VILLAGERS - _min(foundA, VILLAGERS);
        uint256 fooledB = VILLAGERS - _min(foundB, VILLAGERS);

        if (totalPoints == 0) {
            wolfPot += villagerPot;
            villagerPot = 0;
        }
        if (fooledA + fooledB == 0) {
            villagerPot += wolfPot;
            wolfPot = 0;
        }

        for (uint256 seat; seat < SEATS; seat++) {
            if (points[seat] > 0) payouts[seat] = uint64((villagerPot * points[seat]) / totalPoints);
        }
        if (fooledA + fooledB > 0) {
            payouts[wolfA] = uint64((wolfPot * fooledA) / (fooledA + fooledB));
            payouts[wolfB] = uint64((wolfPot * fooledB) / (fooledA + fooledB));
        }

        uint256 paid;
        for (uint256 seat; seat < SEATS; seat++) paid += payouts[seat];
        house = uint64(POT - paid);
    }

    function _sum(uint8[SEATS] memory points) private pure returns (uint256 total) {
        for (uint256 seat; seat < SEATS; seat++) total += points[seat];
    }

    function _min(uint8 a, uint8 b) private pure returns (uint256) {
        return a < b ? a : b;
    }
}

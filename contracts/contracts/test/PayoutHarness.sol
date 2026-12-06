// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {HowlPayout} from "../HowlPayout.sol";
import {SEATS} from "../HowlTypes.sol";

/// @notice Test only: exposes HowlPayout.split so every fixture endgame can be checked against it.
contract PayoutHarness {
    function split(
        uint8[SEATS] memory points,
        uint8 wolfA,
        uint8 wolfB,
        uint8 foundA,
        uint8 foundB
    ) external pure returns (uint64[SEATS] memory payouts, uint64 house) {
        return HowlPayout.split(points, wolfA, wolfB, foundA, foundB);
    }
}

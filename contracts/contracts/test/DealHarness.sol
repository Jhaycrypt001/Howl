// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {euint8} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaEthereumConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {HowlNight} from "../HowlNight.sol";
import {SEATS, Table} from "../HowlTypes.sol";

/// @notice Test only: runs Howl's real deal (the linked HowlNight library) many times over,
///         without filling a table of 15 stakes before every deal.
contract DealHarness is ZamaEthereumConfig {
    Table private _t;
    uint256 public deals;

    function deal(address[SEATS] calldata players, bool[SEATS] calldata blind) external {
        for (uint256 i; i < SEATS; i++) {
            _t.seats[i].player = players[i];
            _t.seats[i].blind = blind[i];
        }
        HowlNight.deal(_t, ++deals);
    }

    function cardOf(uint8 seat) external view returns (euint8) {
        return _t.secrets[seat].card;
    }
}

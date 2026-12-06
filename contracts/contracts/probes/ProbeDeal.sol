// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {FHE, euint8} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaEthereumConfig} from "@fhevm/solidity/config/ZamaConfig.sol";

/// @title Stage 0 probe 3: the deal
/// @notice Deals 15 encrypted cards with 2 wolves among them and lets only each seat's own player
///         read their card. Nobody (deployer, keeper, house) can see who the wolves are.
///
///         Card encoding (one euint8 per seat):
///           0      -> villager
///           1..15  -> wolf; the value is your partner's seat + 1 (wolves know each other)
///
///         Bot seats are passed as address(0): their cards are never shared with anyone.
contract ProbeDeal is ZamaEthereumConfig {
    uint8 public constant SEATS = 15;

    euint8[SEATS] private _cards;
    euint8 private _wolfA;
    euint8 private _wolfB;
    uint256 public deals;

    event Dealt(uint256 indexed n);
    event SetupDone(uint256 indexed n);
    event CardsDealt(uint256 indexed n, uint8 from, uint8 to);

    /// @notice The whole deal in one transaction.
    function deal(address[SEATS] calldata players) external {
        _pickWolves();
        _dealRange(players, 0, SEATS);
        deals++;
        emit Dealt(deals);
    }

    /// @notice Fallback if one transaction is too heavy: pick the wolves first...
    function dealSetup() external {
        _pickWolves();
        FHE.allowThis(_wolfA);
        FHE.allowThis(_wolfB);
        emit SetupDone(deals + 1);
    }

    /// @notice ...then hand out cards in slices.
    function dealCards(address[SEATS] calldata players, uint8 from, uint8 to) external {
        require(from < to && to <= SEATS, "bad range");
        _dealRange(players, from, to);
        if (to == SEATS) deals++;
        emit CardsDealt(deals, from, to);
    }

    function cardOf(uint8 seat) external view returns (euint8) {
        return _cards[seat];
    }

    function _pickWolves() private {
        // 16-bit randomness keeps the modulo bias below 1 in 30,000.
        euint8 a = FHE.asEuint8(FHE.rem(FHE.randEuint16(), SEATS)); // 0..14
        euint8 k = FHE.asEuint8(FHE.rem(FHE.randEuint16(), SEATS - 1)); // 0..13
        // b = a + 1 + k, wrapped into 0..14, so b can never equal a.
        euint8 s = FHE.add(a, FHE.add(k, 1)); // 1..28
        euint8 b = FHE.select(FHE.ge(s, SEATS), FHE.sub(s, SEATS), s);
        _wolfA = a;
        _wolfB = b;
    }

    function _dealRange(address[SEATS] calldata players, uint8 from, uint8 to) private {
        euint8 aCard = FHE.add(_wolfB, 1); // wolf A is told B's seat
        euint8 bCard = FHE.add(_wolfA, 1); // wolf B is told A's seat
        euint8 villager = FHE.asEuint8(0);
        for (uint8 i = from; i < to; i++) {
            euint8 card = FHE.select(FHE.eq(_wolfA, i), aCard, FHE.select(FHE.eq(_wolfB, i), bCard, villager));
            FHE.allowThis(card);
            if (players[i] != address(0)) FHE.allow(card, players[i]);
            _cards[i] = card;
        }
    }
}

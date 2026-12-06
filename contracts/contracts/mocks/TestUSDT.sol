// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// @notice Local-test stand-in for Zama's Sepolia test USDT (6 decimals, open mint).
contract TestUSDT is ERC20 {
    constructor() ERC20("Tether USD (Test)", "USDT") {}

    function decimals() public pure override returns (uint8) {
        return 6;
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

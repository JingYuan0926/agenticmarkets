// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// @title Parallax USD (pUSD)
/// @notice TEST TOKEN ONLY. Anyone may mint up to 100,000 pUSD per call. It has no value and exists because
///         Tachi contracts cannot hold native BTC; Parallax escrows, stakes and report payments use it instead.
contract PUSD is ERC20 {
    /// @notice Maximum amount mintable in a single call (100,000 pUSD at 6 decimals).
    uint256 public constant MINT_CAP = 100_000e6;

    error MintCapExceeded(uint256 requested, uint256 cap);

    constructor() ERC20("Parallax USD", "pUSD") {}

    function decimals() public pure override returns (uint8) {
        return 6;
    }

    /// @notice Faucet-style mint for testing. Capped per call, not per account.
    function mint(address to, uint256 amount) external {
        if (amount > MINT_CAP) revert MintCapExceeded(amount, MINT_CAP);
        _mint(to, amount);
    }
}

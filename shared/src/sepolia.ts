// Fixed Sepolia addresses Howl depends on. Checked Nov 24-25, 2026.
// Our own contract addresses are NOT here: the deploy script writes those to addresses.ts.

export const SEPOLIA_CHAIN_ID = 11155111;

/** Zama's confidential USDT mock (ERC-7984 wrapper). This is the coin every seat is staked in. */
export const CUSDT = "0x4E7B06D78965594eB5EF5414c357ca21E1554491" as const;

/** The plain ERC-20 test USDT that cUSDT wraps. Anyone can mint it on Sepolia. */
export const TEST_USDT = "0xa7dA08FafDC9097Cc0E7D4f113A61e31d7e8e9b0" as const;

/** Zama's registry of official confidential wrappers. */
export const WRAPPERS_REGISTRY = "0x2f0750Bbb0A246059d80e94c454586a7F27a128e" as const;

/** Zama protocol contracts on Sepolia (same values in @fhevm/solidity 0.11.1 and 0.13.4 ZamaConfig). */
export const ZAMA_SEPOLIA = {
  acl: "0xf0Ffdc93b7E186bC2f8CB3dAA75D86d1930A433D",
  coprocessor: "0x92C920834Ec8941d2C77D188936E1f7A6f49c127",
  kmsVerifier: "0xbE0E383937d564D7FF0BC3b46c51f0bF8d5C311A",
} as const;

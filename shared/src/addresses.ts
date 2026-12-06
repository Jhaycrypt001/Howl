// Written by contracts/scripts/deploy.ts on 2026-11-25. Never edit by hand: redeploy instead.
// Howl on Sepolia. Read tables at HOWL_ADDRESS with the merged ABI in abi.ts.

export const HOWL_ADDRESS = "0xAb87Cb4Be14B51779D8acf9E77a0830e3527925e" as const;

export const DEPLOYMENT = {
  chainId: 11155111,
  /** Scan Howl's events from here. */
  deployBlock: 12206605,
  deployTx: "0x8b877b57feb1707dee098553019e64a20dcf99d665ecb6cfc7969eb2eedf5e3c",
  howl: "0xAb87Cb4Be14B51779D8acf9E77a0830e3527925e",
  /** HowlViews: Howl's fallback runs this code for every read. Never call it directly. */
  views: "0xb9Db5335832458a5FCd7abDE8552d64f5eD9E494",
  libraries: {
    HowlSeats: "0xdeE9F772056a778637e36C9aFDdD703f7389Ce0f",
    HowlNight: "0x2E2CEF46382b5e498360bd141F73d1aeD81425e2",
    HowlEnd: "0xB9597e45401feb0699C12e61316dcc2dd59D582C",
  },
  token: "0x4E7B06D78965594eB5EF5414c357ca21E1554491",
  owner: "0x203BDFC8174f94A16F118b0Eb5090d076e3c8701",
  /** The pass signer Howl was deployed with. The owner can rotate it: read passSigner() for the live one. */
  passSigner: "0xB79453D0A94498812FF7E1a6F1bfFABEBBBBDfA7",
} as const;

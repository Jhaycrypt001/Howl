import "@fhevm/hardhat-plugin";
import "@nomicfoundation/hardhat-chai-matchers";
import "@nomicfoundation/hardhat-ethers";
import "@nomicfoundation/hardhat-verify";
import "@typechain/hardhat";
import fs from "node:fs";
import path from "node:path";
import type { HardhatUserConfig } from "hardhat/config";

// This process handles wallet keys, so Node must always check TLS certificates.
// Something on the dev PC sets NODE_TLS_REJECT_UNAUTHORIZED=0; switch the check back on here.
if (process.env.NODE_TLS_REJECT_UNAUTHORIZED === "0") process.env.NODE_TLS_REJECT_UNAUTHORIZED = "1";

// One .env at the repo root, shared by contracts, server and scripts. Never committed.
const envFile = path.resolve(__dirname, "../.env");
if (fs.existsSync(envFile)) process.loadEnvFile(envFile);

// Keys come from the owner's own wallet (MetaMask exports them without 0x; accept both).
const keys = [process.env.DEPLOYER_PRIVATE_KEY, process.env.KEEPER_PRIVATE_KEY]
  .map((k) => (k ?? "").trim())
  .map((k) => (/^[0-9a-fA-F]{64}$/.test(k) ? `0x${k}` : k))
  .filter((k) => /^0x[0-9a-fA-F]{64}$/.test(k));

const config: HardhatUserConfig = {
  defaultNetwork: "hardhat",
  networks: {
    // 15 players, the deployer, the seat-pass signer and a few outsiders.
    hardhat: { chainId: 31337, accounts: { count: 30 } },
    sepolia: {
      chainId: 11155111,
      url: process.env.SEPOLIA_RPC_URL || "https://ethereum-sepolia-rpc.publicnode.com",
      accounts: keys,
    },
  },
  etherscan: {
    apiKey: process.env.ETHERSCAN_API_KEY ?? "",
  },
  sourcify: { enabled: false },
  solidity: {
    version: "0.8.27",
    settings: {
      metadata: { bytecodeHash: "none" },
      optimizer: { enabled: true, runs: 800 },
      evmVersion: "cancun",
    },
  },
  paths: {
    sources: "./contracts",
    tests: "./test",
    cache: "./cache",
    artifacts: "./artifacts",
  },
  typechain: { outDir: "types", target: "ethers-v6" },
  mocha: { timeout: 600_000 },
};

export default config;

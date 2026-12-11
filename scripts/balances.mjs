// Checks the wallet keys you put in .env and shows each address + its Sepolia ETH.
//   npm run wallets
// Never prints a private key.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createPublicClient, formatEther, http } from "viem";
import { privateKeyToAddress } from "viem/accounts";
import { sepolia } from "viem/chains";

// Never talk to an RPC with certificate checks off.
process.env.NODE_TLS_REJECT_UNAUTHORIZED = "1";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const envPath = path.join(root, ".env");
if (!fs.existsSync(envPath)) {
  console.log("No .env file yet. Copy .env.example to .env and paste your deployer key into it.");
  process.exit(1);
}
process.loadEnvFile(envPath);

// MetaMask exports keys without the 0x prefix; accept both.
const normalise = (v) => {
  const s = (v ?? "").trim();
  if (/^0x[0-9a-fA-F]{64}$/.test(s)) return s;
  if (/^[0-9a-fA-F]{64}$/.test(s)) return `0x${s}`;
  return s ? "bad" : null;
};

const client = createPublicClient({ chain: sepolia, transport: http(process.env.SEPOLIA_RPC_URL) });

for (const [label, key, when] of [
  ["Deployer", "DEPLOYER_PRIVATE_KEY", "needed now"],
  ["Keeper", "KEEPER_PRIVATE_KEY", "needed by the server"],
  ["Pass signer", "PASS_SIGNER_PRIVATE_KEY", "needed by the server"],
]) {
  const pk = normalise(process.env[key]);
  if (pk === null) {
    console.log(`${label.padEnd(12)} not set (${when})`);
    continue;
  }
  if (pk === "bad") {
    console.log(`${label.padEnd(12)} ${key} doesn't look like a private key (64 hex characters, with or without 0x)`);
    continue;
  }
  const addr = privateKeyToAddress(pk);
  const wei = await client.getBalance({ address: addr });
  console.log(`${label.padEnd(12)} ${addr}  ${formatEther(wei)} Sepolia ETH`);
}

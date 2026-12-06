// Reads the live facts about the two tokens Howl stakes with, straight from Sepolia.
//   node scripts/probes/inspect-tokens.mts
import { createPublicClient, http, parseAbi, toFunctionSelector, type Address } from "viem";
import { sepolia } from "viem/chains";
import { CUSDT, TEST_USDT } from "../../../shared/src/sepolia.ts";

process.env.NODE_TLS_REJECT_UNAUTHORIZED = "1";
process.loadEnvFile(new URL("../../../.env", import.meta.url));

const client = createPublicClient({ chain: sepolia, transport: http(process.env.SEPOLIA_RPC_URL) });
const erc20 = parseAbi([
  "function name() view returns (string)",
  "function symbol() view returns (string)",
  "function decimals() view returns (uint8)",
]);
const wrapper = parseAbi(["function underlying() view returns (address)", "function rate() view returns (uint256)"]);

async function describe(label: string, address: Address) {
  const [name, symbol, decimals] = await Promise.all([
    client.readContract({ address, abi: erc20, functionName: "name" }),
    client.readContract({ address, abi: erc20, functionName: "symbol" }),
    client.readContract({ address, abi: erc20, functionName: "decimals" }),
  ]);
  console.log(`${label}: ${name} (${symbol}), ${decimals} decimals`);
}

await describe("cUSDT", CUSDT);
await describe("test USDT", TEST_USDT);

const implSlot = "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc";
const impl = await client.getStorageAt({ address: CUSDT, slot: implSlot });
console.log(`cUSDT proxy implementation: 0x${impl?.slice(26)}`);
console.log(`cUSDT underlying: ${await client.readContract({ address: CUSDT, abi: wrapper, functionName: "underlying" })}`);
console.log(`cUSDT rate: ${await client.readContract({ address: CUSDT, abi: wrapper, functionName: "rate" })}`);

// Which mint/wrap functions exist? Look for their selectors in the deployed bytecode.
async function hasFns(label: string, address: Address, sigs: string[]) {
  let code = (await client.getCode({ address })) ?? "0x";
  const implAddr = `0x${(await client.getStorageAt({ address, slot: implSlot }))?.slice(26)}` as Address;
  if (!/^0x0+$/.test(implAddr)) code += (await client.getCode({ address: implAddr }))?.slice(2) ?? "";
  for (const sig of sigs) {
    const sel = toFunctionSelector(`function ${sig}`).slice(2);
    console.log(`  ${label} ${code.includes(sel) ? "HAS " : "no  "} ${sig}`);
  }
}
await hasFns("test USDT", TEST_USDT, [
  "mint(address,uint256)",
  "mint(uint256)",
  "faucet()",
  "faucet(address)",
  "drip()",
  "approve(address,uint256)",
]);
await hasFns("cUSDT", CUSDT, [
  "wrap(address,uint256)",
  "unwrap(address,address,bytes32,bytes)",
  "confidentialTransferAndCall(address,bytes32,bytes,bytes)",
  "confidentialBalanceOf(address)",
  "setOperator(address,uint48)",
]);

// Shared plumbing for the Stage 0 Sepolia probes. Prints addresses, never keys.
import fs from "node:fs";
import { ZamaSDK } from "@zama-fhe/sdk";
import { sepolia as sepoliaFhe } from "@zama-fhe/sdk/chains";
import { node } from "@zama-fhe/sdk/node";
import { createConfig } from "@zama-fhe/sdk/viem";
import {
  createPublicClient,
  createWalletClient,
  http,
  type Abi,
  type Address,
  type Hex,
  type PrivateKeyAccount,
  type TransactionReceipt,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";

// This process holds wallet keys, so certificate checks stay on whatever the PC's env says.
process.env.NODE_TLS_REJECT_UNAUTHORIZED = "1";
process.loadEnvFile(new URL("../../../.env", import.meta.url));

export const RPC = process.env.SEPOLIA_RPC_URL || "https://ethereum-sepolia-rpc.publicnode.com";
export const pub = createPublicClient({ chain: sepolia, transport: http(RPC) });

export function account(envName: string): PrivateKeyAccount {
  const raw = (process.env[envName] ?? "").trim();
  const pk = /^[0-9a-fA-F]{64}$/.test(raw) ? `0x${raw}` : raw;
  if (!/^0x[0-9a-fA-F]{64}$/.test(pk)) throw new Error(`${envName} is missing or malformed in .env`);
  return privateKeyToAccount(pk as Hex);
}

export function wallet(acct: PrivateKeyAccount) {
  return createWalletClient({ account: acct, chain: sepolia, transport: http(RPC) });
}

/** A Zama SDK session acting as `acct` (signs its own decrypt permits). */
export function zama(acct: PrivateKeyAccount) {
  const chain = { ...sepoliaFhe, network: RPC } as const;
  return new ZamaSDK(
    createConfig({
      chains: [chain],
      publicClient: pub,
      walletClient: wallet(acct),
      relayers: { [chain.id]: node() },
    }),
  );
}

export function artifact(name: string): { abi: Abi; bytecode: Hex } {
  const dirs = ["probes", "mocks"];
  for (const d of dirs) {
    const p = new URL(`../../artifacts/contracts/${d}/${name}.sol/${name}.json`, import.meta.url);
    if (fs.existsSync(p)) {
      const j = JSON.parse(fs.readFileSync(p, "utf8"));
      return { abi: j.abi, bytecode: j.bytecode };
    }
  }
  throw new Error(`No artifact for ${name}. Run npm run compile first.`);
}

const DEPLOYMENTS = new URL("../../deployments/sepolia-probes.json", import.meta.url);
export function deployments(): Record<string, Address> {
  return fs.existsSync(DEPLOYMENTS) ? JSON.parse(fs.readFileSync(DEPLOYMENTS, "utf8")) : {};
}
export function saveDeployment(name: string, address: Address) {
  const all = deployments();
  all[name] = address;
  fs.mkdirSync(new URL(".", DEPLOYMENTS), { recursive: true });
  fs.writeFileSync(DEPLOYMENTS, JSON.stringify(all, null, 2) + "\n");
}

// The public RPC is load-balanced: a read straight after a write can land on a node that hasn't
// seen that block yet and return stale state (an empty handle). Reads are pinned to the block of
// our latest write, and retried until a node that has it answers.
let lastBlock: bigint | undefined;
// Nonces are counted locally for the same reason: a lagging node would hand out a used one.
const nonces = new Map<Address, number>();

export async function read<T>(call: { address: Address; abi: Abi; functionName: string; args?: readonly unknown[] }): Promise<T> {
  const blockNumber = lastBlock;
  return retry(`read ${call.functionName}`, () => pub.readContract({ ...call, blockNumber } as never) as Promise<T>, 12, 2_500);
}

export const isZeroHandle = (h: Hex) => /^0x0*$/.test(h);
/** Spread into a simulate/read call to evaluate it against the state after our latest write. */
export const lastWrite = () => (lastBlock === undefined ? {} : { blockNumber: lastBlock });

/** Sends a transaction, waits for it, and fails loudly if it reverted. */
export async function send(
  acct: PrivateKeyAccount,
  call: { address: Address; abi: Abi; functionName: string; args?: readonly unknown[] },
  label: string,
): Promise<TransactionReceipt> {
  const t0 = Date.now();
  // Simulate against the state after our previous write so a lagging node can't fake a revert.
  const { request } = await retry(
    `simulate ${label}`,
    () => pub.simulateContract({ ...call, account: acct, ...lastWrite() } as never),
    6,
    3_000,
  );
  if (!nonces.has(acct.address)) {
    nonces.set(acct.address, await pub.getTransactionCount({ address: acct.address, blockTag: "pending" }));
  }
  const nonce = nonces.get(acct.address)!;
  const hash = await wallet(acct).writeContract({ ...(request as object), nonce } as never);
  nonces.set(acct.address, nonce + 1);
  const receipt = await pub.waitForTransactionReceipt({ hash, timeout: 180_000 });
  if (receipt.status !== "success") throw new Error(`${label} reverted: ${hash}`);
  lastBlock = receipt.blockNumber;
  log(`${label}: ${receipt.gasUsed} gas, ${secs(t0)}  https://sepolia.etherscan.io/tx/${hash}`);
  return receipt;
}

/** The coprocessor and KMS need a few blocks; keep asking until they answer. */
export async function retry<T>(label: string, fn: () => Promise<T>, tries = 36, delayMs = 5_000): Promise<T> {
  let last: unknown;
  for (let i = 0; i < tries; i++) {
    try {
      return await fn();
    } catch (e) {
      last = e;
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }
  throw new Error(`${label} still failing after ${(tries * delayMs) / 1000}s: ${String((last as Error)?.message ?? last)}`);
}

/** Looks up a decrypted value by handle, whatever case the SDK keyed it with. */
export function clear(values: Record<string, unknown>, handle: Hex): unknown {
  const want = handle.toLowerCase();
  for (const [k, v] of Object.entries(values)) if (k.toLowerCase() === want) return v;
  throw new Error(`no clear value for ${handle}`);
}

/** Shuts the SDK sessions down and ends the process (the SDK keeps a handle open after terminate()). */
export function finish(...sdks: { terminate(): void }[]) {
  for (const s of sdks) s.terminate();
  setTimeout(() => process.exit(), 500);
}

export const secs = (t0: number) => `${((Date.now() - t0) / 1000).toFixed(1)}s`;
export const log = (s: string) => console.log(`  ${s}`);
export function check(ok: boolean, what: string) {
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${what}`);
  if (!ok) process.exitCode = 1;
}

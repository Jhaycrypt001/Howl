// Stage 1.12: one full game of Howl on real Sepolia. 15 wallets stake real cUSDT, the keeper deals,
// every player reads only their own card, the night runs on 90-second moons with encrypted
// accusations, then the reveal, the KMS-signed settle, and the payouts, checked to the unit against
// shared/src/score.ts + payout.ts.
//
//   npm run e2e -w contracts -- --preflight  check everything short of playing; sends nothing
//   npm run e2e -w contracts                 play a new game (about 15 minutes)
//   npm run e2e -w contracts -- --finish 7   finish table 7 (reveal, settle, pay) if a run died
//
// Needs in .env:
//   DEPLOYER_PRIVATE_KEY  tops players up with Sepolia ETH and test cUSDT
//   KEEPER_PRIVATE_KEY    opens the table, confirms seats, reveals, settles, pays
//   PLAYERS_MNEMONIC      the recovery phrase of a MetaMask wallet made only for testing (accounts 1-15)
//     or PLAYER_PRIVATE_KEYS, comma-separated. With 13 or 14 players, the deployer and keeper also play.
// Optional: E2E_MOON_SECS (90), E2E_ENCRYPT_WORKERS (cores - 1), E2E_PLAYER_ETH (0.003), E2E_KEEPER_ETH (0.01).
//
// Every transaction lands in contracts/e2e-runs/table-<n>.json as it happens. Prints addresses, never keys.
import { fork, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { ZamaSDK } from "@zama-fhe/sdk";
import { sepolia as sepoliaFhe } from "@zama-fhe/sdk/chains";
import { node } from "@zama-fhe/sdk/node";
import { createConfig } from "@zama-fhe/sdk/viem";
import { AbiCoder } from "ethers";
import {
  BaseError,
  ContractFunctionRevertedError,
  createPublicClient,
  createWalletClient,
  decodeAbiParameters,
  decodeEventLog,
  encodeFunctionData,
  formatEther,
  http,
  keccak256,
  parseAbi,
  parseEther,
  stringToHex,
  type Abi,
  type Address,
  type Hex,
  type LocalAccount,
  type TransactionReceipt,
} from "viem";
import { mnemonicToAccount, privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";
import { howlAbi } from "../../shared/src/abi.ts";
import { DEPLOYMENT, HOWL_ADDRESS } from "../../shared/src/addresses.ts";
import { moonStart, nightEnd } from "../../shared/src/clock.ts";
import { split } from "../../shared/src/payout.ts";
import { formatCusdt, MOONS, partnerFromCard, PHASES, POT, SEATS, STAKE } from "../../shared/src/rules.ts";
import { tally, type Picks } from "../../shared/src/score.ts";
import { NO_PASS, STAKE_DATA_TYPES } from "../../shared/src/seatpass.ts";
import { CUSDT, SEPOLIA_CHAIN_ID, TEST_USDT, ZAMA_SEPOLIA } from "../../shared/src/sepolia.ts";

// This process holds wallet keys, so certificate checks are always on.
process.env.NODE_TLS_REJECT_UNAUTHORIZED = "1";
process.loadEnvFile(new URL("../../.env", import.meta.url));

const RPC = process.env.SEPOLIA_RPC_URL || "https://ethereum-sepolia-rpc.publicnode.com";
const MOON_SECS = Number(process.env.E2E_MOON_SECS || 90);
const WORKERS = Number(process.env.E2E_ENCRYPT_WORKERS || Math.max(1, Math.min(4, os.availableParallelism() - 1)));
const PLAYER_ETH = parseEther(process.env.E2E_PLAYER_ETH || "0.003");
const KEEPER_ETH = parseEther(process.env.E2E_KEEPER_ETH || "0.01");
const HOWL = HOWL_ADDRESS as Address;
const GWEI = 1_000_000_000n;
const TIP = GWEI / 20n; // Sepolia blocks are far from full; 0.05 gwei gets into the next block.
const TX_GAS_CAP = 16_777_216n;
// Don't send a seal with less than this many seconds of its moon left: a seal mined after the moon
// sets counts for the next moon, which is not what the player meant.
const SEAL_MARGIN_SECS = 15;

const pub = createPublicClient({ chain: sepolia, transport: http(RPC, { retryCount: 4, retryDelay: 1_500 }) });
const fheChain = { ...sepoliaFhe, network: RPC } as const;

const usdtAbi = parseAbi([
  "function mint(address to, uint256 amount)",
  "function approve(address spender, uint256 amount) returns (bool)",
]);
const cusdtAbi = parseAbi([
  "function wrap(address to, uint256 amount)",
  "function confidentialBalanceOf(address) view returns (bytes32)",
  "function confidentialTransferAndCall(address to, bytes32 encryptedAmount, bytes inputProof, bytes data) returns (bytes32)",
]);
/** A stake runs Howl inside the cUSDT call, so its revert reasons are Howl's. */
const stakeAbi = [...cusdtAbi, ...howlAbi.filter((i) => i.type === "error")] as Abi;
const aclAbi = parseAbi(["function persistAllowed(bytes32 handle, address account) view returns (bool)"]);

// ───────────────────────────────────────────────────────────────────────────────────── logging + record

const t0 = Date.now();
const clock = () => {
  const s = Math.floor((Date.now() - t0) / 1000);
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
};
const log = (s: string) => console.log(`[${clock()}] ${s}`);
const step = (s: string) => console.log(`\n[${clock()}] ── ${s}`);

type TxRow = {
  step: string;
  kind: string;
  from: Address;
  seat?: number;
  moon?: number;
  hash: Hex;
  block: number;
  gasUsed: number;
  feeWei: string;
  status: string;
  secs: number;
};
const run = {
  howl: HOWL,
  chainId: SEPOLIA_CHAIN_ID,
  startedAt: new Date().toISOString(),
  moonSecs: MOON_SECS,
  encryptWorkers: WORKERS,
  table: undefined as string | undefined,
  dealtAt: undefined as number | undefined,
  players: [] as Address[],
  seats: [] as { seat: number; player: Address }[],
  wolves: undefined as { a: number; b: number } | undefined,
  intendedPicks: undefined as Picks[] | undefined,
  sealedPicks: undefined as Picks[] | undefined,
  missedSeals: [] as { seat: number; moon: number; why: string }[],
  revealed: undefined as number[] | undefined,
  payouts: undefined as string[] | undefined,
  house: undefined as string | undefined,
  encryptMs: [] as { what: string; ms: number }[],
  gas: {} as Record<string, { txs: number; gas: number; each: number }>,
  checks: [] as { ok: boolean; what: string }[],
  txs: [] as TxRow[],
  finishedAt: undefined as string | undefined,
};
const RUNS = new URL("../e2e-runs/", import.meta.url);
let runFile = new URL(`run-${run.startedAt.replace(/[:.]/g, "-")}.json`, RUNS);
let keepRecord = true; // --preflight sends nothing and writes nothing
function save() {
  if (!keepRecord) return;
  fs.mkdirSync(RUNS, { recursive: true });
  fs.writeFileSync(runFile, JSON.stringify(run, (_, v) => (typeof v === "bigint" ? v.toString() : v), 2) + "\n");
}
function nameRunAfterTable(table: bigint) {
  const next = new URL(`table-${table}.json`, RUNS);
  if (fs.existsSync(runFile)) fs.renameSync(runFile, next);
  runFile = next;
  save();
}

let failures = 0;
function check(ok: boolean, what: string) {
  run.checks.push({ ok, what });
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${what}`);
  if (!ok) failures++;
}

// ───────────────────────────────────────────────────────────────────────────────────── accounts

function keyFrom(raw: string, what: string): Hex {
  const k = raw.trim();
  const pk = /^[0-9a-fA-F]{64}$/.test(k) ? `0x${k}` : k;
  if (!/^0x[0-9a-fA-F]{64}$/.test(pk)) throw new Error(`${what} is malformed in .env`);
  return pk as Hex;
}
function accountFrom(env: string): LocalAccount {
  const raw = process.env[env] ?? "";
  if (!raw.trim()) throw new Error(`${env} is missing in .env`);
  return privateKeyToAccount(keyFrom(raw, env));
}

/** The 15 players: from the test wallet's recovery phrase, or a list of keys; topped up by deployer/keeper. */
function playersFrom(deployer: LocalAccount, keeper: LocalAccount): LocalAccount[] {
  const list: LocalAccount[] = [];
  const phrase = (process.env.PLAYERS_MNEMONIC ?? "").trim().replace(/\s+/g, " ");
  if (phrase) {
    // MetaMask's path: m/44'/60'/0'/0/i is "Account i+1" in that wallet.
    for (let i = 0; i < SEATS; i++) list.push(mnemonicToAccount(phrase, { addressIndex: i }));
  } else {
    const keys = (process.env.PLAYER_PRIVATE_KEYS ?? "").split(/[\s,;]+/).filter(Boolean);
    keys.forEach((k, i) => list.push(privateKeyToAccount(keyFrom(k, `PLAYER_PRIVATE_KEYS entry ${i + 1}`))));
  }
  for (const extra of [deployer, keeper]) {
    if (list.length < SEATS && !list.some((a) => a.address === extra.address)) list.push(extra);
  }
  const unique = new Set(list.map((a) => a.address));
  if (unique.size !== list.length) throw new Error("The same wallet appears twice among the players.");
  if (list.length < SEATS) {
    throw new Error(
      `Need ${SEATS} player wallets, found ${list.length}. In .env, set PLAYERS_MNEMONIC to the recovery phrase of a ` +
        `MetaMask wallet you made only for testing (its first ${SEATS} accounts play), or PLAYER_PRIVATE_KEYS to ` +
        `${SEATS - 2}+ comma-separated keys. Never paste either into a chat.`,
    );
  }
  return list.slice(0, SEATS);
}

// ───────────────────────────────────────────────────────────────────────────────────── chain plumbing

async function retry<T>(label: string, fn: () => Promise<T>, tries = 30, delayMs = 4_000): Promise<T> {
  let last: unknown;
  for (let i = 0; i < tries; i++) {
    try {
      return await fn();
    } catch (e) {
      last = e;
      if (i < tries - 1) await sleep(delayMs);
    }
  }
  throw new Error(`${label} still failing after ${tries} tries: ${reason(last)}`);
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The custom error's name when there is one, else viem's short message. */
function reason(e: unknown): string {
  if (e instanceof BaseError) {
    const rev = e.walk((x) => x instanceof ContractFunctionRevertedError) as ContractFunctionRevertedError | null;
    if (rev?.data?.errorName) return rev.data.errorName;
    if (rev?.signature) return `error ${rev.signature}`;
    return e.shortMessage;
  }
  return String((e as Error)?.message ?? e);
}

// The public RPC is load-balanced and a node can lag a block or two behind. Reads are pinned to the
// newest block any of our transactions landed in, and nonces are counted here.
let seenBlock = 0n;
const pinned = () => (seenBlock ? { blockNumber: seenBlock } : {});

async function readHowl<T>(functionName: string, args: readonly unknown[] = []): Promise<T> {
  return retry(`read ${functionName}`, () => pub.readContract({ address: HOWL, abi: howlAbi, functionName, args, ...pinned() } as never) as Promise<T>, 12, 2_500);
}
async function readAt<T>(address: Address, abi: Abi, functionName: string, args: readonly unknown[] = []): Promise<T> {
  return retry(`read ${functionName}`, () => pub.readContract({ address, abi, functionName, args, ...pinned() } as never) as Promise<T>, 12, 2_500);
}

const nonceBase = new Map<Address, Promise<number>>();
const nonceNext = new Map<Address, number>();
async function takeNonce(a: Address): Promise<number> {
  if (!nonceBase.has(a)) {
    nonceBase.set(a, Promise.all([0, 1, 2].map(() => pub.getTransactionCount({ address: a, blockTag: "pending" }))).then((n) => Math.max(...n)));
  }
  const base = await nonceBase.get(a)!;
  const n = nonceNext.get(a) ?? base;
  nonceNext.set(a, n + 1);
  return n;
}

let feeCache: { at: number; fee: { maxFeePerGas: bigint; maxPriorityFeePerGas: bigint } } | undefined;
async function fees() {
  if (feeCache && Date.now() - feeCache.at < 12_000) return feeCache.fee;
  const block = await pub.getBlock();
  const base = block.baseFeePerGas ?? GWEI;
  const max = 2n * base + TIP;
  const fee = { maxFeePerGas: max < GWEI / 5n ? GWEI / 5n : max, maxPriorityFeePerGas: TIP };
  feeCache = { at: Date.now(), fee };
  return fee;
}

type Call = { address: Address; abi: Abi; functionName: string; args?: readonly unknown[] };
type Meta = { kind: string; seat?: number; moon?: number };

/** Estimates against the latest state (or a given block). A call that would revert fails here, for free, with its reason. */
async function estimate(who: LocalAccount, call: Call, blockNumber?: bigint): Promise<bigint> {
  const g = await pub.estimateContractGas({ ...call, account: who, ...(blockNumber ? { blockNumber } : {}) } as never);
  const padded = g + g / 5n;
  return padded > TX_GAS_CAP ? TX_GAS_CAP : padded;
}

class Reverted extends Error {}

/** Signs locally (so a resend is the same transaction), sends, waits, records. Throws if it reverted. */
async function sendRaw(
  who: LocalAccount,
  tx: { to: Address; data?: Hex; value?: bigint; gas: bigint },
  label: string,
  meta: Meta,
): Promise<TransactionReceipt> {
  const started = Date.now();
  const nonce = await takeNonce(who.address);
  const signed = await who.signTransaction!({
    chainId: SEPOLIA_CHAIN_ID,
    type: "eip1559",
    to: tx.to,
    data: tx.data ?? "0x",
    value: tx.value ?? 0n,
    gas: tx.gas,
    nonce,
    ...(await fees()),
  });
  const hash = keccak256(signed);
  await retry(`send ${label}`, async () => {
    try {
      await pub.sendRawTransaction({ serializedTransaction: signed });
    } catch (e) {
      if (/already known|known transaction/i.test(reason(e))) return;
      throw e;
    }
  }, 5, 3_000);
  const receipt = await pub.waitForTransactionReceipt({ hash, timeout: 300_000, pollingInterval: 2_000 });
  if (receipt.blockNumber > seenBlock) seenBlock = receipt.blockNumber;
  const row: TxRow = {
    step: label,
    kind: meta.kind,
    from: who.address,
    seat: meta.seat,
    moon: meta.moon,
    hash,
    block: Number(receipt.blockNumber),
    gasUsed: Number(receipt.gasUsed),
    feeWei: (receipt.gasUsed * receipt.effectiveGasPrice).toString(),
    status: receipt.status,
    secs: Math.round((Date.now() - started) / 100) / 10,
  };
  run.txs.push(row);
  save();
  log(`${receipt.status === "success" ? "" : "REVERTED "}${label}: ${row.gasUsed.toLocaleString("en-US")} gas, ${row.secs}s  https://sepolia.etherscan.io/tx/${hash}`);
  if (receipt.status !== "success") throw new Reverted(`${label} reverted: ${hash}`);
  return receipt;
}

/** This run's record of a mined transaction. */
const rowOf = (r: TransactionReceipt) => run.txs.find((t) => t.hash === r.transactionHash)!;

async function send(
  who: LocalAccount,
  call: Call,
  label: string,
  meta: Meta,
  estimateTries = 6,
  minGas = 0n,
): Promise<TransactionReceipt> {
  const est = await retry(`estimate ${label}`, () => estimate(who, call), estimateTries, 3_000);
  // An estimate can only price the path the CURRENT state takes. confirmSeat's 15th call also deals,
  // which the estimate cannot see (confirm must succeed first for deal to run), so the caller passes
  // a floor. Too little gas inside the FHE library reverts with EMPTY data, not an out-of-gas error.
  const want = est > minGas ? est : minGas;
  const gas = want > TX_GAS_CAP ? TX_GAS_CAP : want;
  return sendRaw(who, { to: call.address, data: encodeFunctionData(call as never), gas }, label, meta);
}

/** Howl's events in a receipt (they're emitted at Howl's address, even inside a cUSDT transfer). */
function howlEvents(r: TransactionReceipt, name: string): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  for (const l of r.logs) {
    if (l.address.toLowerCase() !== HOWL.toLowerCase()) continue;
    try {
      const ev = decodeEventLog({ abi: howlAbi, data: l.data, topics: l.topics });
      if (ev.eventName === name) out.push(ev.args as Record<string, unknown>);
    } catch {
      // not one of Howl's events
    }
  }
  return out;
}

async function latestBlockTime(): Promise<number> {
  return Number((await retry("latest block", () => pub.getBlock({ blockTag: "latest" }), 10, 2_000)).timestamp);
}
/** Waits until the chain's clock (the latest block's timestamp) reaches `when`. */
async function chainTimeAtLeast(when: number) {
  for (;;) {
    const now = await latestBlockTime();
    if (now >= when) return now;
    await sleep(Math.min(Math.max((when - now) * 1000 - 1_000, 1_500), 10_000));
  }
}

async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (t: T, i: number) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i], i);
      }
    }),
  );
  return out;
}

// ───────────────────────────────────────────────────────────────────────────────────── Zama sessions

const sdks = new Map<Address, ZamaSDK>();
/** A player's own SDK session: it signs that player's decrypt permits, nobody else's. */
function sdkOf(a: LocalAccount): ZamaSDK {
  let s = sdks.get(a.address);
  if (!s) {
    const walletClient = createWalletClient({ account: a, chain: sepolia, transport: http(RPC) });
    s = new ZamaSDK(createConfig({ chains: [fheChain], publicClient: pub, walletClient, relayers: { [fheChain.id]: node() } }));
    sdks.set(a.address, s);
  }
  return s;
}
function clear(values: Record<string, unknown>, handle: Hex): unknown {
  const want = handle.toLowerCase();
  for (const [k, v] of Object.entries(values)) if (k.toLowerCase() === want) return v;
  throw new Error(`no clear value for ${handle}`);
}
const isZero = (h: Hex) => /^0x0*$/.test(h);
/** A decrypted ebool, however the SDK hands it over. */
const isTrue = (v: unknown) => v === true || v === 1n || v === 1 || v === "true" || v === "1";

/** What `a` alone can read: a user decryption, permit signed by `a`. */
async function userDecrypt(a: LocalAccount, handle: Hex, contract: Address, label: string): Promise<bigint> {
  const out = await retry(label, () => sdkOf(a).decryption.decryptValues([{ encryptedValue: handle, contractAddress: contract }]), 20, 4_000);
  const v = clear(out, handle);
  return typeof v === "boolean" ? (v ? 1n : 0n) : BigInt(v as bigint);
}
async function cusdtBalance(a: LocalAccount): Promise<bigint> {
  const h = await readAt<Hex>(CUSDT, cusdtAbi, "confidentialBalanceOf", [a.address]);
  return isZero(h) ? 0n : userDecrypt(a, h, CUSDT, `decrypt ${short(a.address)}'s cUSDT`);
}
async function publicDecrypt(by: LocalAccount, handles: Hex[], label: string) {
  return retry(label, () => sdkOf(by).decryption.decryptPublicValues(handles), 30, 4_000);
}
const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

/** Several workers, each its own process, because one encrypt is ~20 s of CPU on the calling thread. */
class EncryptPool {
  private workers: { proc: ChildProcess; ready: boolean; busy: boolean }[] = [];
  private queue: { prio: number; seq: number; job: object; resolve: (r: Encrypted) => void; reject: (e: Error) => void }[] = [];
  private inflight = new Map<number, { resolve: (r: Encrypted) => void; reject: (e: Error) => void; w: number }>();
  private seq = 0;

  constructor(n: number) {
    // The workers hold no keys and get none: secrets are stripped from their environment.
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/KEY|MNEMONIC|SECRET|PASSWORD|TOKEN/i.test(k)));
    env.E2E_WARM_ADDRESS = HOWL;
    const file = fileURLToPath(new URL("./e2e/encrypt-worker.mts", import.meta.url));
    for (let i = 0; i < n; i++) {
      const proc = fork(file, [], { env, stdio: ["ignore", "inherit", "inherit", "ipc"] });
      const w = { proc, ready: false, busy: false };
      this.workers.push(w);
      proc.on("message", (m: { ready?: boolean; ms?: number; rss?: number; id?: number; error?: string; handles?: Hex[]; inputProof?: Hex }) => {
        if (m.ready !== undefined) {
          if (!m.ready) log(`encrypt worker ${i + 1} failed to warm up: ${m.error}`);
          else log(`encrypt worker ${i + 1} warm (${((m.ms ?? 0) / 1000).toFixed(1)}s, ${Math.round((m.rss ?? 0) / 2 ** 20)} MB)`);
          w.ready = !!m.ready;
          this.pump();
          return;
        }
        const f = this.inflight.get(m.id!);
        if (!f) return;
        this.inflight.delete(m.id!);
        w.busy = false;
        if (m.error) f.reject(new Error(m.error));
        else f.resolve({ handles: m.handles!, inputProof: m.inputProof!, ms: m.ms! });
        this.pump();
      });
      proc.on("exit", () => {
        w.ready = false;
        for (const [id, f] of this.inflight) if (f.w === i) (this.inflight.delete(id), f.reject(new Error(`encrypt worker ${i + 1} exited`)));
      });
    }
  }

  /** Lower `prio` goes first (stakes 0, then Moon 1, 2, 3). */
  encrypt(values: { value: bigint; type: "euint8" | "euint64" }[], contract: Address, user: Address, prio: number): Promise<Encrypted> {
    return new Promise((resolve, reject) => {
      const job = { values: values.map((v) => ({ value: v.value.toString(), type: v.type })), contract, user };
      this.queue.push({ prio, seq: this.seq++, job, resolve, reject });
      this.queue.sort((a, b) => a.prio - b.prio || a.seq - b.seq);
      this.pump();
    });
  }

  private pump() {
    for (const [i, w] of this.workers.entries()) {
      if (!w.ready || w.busy || this.queue.length === 0) continue;
      const q = this.queue.shift()!;
      const id = q.seq;
      w.busy = true;
      this.inflight.set(id, { resolve: q.resolve, reject: q.reject, w: i });
      w.proc.send({ id, ...q.job });
    }
  }

  close() {
    for (const w of this.workers) if (w.proc.connected) w.proc.disconnect();
  }
}
type Encrypted = { handles: Hex[]; inputProof: Hex; ms: number };

// ───────────────────────────────────────────────────────────────────────────────────── the game

const stakeData = (table: bigint) =>
  AbiCoder.defaultAbiCoder().encode([...STAKE_DATA_TYPES], [table, [NO_PASS.xIdHash, NO_PASS.isBot, NO_PASS.deadline, NO_PASS.signature]]) as Hex;

type TableInfo = {
  phase: number;
  moonSecs: number;
  taken: number;
  confirmed: number;
  dealtAt: number;
  wolfA: number;
  wolfB: number;
  house: bigint;
};
async function tableInfo(table: bigint): Promise<TableInfo> {
  return readHowl<TableInfo>("tableInfo", [table]);
}
type SeatRow = { player: Address; state: number; blind: boolean; paid: boolean; sealedMask: number; owed: bigint };
type Handles = readonly [Hex, Hex, Hex, readonly Hex[]]; // stakeCheck, card, points, picks[3]

/** The same scripted night as test/06: hits, repeats, misses, a self-accusation, wolves bluffing. */
function scriptPicks(x: number, y: number): Picks[] {
  const v = [...Array(SEATS).keys()].filter((s) => s !== x && s !== y);
  const script = new Map<number, Picks>([
    [v[0], [x, y, x]], //          both wolves: 3 + 2, then a repeat
    [v[1], [y, y, x]], //          3, repeat, 1
    [v[2], [v[0], x, null]], //    miss, 2
    [v[3], [null, null, y]], //    1
    [v[4], [99, v[5], v[6]]], //   never close
    [v[5], [x, null, null]], //    3, then stops
    [v[7], [v[7], x, y]], //       themself, 2, 1
    [v[8], [y, null, x]], //       3, 1
    [v[9], [v[1], v[2], v[3]]], // all misses
    [v[10], [x, x, x]], //         3, repeat, repeat
    [v[12], [null, y, null]], //   2
    [x, [y, v[0], null]], //       a wolf names its partner, then a villager
    [y, [null, null, v[1]]],
    // v[6] and v[11] never seal
  ]);
  return [...Array(SEATS).keys()].map((s) => script.get(s) ?? [null, null, null]);
}

async function main() {
  const finishArg = process.argv.indexOf("--finish");
  const finishTable = finishArg >= 0 ? BigInt(process.argv[finishArg + 1] ?? "x") : undefined;
  const preflightOnly = process.argv.includes("--preflight");
  if (preflightOnly) keepRecord = false;

  const deployer = accountFrom("DEPLOYER_PRIVATE_KEY");
  const keeper = accountFrom("KEEPER_PRIVATE_KEY");

  step(`Howl end-to-end on Sepolia${finishTable !== undefined ? `: finishing table ${finishTable}` : preflightOnly ? ": preflight, nothing is sent" : ""}`);
  log(`Howl ${HOWL} (deployed in block ${DEPLOYMENT.deployBlock})`);
  log(`RPC ${new URL(RPC).host}, moons ${MOON_SECS}s, ${WORKERS} encrypt workers`);
  check((await pub.getChainId()) === SEPOLIA_CHAIN_ID, "the RPC is Sepolia");
  check(((await pub.getCode({ address: HOWL })) ?? "0x").length > 2, "Howl has code at the address in shared/src/addresses.ts");
  check(((await readHowl<Address>("token")).toLowerCase() === CUSDT.toLowerCase()), "Howl stakes in cUSDT");
  check((await readHowl<Address>("views")).toLowerCase() === DEPLOYMENT.views.toLowerCase(), "Howl's reads run HowlViews from shared/src/addresses.ts");
  const rules = await readHowl<readonly [number, number, bigint]>("rules");
  check(rules[0] === SEATS && rules[2] === STAKE, "rules() answers through the fallback with shared/src/abi.ts: 15 seats, 10 cUSDT");

  if (preflightOnly) {
    await preflight(deployer, keeper);
    return;
  }
  const players = playersFrom(deployer, keeper);
  run.players = players.map((p) => p.address);
  const byAddress = new Map(players.map((p) => [p.address.toLowerCase(), p]));

  if (finishTable !== undefined) {
    runFile = new URL(`table-${finishTable}-finish.json`, RUNS);
    run.table = finishTable.toString();
    await finishGame(finishTable, keeper, byAddress);
    return;
  }

  // ── 1. Sepolia ETH for gas
  step("1. Sepolia ETH for gas");
  log(`deployer ${deployer.address}, keeper ${keeper.address}`);
  const want = new Map<Address, bigint>(players.map((p) => [p.address, PLAYER_ETH]));
  want.set(keeper.address, (want.get(keeper.address) ?? 0n) > KEEPER_ETH ? want.get(keeper.address)! : KEEPER_ETH);
  want.delete(deployer.address);
  const tops: { to: Address; value: bigint }[] = [];
  for (const [to, target] of want) {
    const have = await retry("balance", () => pub.getBalance({ address: to }));
    if (have < target) tops.push({ to, value: target - have });
  }
  const totalTop = tops.reduce((s, t) => s + t.value, 0n);
  const deployerEth = await pub.getBalance({ address: deployer.address });
  log(`deployer holds ${formatEther(deployerEth)} ETH; ${tops.length} wallets need ${formatEther(totalTop)} ETH in total`);
  if (deployerEth < totalTop + parseEther("0.01")) throw new Error("The deployer doesn't hold enough Sepolia ETH to top up the players.");
  // Never assume 21,000: Sepolia charges a large surcharge for a transfer that creates a brand-new
  // account (~207,000 gas as of Nov 2026), so a hardcoded 21,000 limit is mined as out-of-gas.
  await Promise.all(
    tops.map(async (t) => {
      const g = await retry(`estimate ETH to ${short(t.to)}`, () =>
        pub.estimateGas({ account: deployer, to: t.to, value: t.value }),
      );
      const gas = g + g / 5n;
      return sendRaw(deployer, { to: t.to, value: t.value, gas }, `ETH ${formatEther(t.value)} to ${short(t.to)}`, { kind: "setup: ETH" });
    }),
  );

  // ── 2. 10 cUSDT each
  step("2. 10 test cUSDT per player");
  const pool = new EncryptPool(WORKERS); // warms up while the setup runs
  try {
    const before = await mapLimit(players, 5, (p) => cusdtBalance(p));
    players.forEach((p, i) => log(`${short(p.address)} holds ${formatCusdt(before[i])} cUSDT`));
    const needs = players.map((p, i) => ({ p, need: before[i] >= STAKE ? 0n : STAKE - before[i] })).filter((n) => n.need > 0n);
    if (needs.length) {
      const total = needs.reduce((s, n) => s + n.need, 0n);
      await send(deployer, { address: TEST_USDT, abi: usdtAbi, functionName: "mint", args: [deployer.address, total] }, `mint ${formatCusdt(total)} test USDT`, { kind: "setup: mint" });
      await send(deployer, { address: TEST_USDT, abi: usdtAbi, functionName: "approve", args: [CUSDT, total] }, "approve cUSDT to wrap it", { kind: "setup: approve" });
      await Promise.all(
        needs.map((n) => send(deployer, { address: CUSDT, abi: cusdtAbi, functionName: "wrap", args: [n.p.address, n.need] }, `wrap ${formatCusdt(n.need)} cUSDT for ${short(n.p.address)}`, { kind: "setup: wrap" })),
      );
    }
    const ready = await mapLimit(players, 5, (p) => cusdtBalance(p));
    check(ready.every((b) => b >= STAKE), "every player holds at least 10 cUSDT (each decrypted by its own player)");

    // ── 3. The table
    step("3. The keeper opens a table");
    const name = stringToHex(`e2e ${new Date().toISOString().slice(0, 16)}`, { size: 32 });
    const created = await send(keeper, { address: HOWL, abi: howlAbi as Abi, functionName: "createTable", args: [name, MOON_SECS, false, false] }, `createTable (${MOON_SECS}s moons, open, no bots)`, { kind: "createTable" });
    const table = howlEvents(created, "TableCreated")[0].table as bigint;
    run.table = table.toString();
    nameRunAfterTable(table);
    log(`table ${table}`);

    // ── 4. Stakes and confirmations
    step("4. 15 encrypted stakes; the keeper confirms each, and the 15th confirmation deals");
    const seatOf = new Map<Address, number>();
    let keeperTurn: Promise<unknown> = Promise.resolve();
    let dealReceipt: TransactionReceipt | undefined;
    await Promise.all(
      players.map(async (p) => {
        const enc = await pool.encrypt([{ value: STAKE, type: "euint64" }], CUSDT, p.address, 0);
        run.encryptMs.push({ what: "stake", ms: enc.ms });
        const r = await send(
          p,
          { address: CUSDT, abi: stakeAbi, functionName: "confidentialTransferAndCall", args: [HOWL, enc.handles[0], enc.inputProof, stakeData(table)] },
          `${short(p.address)} stakes 10 cUSDT (encrypted, ${(enc.ms / 1000).toFixed(0)}s to encrypt)`,
          { kind: "stake" },
        );
        const taken = howlEvents(r, "SeatTaken")[0];
        const seat = Number(taken.seat);
        seatOf.set(p.address, seat);
        rowOf(r).seat = seat;
        // Anyone may decrypt the one public bit "was it exactly 10?"; the amount itself stays secret.
        const ok = await publicDecrypt(keeper, [taken.stakeCheck as Hex], `seat ${seat} stake check`);
        check(isTrue(clear(ok.clearValues, taken.stakeCheck as Hex)), `seat ${seat}: the stake was exactly 10 cUSDT (public check bit)`);
        // One confirmation at a time: the 15th deals, and its gas must be estimated after the 14th lands.
        const turn = keeperTurn.then(async () => {
          // The confirm that fills the last seat also deals 15 encrypted cards. Measured on Sepolia:
          // 7,518,172 gas (table 1, Nov 25) against an estimate of 482,792, because the estimate runs
          // on state where confirm returns false and deal never executes. Give it 11M, well under
          // Sepolia's 16.78M cap. Starving the FHE library reverts with EMPTY data, not out-of-gas.
          const already = Number((await readHowl<TableInfo>("tableInfo", [table])).confirmed);
          const deals = already === SEATS - 1;
          const rc = await send(
            keeper,
            { address: HOWL, abi: howlAbi as Abi, functionName: "confirmSeat", args: [table, seat, ok.abiEncodedClearValues, ok.decryptionProof] },
            `confirmSeat ${seat}${deals ? " (deals)" : ""}`,
            { kind: "confirmSeat", seat },
            6,
            deals ? 11_000_000n : 0n,
          );
          if (howlEvents(rc, "Dealt").length) {
            dealReceipt = rc;
            rowOf(rc).kind = "confirmSeat (deals)";
            save();
          }
        });
        keeperTurn = turn.catch(() => undefined);
        await turn;
      }),
    );
    if (!dealReceipt) throw new Error("15 seats confirmed but no Dealt event");
    const dealtAt = Number(howlEvents(dealReceipt, "Dealt")[0].dealtAt);
    run.dealtAt = dealtAt;
    run.seats = players.map((p) => ({ seat: seatOf.get(p.address)!, player: p.address })).sort((a, b) => a.seat - b.seat);
    save();
    const info = await tableInfo(table);
    check(PHASES[info.phase] === "Night" && info.confirmed === SEATS, "the table is full, confirmed and dealt (phase Night)");
    const seatPlayer = (s: number) => byAddress.get(run.seats[s].player.toLowerCase())!;
    log(`dealt at ${new Date(dealtAt * 1000).toISOString()}; Moon 1 rises at +60s, the night ends at +${60 + MOONS * MOON_SECS}s`);

    // ── 5. Cards
    step("5. Every player reads their own card, and nobody else's");
    // All at once: Moon 1 rises 60 s after the deal, and the accusations can't be encrypted until
    // the script knows who the wolves are.
    const handles = await mapLimit([...Array(SEATS).keys()], 5, (s) => readHowl<Handles>("handlesOf", [table, s]));
    const cards = await mapLimit([...Array(SEATS).keys()], SEATS, async (s) => Number(await userDecrypt(seatPlayer(s), handles[s][1], HOWL, `seat ${s} reads its card`)));
    const wolves = cards.flatMap((c, s) => (c !== 0 ? [s] : []));
    const since = (await latestBlockTime()) - dealtAt;
    log(`every card read by ${since}s after the deal; wolves at seats ${wolves.join(" and ")}`);
    check(wolves.length === 2, "exactly two wolves");
    check(wolves.length === 2 && partnerFromCard(cards[wolves[0]]) === wolves[1] && partnerFromCard(cards[wolves[1]]) === wolves[0], "each wolf's card names the other wolf");
    if (wolves.length !== 2) throw new Error(`the deal made ${wolves.length} wolves`);
    run.wolves = { a: wolves[0], b: wolves[1] };
    const acl = (h: Hex, who: Address) => readAt<boolean>(ZAMA_SEPOLIA.acl as Address, aclAbi, "persistAllowed", [h, who]);
    // Runs while the night does.
    const privacy = (async () => {
      const own = await mapLimit([...Array(SEATS).keys()], 5, (s) => acl(handles[s][1], run.seats[s].player));
      const other = await mapLimit([...Array(SEATS).keys()], 5, (s) => acl(handles[s][1], run.seats[(s + 1) % SEATS].player));
      const keeperSeat = run.seats.findIndex((x) => x.player === keeper.address);
      const byKeeper = await mapLimit([...Array(SEATS).keys()].filter((s) => s !== keeperSeat), 5, (s) => acl(handles[s][1], keeper.address));
      check(own.every(Boolean), "the ACL lets every player decrypt their own card");
      check(!other.some(Boolean) && !byKeeper.some(Boolean), "the ACL lets no player, and not the keeper, decrypt anyone else's card");
      let leaked = false;
      try {
        await sdkOf(seatPlayer(0)).decryption.decryptValues([{ encryptedValue: handles[1][1], contractAddress: HOWL }]);
        leaked = true;
      } catch {
        // refused, as it should be
      }
      check(!leaked, "seat 0 asking the KMS for seat 1's card is refused");
    })();

    // ── 6. The night
    step(`6. The night: ${MOONS} moons of ${MOON_SECS}s, every accusation encrypted by its own player`);
    const [x, y] = wolves;
    const intended = scriptPicks(x, y);
    run.intendedPicks = intended;
    const sealed: (number | null)[][] = [...Array(SEATS)].map(() => [null, null, null]);
    let checkedTooEarly = false;
    let checkedTwice = false;
    const jobs: Promise<void>[] = [];
    for (let s = 0; s < SEATS; s++) {
      for (let m = 1; m <= MOONS; m++) {
        const pick = intended[s][m - 1];
        if (pick === null) continue;
        const p = seatPlayer(s);
        jobs.push(
          (async () => {
            let r: TransactionReceipt;
            let call: Call;
            try {
              const enc = await pool.encrypt([{ value: BigInt(pick), type: "euint8" }], HOWL, p.address, m);
              run.encryptMs.push({ what: `seal moon ${m}`, ms: enc.ms });
              call = { address: HOWL, abi: howlAbi as Abi, functionName: "seal", args: [table, enc.handles[0], enc.inputProof] };
              const rises = moonStart(dealtAt, MOON_SECS, m);
              if (!checkedTooEarly && m === 1 && (await latestBlockTime()) < rises - 10) {
                checkedTooEarly = true;
                const why = await estimate(p, call).then(() => "it would go through", reason);
                check(why === "MoonNotRisen", `a seal during the grace minute is refused (${why})`);
              }
              const now = await chainTimeAtLeast(rises);
              if (now > rises + MOON_SECS - SEAL_MARGIN_SECS) {
                run.missedSeals.push({ seat: s, moon: m, why: `encrypted too late (${now - rises}s into the moon)` });
                log(`seat ${s} misses Moon ${m}: its accusation was ready ${now - rises}s into the moon`);
                return;
              }
              r = await send(p, call, `seat ${s} seals Moon ${m} (${(enc.ms / 1000).toFixed(0)}s to encrypt, +${now - rises}s)`, { kind: "seal", seat: s, moon: m }, 4);
            } catch (e) {
              run.missedSeals.push({ seat: s, moon: m, why: reason(e) });
              log(`seat ${s} Moon ${m} seal failed: ${reason(e)}`);
              return;
            }
            const moon = Number(howlEvents(r, "Sealed")[0].moon);
            sealed[s][moon - 1] = pick;
            if (moon !== m) run.missedSeals.push({ seat: s, moon: m, why: `landed in Moon ${moon}` });
            if (checkedTwice || moon !== m) return;
            checkedTwice = true;
            try {
              // At the seal's own block, so a lagging node can't answer from before it.
              const why = await estimate(p, call, r.blockNumber).then(() => "it would go through", reason);
              check(why === "AlreadySealedThisMoon", `sealing twice in one moon is refused (${why})`);
              const mine = await readHowl<Handles>("handlesOf", [table, s]);
              const back = await userDecrypt(p, mine[3][m - 1] as Hex, HOWL, `seat ${s} re-reads its accusation`);
              check(Number(back) === pick, `seat ${s} can read back its own sealed accusation (${back})`);
              const nosy = await acl(mine[3][m - 1] as Hex, run.seats[(s + 1) % SEATS].player);
              const pts = await acl(mine[2], p.address);
              check(!nosy && !pts, "nobody else can read that accusation, and nobody can read a score before the reveal");
            } catch (e) {
              check(false, `the checks after seat ${s}'s first seal ran (${reason(e)})`);
            }
          })(),
        );
      }
    }
    // While the night runs: the reveal can't start early.
    jobs.push(
      (async () => {
        await chainTimeAtLeast(moonStart(dealtAt, MOON_SECS, MOONS) + 5);
        const why = await estimate(keeper, { address: HOWL, abi: howlAbi as Abi, functionName: "beginReveal", args: [table] }).then(() => "it would go through", reason);
        check(why === "NightNotOver", `beginReveal during Moon 3 is refused (${why})`);
      })().catch((e) => check(false, `the early-reveal check ran (${reason(e)})`)),
    );
    // A failed read here is a failed check, not a reason to abandon the night.
    jobs.push(privacy.catch((e) => check(false, `the card privacy checks ran (${reason(e)})`)));
    await Promise.all(jobs);
    run.sealedPicks = sealed;
    save();
    const n = sealed.flat().filter((v) => v !== null).length;
    const planned = intended.flat().filter((v) => v !== null).length;
    log(`${n} of ${planned} planned accusations sealed`);
    check(n === planned, `every planned accusation was sealed in its moon (${n}/${planned})`);

    await finishGame(table, keeper, byAddress, { sealed, wolves: [x, y] });
  } finally {
    pool.close();
  }
}

/** Everything a game needs, short of playing one: no transaction is sent and no record written. */
async function preflight(deployer: LocalAccount, keeper: LocalAccount) {
  step("Preflight");
  const block = await pub.getBlock();
  log(`latest block ${block.number}, base fee ${(Number(block.baseFeePerGas ?? 0n) / 1e9).toFixed(3)} gwei`);
  for (const [who, a] of [["deployer", deployer], ["keeper", keeper]] as const) {
    log(`${who.padEnd(8)} ${a.address}  ${formatEther(await pub.getBalance({ address: a.address }))} ETH, ${formatCusdt(await cusdtBalance(a))} cUSDT`);
  }
  check(true, "the deployer and the keeper each decrypt their own cUSDT balance");

  const name = stringToHex("preflight", { size: 32 });
  const open = await estimate(keeper, { address: HOWL, abi: howlAbi as Abi, functionName: "createTable", args: [name, MOON_SECS, false, false] }).then(String, reason);
  check(/^\d+$/.test(open), `the keeper could open a ${MOON_SECS}s table (estimate: ${open} gas)`);

  const pool = new EncryptPool(WORKERS);
  try {
    const t = Date.now();
    const encs = await Promise.all(Array.from({ length: WORKERS }, () => pool.encrypt([{ value: STAKE, type: "euint64" }], CUSDT, deployer.address, 0)));
    const each = encs.map((e) => (e.ms / 1000).toFixed(1)).join("s, ");
    check(encs.every((e) => e.handles.length === 1 && e.inputProof.length > 2), `${WORKERS} encrypt workers made ${WORKERS} stakes side by side in ${((Date.now() - t) / 1000).toFixed(0)}s (${each}s each, after warm-up)`);
    // A stake for a table that doesn't exist: cUSDT must hand it to Howl, and Howl must decode it.
    const nowhere = (await readHowl<bigint>("tableCount")) + 1_000n;
    const why = await estimate(deployer, {
      address: CUSDT,
      abi: stakeAbi,
      functionName: "confidentialTransferAndCall",
      args: [HOWL, encs[0].handles[0], encs[0].inputProof, stakeData(nowhere)],
    }).then(() => "it would go through", reason);
    check(why === "NoSuchTable", `an encrypted stake reaches Howl through cUSDT and its seat data decodes (table ${nowhere}: ${why})`);
  } finally {
    pool.close();
  }
  log(`this process: ${Math.round(process.memoryUsage().rss / 2 ** 20)} MB; ${Math.round(os.freemem() / 2 ** 20)} MB of RAM free`);
  try {
    const players = playersFrom(deployer, keeper);
    check(true, `${players.length} player wallets configured (${players.filter((p) => p.address !== deployer.address && p.address !== keeper.address).length} test wallets)`);
  } catch (e) {
    log(`players: ${(e as Error).message}`);
  }
}

/** Reveal, settle and pay, all derived from the chain, so it also finishes a table a dead run left behind. */
async function finishGame(
  table: bigint,
  keeper: LocalAccount,
  byAddress: Map<string, LocalAccount>,
  known?: { sealed: Picks[]; wolves: [number, number] },
) {
  let info = await tableInfo(table);
  if (!["Night", "Revealing", "Settled"].includes(PHASES[info.phase])) {
    throw new Error(`table ${table} is ${PHASES[info.phase]}: it was never dealt, so there is nothing to reveal (a table stuck filling can be cancelled after the fill timeout)`);
  }
  const seatsNow = await readHowl<readonly SeatRow[]>("seatsOf", [table]);
  if (!run.seats.length) run.seats = seatsNow.map((s, i) => ({ seat: i, player: s.player }));
  if (!run.dealtAt) run.dealtAt = info.dealtAt;

  if (PHASES[info.phase] === "Night") {
    step("7. Moon 3 sets: the reveal");
    const end = nightEnd(info.dealtAt, info.moonSecs);
    await chainTimeAtLeast(end);
    await send(keeper, { address: HOWL, abi: howlAbi as Abi, functionName: "beginReveal", args: [table] }, "beginReveal", { kind: "beginReveal" }, 10);
    info = await tableInfo(table);
  }

  // Every accusation is public now: rebuild the night from the chain alone, as /proof will.
  const handles = await mapLimit([...Array(SEATS).keys()], 5, (s) => readHowl<Handles>("handlesOf", [table, s]));
  const pickHandles: { s: number; m: number; h: Hex }[] = [];
  handles.forEach((h, s) => h[3].forEach((ph, m) => !isZero(ph as Hex) && pickHandles.push({ s, m, h: ph as Hex })));
  const chainPicks: (number | null)[][] = [...Array(SEATS)].map(() => [null, null, null]);
  for (let i = 0; i < pickHandles.length; i += 10) {
    const batch = pickHandles.slice(i, i + 10);
    const out = await publicDecrypt(keeper, batch.map((b) => b.h), "decrypt the revealed accusations");
    for (const b of batch) chainPicks[b.s][b.m] = Number(clear(out.clearValues, b.h));
  }
  if (known) check(JSON.stringify(chainPicks) === JSON.stringify(known.sealed), "the revealed accusations are exactly what the players sealed");

  const list = await readHowl<readonly Hex[]>("revealHandles", [table]);
  const opened = await publicDecrypt(keeper, [...list], "decrypt the reveal list");
  const revealed = decodeAbiParameters(list.map(() => ({ type: "uint256" })), opened.abiEncodedClearValues as Hex).map(Number);
  run.revealed = revealed;
  const [wolfA, wolfB] = revealed;
  if (known) check([wolfA, wolfB].sort((a, b) => a - b).join() === [...known.wolves].sort((a, b) => a - b).join(), "the revealed wolves are the seats whose cards said wolf");
  const t = tally(wolfA, wolfB, chainPicks);
  const sealers = [...Array(SEATS).keys()].filter((s) => chainPicks[s].some((p) => p !== null));
  const expected = sealers.length ? [wolfA, wolfB, t.foundA, t.foundB, ...sealers.map((s) => t.points[s])] : [wolfA, wolfB];
  check(JSON.stringify(revealed) === JSON.stringify(expected), `the encrypted scoring matches score.ts: wolves ${wolfA},${wolfB}, found ${t.foundA}/${t.foundB}, points ${t.points.join(",")}`);

  const want = split(t.points, wolfA, wolfB, t.foundA, t.foundB);
  run.payouts = want.payouts.map(formatCusdt);
  run.house = formatCusdt(want.house);
  save();

  if (PHASES[info.phase] === "Revealing") {
    step("8. Settle with the KMS-signed results");
    const houseBefore = await readHowl<bigint>("houseBalance");
    const r = await send(keeper, { address: HOWL, abi: howlAbi as Abi, functionName: "settle", args: [table, opened.abiEncodedClearValues, opened.decryptionProof] }, "settle", { kind: "settle" });
    const ev = howlEvents(r, "Settled")[0];
    log(`settled: wolves ${ev.wolfA} and ${ev.wolfB}, house ${formatCusdt(ev.house as bigint)} cUSDT`);
    check(ev.house === want.house && (await readHowl<bigint>("houseBalance")) - houseBefore === want.house, `settle() credits the house exactly ${formatCusdt(want.house)} cUSDT`);
    info = await tableInfo(table);
  }

  let seats = await readHowl<readonly SeatRow[]>("seatsOf", [table]);
  check(PHASES[info.phase] === "Settled", "the table is settled");
  check(seats.map((s) => s.owed).join() === want.payouts.join(), `what each seat is owed on-chain is exactly payout.ts: ${want.payouts.map(formatCusdt).join(" ")}`);
  check(info.house === want.house && want.payouts.reduce((a, b) => a + b, 0n) + want.house === POT, `the house keeps exactly ${formatCusdt(want.house)} and nothing is lost (sum = 150)`);

  step("9. Pay every seat, in three batches");
  const holders = seats.map((s) => byAddress.get(s.player.toLowerCase()));
  // Only seats unpaid until now can show a balance change from this run.
  const watch = seats.map((s, i) => !s.paid && want.payouts[i] > 0n && holders[i] !== undefined);
  const before = await mapLimit(holders, 5, (a, s) => (watch[s] ? cusdtBalance(a!) : Promise.resolve(undefined)));
  const houseBefore = await readHowl<bigint>("houseBalance");
  const paid: Record<string, unknown>[] = [];
  for (const [from, to] of [[0, 5], [5, 10], [10, 15]]) {
    if (seats.slice(from, to).every((s) => s.paid)) continue;
    const r = await send(keeper, { address: HOWL, abi: howlAbi as Abi, functionName: "pay", args: [table, from, to] }, `pay seats ${from}-${to - 1}`, { kind: "pay" });
    paid.push(...howlEvents(r, "Paid"));
  }
  const expectPaid = seats.flatMap((s, i) => (!s.paid && want.payouts[i] > 0n ? [i] : []));
  check(
    paid.map((e) => Number(e.seat)).join() === expectPaid.join() && paid.every((e) => (e.amount as bigint) === want.payouts[Number(e.seat)]),
    `one Paid event per seat owed anything (${expectPaid.length}), each for exactly what payout.ts says`,
  );
  // The new balance can take a moment to show up on every RPC node: wait for it to change.
  const after = await mapLimit(holders, 5, async (a, s) => {
    if (!watch[s]) return undefined;
    let b = before[s]!;
    for (let i = 0; i < 15 && b === before[s]; i++) {
      if (i) await sleep(4_000);
      b = await cusdtBalance(a!);
    }
    return b;
  });
  const wrong = after.flatMap((b, s) => (b === undefined || b - before[s]! === want.payouts[s] ? [] : [`seat ${s}: +${formatCusdt(b - before[s]!)}`]));
  check(wrong.length === 0, `every paid player's cUSDT went up by exactly what they were owed, each decrypted by its own player${wrong.length ? ` (${wrong.join(", ")})` : ""}`);
  seats = await readHowl<readonly SeatRow[]>("seatsOf", [table]);
  check(seats.every((s) => s.paid), "every seat is marked paid");
  check((await readHowl<bigint>("houseBalance")) === houseBefore, "paying the seats never touches the house's cut");
}

function report() {
  const kinds = new Map<string, { txs: number; gas: number }>();
  for (const t of run.txs) {
    const k = kinds.get(t.kind) ?? { txs: 0, gas: 0 };
    k.txs++;
    k.gas += t.gasUsed;
    kinds.set(t.kind, k);
  }
  run.gas = Object.fromEntries([...kinds].map(([k, v]) => [k, { ...v, each: Math.round(v.gas / v.txs) }]));
  const game = [...kinds].filter(([k]) => !k.startsWith("setup")).reduce((s, [, v]) => s + v.gas, 0);
  const fee = run.txs.reduce((s, t) => s + BigInt(t.feeWei), 0n);
  const passed = run.checks.filter((c) => c.ok).length;
  if (!run.txs.length) {
    console.log(`\n${failures ? "FAILED" : "PASSED"}: ${passed}/${run.checks.length} checks.`);
    return;
  }
  console.log("\nGas on Sepolia, by transaction:");
  for (const [k, v] of kinds) console.log(`  ${k.padEnd(24)} ${String(v.txs).padStart(3)} tx  ${v.gas.toLocaleString("en-US").padStart(12)} gas  (${Math.round(v.gas / v.txs).toLocaleString("en-US")} each)`);
  console.log(`  ${"one game (no setup)".padEnd(24)}         ${game.toLocaleString("en-US").padStart(12)} gas`);
  console.log(`  ETH spent by this run: ${formatEther(fee)}`);
  if (run.encryptMs.length) {
    const ms = run.encryptMs.map((e) => e.ms);
    console.log(`  encryptions: ${ms.length}, ${(ms.reduce((a, b) => a + b, 0) / ms.length / 1000).toFixed(1)}s average, ${(Math.max(...ms) / 1000).toFixed(1)}s slowest`);
  }
  if (run.payouts) console.log(`  payouts: ${run.payouts.join(" ")} | house ${run.house}`);
  run.finishedAt = new Date().toISOString();
  save();
  console.log(`\n${failures ? "FAILED" : "PASSED"}: ${passed}/${run.checks.length} checks. Record: ${fileURLToPath(runFile)}`);
}

main()
  .catch((e) => {
    failures++;
    console.error(`\nStopped: ${reason(e)}`);
    if (run.table) console.error(`Table ${run.table} can be finished later with: npm run e2e -w contracts -- --finish ${run.table}`);
  })
  .finally(() => {
    report();
    for (const s of sdks.values()) s.terminate();
    process.exitCode = failures ? 1 : 0;
    // The SDK keeps a handle open after terminate().
    setTimeout(() => process.exit(), 500);
  });

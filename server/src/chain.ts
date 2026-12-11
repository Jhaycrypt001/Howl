// The server's one way of talking to Sepolia.
//
// Two lessons from the first Sepolia runs are baked in here:
//   * publicnode's Sepolia RPC is load-balanced, so a read straight after a write can land on a
//     node that hasn't seen it. `readHowl` retries, and `waitForBlock` lets a caller pin reads to
//     a block it knows exists.
//   * a gas estimate only prices the path the CURRENT state takes. Howl's 15th confirmSeat also
//     deals 15 cards (482,792 estimated against 7,518,212 real), so `send` takes a `minGas` floor.
//     Starving the FHE library reverts with EMPTY revert data, which looks like nothing at all.
import {
  createPublicClient,
  createWalletClient,
  encodeFunctionData,
  fallback,
  http,
  type Abi,
  type Account,
  type Hex,
  type PublicClient,
  type TransactionReceipt,
  type WalletClient,
} from "viem";
import { sepolia } from "viem/chains";
import { privateKeyToAccount } from "viem/accounts";
import { howlAbi } from "@howl/shared/abi.ts";
import { config, secret } from "./config.ts";
import { log } from "./log.ts";

const logc = log.child("chain");

/** Sepolia's hard cap on gas in one transaction. Nothing we send may exceed it. */
export const TX_GAS_CAP = 16_777_216n;

export const HOWL_ABI = howlAbi as Abi;

let pubClient: PublicClient | null = null;

export function pub(): PublicClient {
  if (pubClient) return pubClient;
  pubClient = createPublicClient({
    chain: sepolia,
    transport: fallback(
      config.rpcUrls.map((u) => http(u, { timeout: 20_000, retryCount: 2 })),
      { rank: false },
    ),
  });
  return pubClient;
}

const wallets = new Map<string, WalletClient>();

export function walletFor(account: Account): WalletClient {
  const have = wallets.get(account.address);
  if (have) return have;
  const w = createWalletClient({ account, chain: sepolia, transport: http(config.rpcUrls[0]!, { timeout: 20_000 }) });
  wallets.set(account.address, w);
  return w;
}

let keeperAccount: Account | null = null;
let passSignerAccount: Account | null = null;
let faucetAccount: Account | null = null;

/** The wallet that drives tables on chain. */
export function keeper(): Account {
  keeperAccount ??= privateKeyToAccount(secret.keeperKey());
  return keeperAccount;
}

/** The wallet that signs seat passes. Deliberately NOT the keeper: a leaked pass key mints seats,
 *  a leaked keeper key only wastes gas. */
export function passSigner(): Account {
  passSignerAccount ??= privateKeyToAccount(secret.passSignerKey());
  return passSignerAccount;
}

/** The wallet the faucet drips from. Hold only a little here. */
export function faucet(): Account {
  faucetAccount ??= privateKeyToAccount(secret.faucetKey());
  return faucetAccount;
}

export async function retry<T>(label: string, fn: () => Promise<T>, tries = 5, waitMs = 2_000): Promise<T> {
  let last: unknown;
  for (let i = 1; i <= tries; i++) {
    try {
      return await fn();
    } catch (e) {
      last = e;
      if (i === tries) break;
      logc.warn(`${label} failed, retrying`, { attempt: i, of: tries, err: msgOf(e) });
      await sleep(waitMs);
    }
  }
  throw last;
}

/** A read, swappable so a gate check can build a table state by hand instead of needing one of
 *  every shape to exist on Sepolia. */
export type ReadFn = (fn: string, args: readonly unknown[], blockNumber?: bigint) => Promise<unknown>;

/** An explicit seam, not module patching: ESM bindings are immutable, so a test that reassigned
 *  an imported `readHowl` would leave the real one being called and pass while testing nothing. */
export function setReadForTests(fn: ReadFn): () => void {
  readFn = fn;
  return () => {
    readFn = liveRead;
  };
}

/** Any read on Howl. Reads served by HowlViews arrive through Howl's fallback, so the address is
 *  always Howl's own. */
const liveRead: ReadFn = async (fn, args = [], blockNumber?) => {
  return retry(`read ${fn}`, async () => {
    const out = await pub().readContract({
      address: config.howl,
      abi: HOWL_ABI,
      functionName: fn,
      args: args as never,
      ...(blockNumber === undefined ? {} : { blockNumber }),
    });
    return out;
  });
};

let readFn: ReadFn = liveRead;

export async function readHowl<T>(fn: string, args: readonly unknown[] = [], blockNumber?: bigint): Promise<T> {
  return (await readFn(fn, args, blockNumber)) as T;
}

/** Waits until the RPC we are served reports at least `block`. Guards against a load-balanced
 *  node that hasn't caught up to a write we just made. */
export async function waitForBlock(block: bigint, tries = 20, waitMs = 1_500): Promise<void> {
  for (let i = 0; i < tries; i++) {
    if ((await pub().getBlockNumber()) >= block) return;
    await sleep(waitMs);
  }
  throw new Error(`the RPC never reached block ${block}`);
}

let feeCache: { at: number; maxFeePerGas: bigint; maxPriorityFeePerGas: bigint } | null = null;

/** Sepolia's base fee sits around 15 wei, so a floor keeps inclusion fast without real cost. */
export async function fees(): Promise<{ maxFeePerGas: bigint; maxPriorityFeePerGas: bigint }> {
  if (feeCache && Date.now() - feeCache.at < 12_000) return { maxFeePerGas: feeCache.maxFeePerGas, maxPriorityFeePerGas: feeCache.maxPriorityFeePerGas };
  const est = await retry("estimateFeesPerGas", () => pub().estimateFeesPerGas());
  const tip = est.maxPriorityFeePerGas > 50_000_000n ? est.maxPriorityFeePerGas : 50_000_000n;
  const max = est.maxFeePerGas > 200_000_000n ? est.maxFeePerGas : 200_000_000n;
  feeCache = { at: Date.now(), maxFeePerGas: max, maxPriorityFeePerGas: tip };
  return { maxFeePerGas: max, maxPriorityFeePerGas: tip };
}

export interface SendOptions {
  /** A floor for the gas limit, for a call whose real path an estimate cannot see. */
  minGas?: bigint;
  /** How many times to retry the estimate before giving up. */
  estimateTries?: number;
  value?: bigint;
  /** Called the moment the transaction is broadcast, before its receipt: from here on it may land
   *  whatever happens to this call, and a caller that keeps books must count it. */
  onHash?: (hash: Hex) => void;
}

export interface SentTx {
  hash: Hex;
  /** Absent only when a gate check has stubbed the send: nothing here fabricates a receipt, because
   *  a made-up block number read back as truth is worse than a missing field a caller must handle. */
  receipt?: TransactionReceipt;
  gasUsed: bigint;
}

/** A send, swappable so a gate check can assert WHICH call the keeper decided on without spending
 *  real gas on every branch. */
export type SendFn = (fn: string, args: readonly unknown[], label: string, opts: SendOptions) => Promise<SentTx>;

/** An explicit seam, for the same reason as `setReadForTests`. Null means "really send it". */
let sendFn: SendFn | null = null;

export function setSendForTests(fn: SendFn): () => void {
  sendFn = fn;
  return () => {
    sendFn = null;
  };
}

/** Encodes, estimates, pads, floors, caps, sends and waits. One place, so every call the keeper
 *  makes gets the same treatment. */
export async function sendHowl(account: Account, fn: string, args: readonly unknown[], label: string, opts: SendOptions = {}): Promise<SentTx> {
  if (sendFn) return sendFn(fn, args, label, opts);
  const data = encodeFunctionData({ abi: HOWL_ABI, functionName: fn, args: args as never });
  return sendRaw(account, config.howl, data, label, opts);
}

/**
 * One send at a time per key. Two sends racing from the same key both ask a node for the next
 * nonce, get the same answer, and one of them is dropped or replaces the other. Until 3.5 the
 * keeper only ever sent from inside its own loop, one call after another; now a player opening a
 * table from the lobby sends from the keeper's key too, in the middle of whatever the loop is
 * doing. The lane is held until the receipt, not just the send: Sepolia's public nodes are load
 * balanced, and the next one asked may not have seen the first transaction yet.
 */
const lanes = new Map<string, Promise<unknown>>();

function inLane<T>(address: string, fn: () => Promise<T>): Promise<T> {
  const key = address.toLowerCase();
  const prev = lanes.get(key) ?? Promise.resolve();
  const next = prev.then(fn, fn);
  lanes.set(key, next);
  next.then(
    () => lanes.get(key) === next && lanes.delete(key),
    () => lanes.get(key) === next && lanes.delete(key),
  );
  return next;
}

export function sendRaw(account: Account, to: Hex, data: Hex | undefined, label: string, opts: SendOptions = {}): Promise<SentTx> {
  return inLane(account.address, () => sendNow(account, to, data, label, opts));
}

async function sendNow(account: Account, to: Hex, data: Hex | undefined, label: string, opts: SendOptions): Promise<SentTx> {
  const est = await retry(
    `estimate ${label}`,
    () =>
      pub().estimateGas({
        account,
        to,
        ...(data ? { data } : {}),
        ...(opts.value === undefined ? {} : { value: opts.value }),
      }),
    opts.estimateTries ?? 5,
    3_000,
  );
  const padded = est + est / 5n;
  const want = opts.minGas && opts.minGas > padded ? opts.minGas : padded;
  const gas = want > TX_GAS_CAP ? TX_GAS_CAP : want;
  const f = await fees();
  const hash = await retry(`send ${label}`, () =>
    walletFor(account).sendTransaction({
      account,
      chain: sepolia,
      to,
      ...(data ? { data } : {}),
      ...(opts.value === undefined ? {} : { value: opts.value }),
      gas,
      ...f,
    }),
  );
  logc.info(`sent ${label}`, { hash, gas, est });
  opts.onHash?.(hash);
  const receipt = await pub().waitForTransactionReceipt({ hash, timeout: 300_000, pollingInterval: 2_000 });
  if (receipt.status !== "success") {
    // An empty revert with gasUsed close to the limit means the call was starved, not rejected.
    const starved = receipt.gasUsed >= (gas * 97n) / 100n;
    throw new Error(`${label} reverted (gasUsed ${receipt.gasUsed} of ${gas}${starved ? "; it ran out of gas, so raise minGas" : ""}) tx ${hash}`);
  }
  logc.info(`ok ${label}`, { gasUsed: receipt.gasUsed, block: receipt.blockNumber });
  return { hash, receipt, gasUsed: receipt.gasUsed };
}

export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export function msgOf(e: unknown): string {
  if (e instanceof Error) return e.message.split("\n")[0] ?? e.message;
  return String(e);
}

export const short = (a: string): string => `${a.slice(0, 6)}..${a.slice(-4)}`;

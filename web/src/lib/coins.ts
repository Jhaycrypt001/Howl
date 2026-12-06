// Test coins: the PDF's "Wrap test USDT → cUSDT", done by the player's own wallet.
//
// cUSDT on Sepolia is Zama's confidential wrapper around a plain test USDT that anyone may mint.
// Getting some takes three transactions, and Howl's server plays no part in any of them:
//   1. mint test USDT to yourself (the mock's mint is public, up to 1M a call);
//   2. approve: let cUSDT take that USDT;
//   3. wrap: cUSDT pulls the USDT in and credits you the same amount, encrypted.
// A step already done is skipped. USDT already held isn't minted again, and an allowance already
// given isn't asked for again, so a run cut short (a cancelled pop-up, a closed tab) picks up
// where it stopped.
//
// Every send carries its own gas limit, from what these calls cost on Sepolia for a first-time
// holder: mint 142k, approve 130k, wrap 819k–842k. With fixed limits nothing is estimated between
// steps, where a public node a block behind would still see no allowance and call a good wrap a
// revert.
import { createWalletClient, custom, parseAbi, type Address, type Hex } from "viem";
import { sepolia } from "viem/chains";
import { formatCusdt } from "@howl/shared/rules.ts";
import { CUSDT, TEST_USDT } from "@howl/shared/sepolia.ts";
import { isZeroHandle, publicClient } from "./chain.ts";
import { walletMessage, type Eip1193 } from "./wallet.ts";

/** What one run gives: 100 cUSDT, ten seats' worth (6 decimals). Test money, worth nothing. */
export const GIFT = 100_000_000n;

export const GAS = { mint: 200_000n, approve: 180_000n, wrap: 1_200_000n } as const;

export type CoinKind = keyof typeof GAS;

const usdtAbi = parseAbi([
  "function balanceOf(address account) view returns (uint256)",
  "function allowance(address owner, address spender) view returns (uint256)",
  "function mint(address to, uint256 amount)",
  "function approve(address spender, uint256 amount) returns (bool)",
]);
const cusdtAbi = parseAbi([
  "function wrap(address to, uint256 amount)",
  "function confidentialBalanceOf(address account) view returns (bytes32)",
]);

/** The sends a run needs, given what the wallet already holds and has allowed. */
export function planCoins(usdt: bigint, allowance: bigint, amount: bigint = GIFT): CoinKind[] {
  const plan: CoinKind[] = [];
  if (usdt < amount) plan.push("mint");
  if (allowance < amount) plan.push("approve");
  plan.push("wrap");
  return plan;
}

export type CoinStep =
  | { step: "checking" }
  /** Waiting for the wallet to sign: a pop-up for an extension, a moment for the Howl wallet. */
  | { step: "signing"; kind: CoinKind; n: number; of: number }
  | { step: "landing"; kind: CoinKind; n: number; of: number; tx: Hex }
  /** The wrap landed; waiting for the new sealed balance to show on a public node. */
  | { step: "settling"; tx: Hex };

export class CoinError extends Error {
  readonly tx: Hex | null;

  constructor(message: string, tx: Hex | null = null) {
    super(message);
    this.tx = tx;
  }
}

/** The reads a run needs. The app's public client by default; a stand-in in the tests. */
export interface CoinReader {
  readContract: typeof publicClient.readContract;
  getBalance: typeof publicClient.getBalance;
  getBlockNumber: typeof publicClient.getBlockNumber;
  estimateFeesPerGas: typeof publicClient.estimateFeesPerGas;
  waitForTransactionReceipt: typeof publicClient.waitForTransactionReceipt;
}

export interface CoinRun {
  provider: Eip1193;
  address: Address;
  onStep: (s: CoinStep) => void;
  amount?: bigint;
  reader?: CoinReader;
  /** How often, and how long, to look for the new balance after the wrap. */
  settleEveryMs?: number;
  settleForMs?: number;
  /** How many more times, and how far apart, to look again when a public node is behind. */
  looks?: number;
  lookMs?: number;
}

/** Where a read is made: the latest block, or a given one. */
type At = { blockNumber?: bigint };

const handleOf = (r: CoinReader, a: Address, at: At = {}): Promise<Hex> =>
  r.readContract({ ...at, address: CUSDT, abi: cusdtAbi, functionName: "confidentialBalanceOf", args: [a] });

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const later = (a: bigint, b: bigint) => (a > b ? a : b);

/**
 * The block each wallet's last send here landed in, by lower-case address. A public node a block
 * behind still shows the USDT and the allowance that wrap went on to spend, and a run planned on
 * that skips the mint and ends in a reverted wrap. So once one of ours has landed, the next run
 * reads at that block or later.
 */
const landed = new Map<string, bigint>();

/** Mints, allows and wraps, skipping what's done. Resolves with the wrap's transaction. */
export async function getTestCusdt(run: CoinRun): Promise<{ tx: Hex; amount: bigint; block: bigint }> {
  const { provider, address: me, onStep } = run;
  const amount = run.amount ?? GIFT;
  const r = run.reader ?? (publicClient as unknown as CoinReader);
  const looks = run.looks ?? 4;
  const lookMs = run.lookMs ?? 2_500;

  onStep({ step: "checking" });
  const floor = landed.get(me.toLowerCase());
  const readAll = async () => {
    // A node that hasn't reached the block answers with an error ("header not found"), not old
    // numbers, so an error here means look again, not give up.
    const at: At = floor === undefined ? {} : { blockNumber: later(floor, await r.getBlockNumber({ cacheTime: 0 }).catch(() => floor)) };
    return Promise.all([
      r.readContract({ ...at, address: TEST_USDT, abi: usdtAbi, functionName: "balanceOf", args: [me] }),
      r.readContract({ ...at, address: TEST_USDT, abi: usdtAbi, functionName: "allowance", args: [me, CUSDT] }),
      r.getBalance({ ...at, address: me }),
      r.estimateFeesPerGas(),
      handleOf(r, me, at).catch(() => null),
    ]);
  };
  let reads: Awaited<ReturnType<typeof readAll>> | null = null;
  for (let i = 0; !reads; i++) {
    try {
      reads = await readAll();
    } catch (e) {
      if (floor === undefined) throw e;
      if (i >= looks) throw new CoinError("Sepolia's public nodes are a little behind. Try again in a few seconds.");
      await wait(lookMs);
    }
  }
  const [usdt, allowed, wei, fees, before] = reads;
  const plan = planCoins(usdt, allowed, amount);

  // Every limit has to be covered up front, so check before the first pop-up, not after it. Gas
  // that only just arrived (from the faucet in step 2, say) can still read as none on a public
  // node a block behind, so look again for a few seconds before saying there isn't any.
  const need = plan.reduce((sum, k) => sum + GAS[k], 0n) * fees.maxFeePerGas;
  let gas = wei;
  for (let i = 0; gas < need && i < looks; i++) {
    await wait(lookMs);
    gas = await r.getBalance({ address: me }).catch(() => gas);
  }
  if (gas < need) throw new CoinError("This wallet needs a little Sepolia ETH for gas first. Step 2 has free gas.");

  const wallet = createWalletClient({ account: me, chain: sepolia, transport: custom(provider) });
  let wrapTx: Hex | null = null;
  let wrapBlock = 0n;

  for (const [i, kind] of plan.entries()) {
    const at = { kind, n: i + 1, of: plan.length };
    onStep({ step: "signing", ...at });
    let tx: Hex;
    if (kind === "mint") {
      tx = await wallet.writeContract({ address: TEST_USDT, abi: usdtAbi, functionName: "mint", args: [me, amount - usdt], gas: GAS.mint });
    } else if (kind === "approve") {
      tx = await wallet.writeContract({ address: TEST_USDT, abi: usdtAbi, functionName: "approve", args: [CUSDT, amount], gas: GAS.approve });
    } else {
      tx = await wallet.writeContract({ address: CUSDT, abi: cusdtAbi, functionName: "wrap", args: [me, amount], gas: GAS.wrap });
      wrapTx = tx;
    }
    onStep({ step: "landing", ...at, tx });
    const receipt = await r.waitForTransactionReceipt({ hash: tx, timeout: 180_000 }).catch(() => {
      throw new CoinError("Sepolia hasn't included it yet. It may still land: check it on Etherscan before trying again.", tx);
    });
    landed.set(me.toLowerCase(), receipt.blockNumber);
    if (kind === "wrap") wrapBlock = receipt.blockNumber;
    if (receipt.status !== "success") throw new CoinError(`The ${WORD[kind]} didn't go through on Sepolia.`, tx);
  }

  // The wrap is in a block; wait (briefly) until a public node shows the new handle too, so the
  // balance the player sees next isn't the old one.
  const tx = wrapTx!;
  onStep({ step: "settling", tx });
  const every = run.settleEveryMs ?? 2_000;
  const until = Date.now() + (run.settleForMs ?? 30_000);
  while (Date.now() < until) {
    const now = await handleOf(r, me).catch(() => null);
    if (now && !isZeroHandle(now) && now !== before) break;
    await wait(every);
  }
  return { tx, amount, block: wrapBlock };
}

const WORD: Record<CoinKind, string> = { mint: "mint", approve: "approval", wrap: "wrap" };

/** What each step does, in a few words. */
export function stepWords(kind: CoinKind, amount: bigint = GIFT): string {
  switch (kind) {
    case "mint":
      return `mint ${formatCusdt(amount)} test USDT`;
    case "approve":
      return "let cUSDT take it";
    case "wrap":
      return `wrap it into ${formatCusdt(amount)} cUSDT`;
  }
}

/** Every error in a chain of causes (viem wraps the wallet's own error a few layers deep). */
function* causes(e: unknown): Generator<{ name?: string; message?: string; code?: unknown }> {
  let at = e as { cause?: unknown } | null;
  for (let i = 0; at && i < 8; i++) {
    yield at as { name?: string; message?: string; code?: unknown };
    at = (at.cause as { cause?: unknown } | null) ?? null;
  }
}

/** A failed run, in words. */
export function coinsMessage(e: unknown): string {
  if (e instanceof CoinError) return e.message;
  for (const c of causes(e)) {
    if (c.name === "InsufficientFundsError" || /insufficient funds/i.test(c.message ?? "")) {
      return "Not enough Sepolia ETH for gas. Step 2 has free gas.";
    }
    if (c.name === "ChainMismatchError") return "Your wallet is on another network. Switch it to Sepolia in step 2.";
  }
  return walletMessage(e);
}

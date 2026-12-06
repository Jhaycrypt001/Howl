// Money for the bots: reading a bot's cUSDT with the bot's own key, keeping every bot able to pay
// for its seat and its gas, and writing down every wei that moves.
//
// Two sources, on purpose:
//   * Gas (Sepolia ETH) comes from the deployer, only when a bot runs low, and never more than
//     BOT_TOPUP_ETH_PER_DAY across all bots in one UTC day. A busy day that hits the cap makes the
//     bots wait, it never empties the deployer.
//   * Test cUSDT the bot makes ITSELF: test USDT is free to mint, so a bot that is short mints,
//     approves and wraps its own. Nobody's coins are moved to a bot.
//
// A cUSDT balance is ciphertext, so only the bot's own key can read it. Reading it costs a
// round-trip to Zama's relayer, so the clear value is kept here and adjusted as the bot stakes;
// it is read again after a table it sat at finishes, when winnings or refunds may have arrived.
import { encodeFunctionData, formatEther, parseAbi, parseEther, parseUnits, type Hex } from "viem";
import { privateKeyToAccount, type HDAccount } from "viem/accounts";
import { ZamaSDK } from "@zama-fhe/sdk";
import { sepolia as sepoliaFhe } from "@zama-fhe/sdk/chains";
import { node } from "@zama-fhe/sdk/node";
import { createConfig } from "@zama-fhe/sdk/viem";
import { CUSDT, TEST_USDT } from "@howl/shared/sepolia.ts";
import { STAKE, formatCusdt } from "@howl/shared/rules.ts";
import { config, secret } from "../config.ts";
import { now, one, run, utcDay } from "../db.ts";
import { pub, retry, sendRaw, short, walletFor, type SendOptions, type SentTx } from "../chain.ts";
import { log } from "../log.ts";

const logm = log.child("bots:money");

export const usdtAbi = parseAbi(["function mint(address to, uint256 amount)", "function approve(address spender, uint256 amount) returns (bool)"]);
export const cusdtAbi = parseAbi([
  "function wrap(address to, uint256 amount)",
  "function confidentialBalanceOf(address account) view returns (bytes32)",
  "function confidentialTransferAndCall(address to, bytes32 encryptedAmount, bytes inputProof, bytes data) returns (bytes32)",
]);

function envEth(name: string, fallback: string): bigint {
  const v = process.env[name]?.trim();
  try {
    return parseEther(v || fallback);
  } catch {
    return parseEther(fallback);
  }
}

/** What a bot is topped up to, and the level that triggers a top-up. */
export const BOT_ETH = envEth("BOT_ETH", "0.02");
export const BOT_ETH_MIN = envEth("BOT_ETH_MIN", "0.006");
/** The most the deployer sends to bots in one UTC day, all bots together. */
export const BOT_TOPUP_ETH_PER_DAY = envEth("BOT_TOPUP_ETH_PER_DAY", "0.3");
/** A bot short of a stake makes this much test cUSDT for itself. */
export const BOT_CUSDT_MAKE = parseUnits(process.env.BOT_CUSDT?.trim() || "50", 6);

const isZero = (h: string): boolean => /^0x0*$/.test(h);

// ── Reading cUSDT ────────────────────────────────────────────────────────────────────────────────

const sdks = new Map<string, ZamaSDK>();
/** A Zama session signed by the bot's own key, for reading the bot's own balance and nothing else. */
export function sdkOf(a: HDAccount): ZamaSDK {
  let s = sdks.get(a.address);
  if (!s) {
    const fheChain = { ...sepoliaFhe, id: config.chainId };
    s = new ZamaSDK(createConfig({ chains: [fheChain], publicClient: pub(), walletClient: walletFor(a), relayers: { [fheChain.id]: node() } }));
    sdks.set(a.address, s);
  }
  return s;
}

/** Decrypts a bot's cUSDT balance with its own key. Pinned to `blockNumber` when given, so a
 *  load-balanced node can't hand back the balance from before a write we just made. */
export async function cusdtOf(a: HDAccount, blockNumber?: bigint): Promise<bigint> {
  const h = (await retry(`read ${short(a.address)}'s cUSDT handle`, () =>
    pub().readContract({ address: CUSDT, abi: cusdtAbi, functionName: "confidentialBalanceOf", args: [a.address], ...(blockNumber ? { blockNumber } : {}) }),
  )) as Hex;
  if (isZero(h)) return 0n;
  const out = await retry(`decrypt ${short(a.address)}'s cUSDT`, () => sdkOf(a).decryption.decryptValues([{ encryptedValue: h, contractAddress: CUSDT }]), 20, 4_000);
  const want = h.toLowerCase();
  for (const [k, v] of Object.entries(out as Record<string, unknown>)) if (k.toLowerCase() === want) return BigInt(v as bigint);
  throw new Error(`no clear value came back for ${short(a.address)}'s cUSDT`);
}

/** Runs `fn` over `items`, at most `n` at a time, keeping the order of the results. */
export async function mapLimit<T, R>(items: T[], n: number, fn: (t: T, i: number) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i]!, i);
      }
    }),
  );
  return out;
}

// ── The record of every bot transaction ──────────────────────────────────────────────────────────

/** Writes down one transaction a bot (or the deployer, for a bot) sent, with its real fee. */
export function recordTx(bot: number, tableId: number | null, kind: string, sent: SentTx): void {
  const r = sent.receipt;
  const fee = r ? r.gasUsed * r.effectiveGasPrice : 0n;
  run(
    "INSERT INTO bot_txs (bot, table_id, kind, tx_hash, gas_used, fee_wei, day, at) VALUES (?,?,?,?,?,?,?,?)",
    bot,
    tableId,
    kind,
    sent.hash,
    Number(sent.gasUsed),
    fee.toString(),
    utcDay(),
    now(),
  );
}

/** Sends from a bot's own key and records it. */
export async function botSend(bot: number, a: HDAccount, tableId: number | null, kind: string, to: Hex, data: Hex, label: string, opts: SendOptions = {}): Promise<SentTx> {
  const sent = await sendRaw(a, to, data, label, opts);
  recordTx(bot, tableId, kind, sent);
  return sent;
}

/** What the bots have spent: gas they paid, and what the deployer sent them. Wei, as strings. */
export function spendSummary(day = utcDay()): { day: string; txs: number; gasWei: string; topupWei: string; topupCapWei: string } {
  const g = one<{ n: number; fee: string | null }>("SELECT COUNT(*) AS n, SUM(CAST(fee_wei AS REAL)) AS fee FROM bot_txs WHERE day = ?", day);
  return {
    day,
    txs: Number(g?.n ?? 0),
    gasWei: BigInt(Math.round(Number(g?.fee ?? 0))).toString(),
    topupWei: topupsToday(day).toString(),
    topupCapWei: BOT_TOPUP_ETH_PER_DAY.toString(),
  };
}

// ── Keeping a bot able to play ───────────────────────────────────────────────────────────────────

function topupsToday(day = utcDay()): bigint {
  const r = one<{ wei: string | null }>("SELECT SUM(CAST(amount AS REAL)) AS wei FROM bot_topups WHERE kind = 'eth' AND day = ?", day);
  return BigInt(Math.round(Number(r?.wei ?? 0)));
}

let funder: HDAccount | ReturnType<typeof privateKeyToAccount> | null = null;
function deployer() {
  funder ??= privateKeyToAccount(secret.deployerKey());
  return funder;
}

/** Thrown when a bot can't be made ready to play; the message is fit for a player to read. */
export class BotMoneyError extends Error {}

/** Makes sure a bot holds enough Sepolia ETH for a game, topping it up from the deployer if not. */
export async function ensureEth(bot: number, a: HDAccount): Promise<void> {
  const have = await retry("bot balance", () => pub().getBalance({ address: a.address }));
  if (have >= BOT_ETH_MIN) return;
  const want = BOT_ETH - have;
  const spent = topupsToday();
  if (spent + want > BOT_TOPUP_ETH_PER_DAY) {
    throw new BotMoneyError(`The bots have used today's gas allowance (${formatEther(BOT_TOPUP_ETH_PER_DAY)} Sepolia ETH). It resets at midnight UTC.`);
  }
  const d = deployer();
  logm.info(`topping up bot ${bot} with gas`, { bot: short(a.address), eth: formatEther(want) });
  const sent = await sendRaw(d, a.address, undefined, `gas ${formatEther(want)} ETH to bot ${bot}`, { value: want });
  run("INSERT INTO bot_topups (bot, kind, amount, tx_hash, day, at) VALUES (?,?,?,?,?,?)", bot, "eth", want.toString(), sent.hash, utcDay(), now());
  recordTx(bot, null, "topup-gas-fee", sent);
}

/** The bot's cUSDT as last read, adjusted for every stake since. Null when it must be read. */
const cusdtKnown = new Map<number, bigint>();
const cusdtReading = new Map<number, Promise<bigint>>();

/** Forget what we think a bot holds, so the next stake reads it again. After a table pays out. */
export function forgetCusdt(bot: number): void {
  cusdtKnown.delete(bot);
}

/** Records that a bot just staked, without another decrypt. */
export function spentStake(bot: number): void {
  const k = cusdtKnown.get(bot);
  if (k !== undefined) cusdtKnown.set(bot, k > STAKE ? k - STAKE : 0n);
}

async function knownCusdt(bot: number, a: HDAccount): Promise<bigint> {
  const k = cusdtKnown.get(bot);
  if (k !== undefined) return k;
  let p = cusdtReading.get(bot);
  if (!p) {
    p = cusdtOf(a).finally(() => cusdtReading.delete(bot));
    cusdtReading.set(bot, p);
  }
  const v = await p;
  cusdtKnown.set(bot, v);
  return v;
}

/** One bot making its own cUSDT at a time per bot: two tables asking at once must not mint twice. */
const making = new Map<number, Promise<void>>();

/** Makes sure a bot can stake 10 cUSDT, minting and wrapping its own test cUSDT if it's short. */
export async function ensureCusdt(bot: number, a: HDAccount): Promise<void> {
  const busy = making.get(bot);
  if (busy) await busy;
  if ((await knownCusdt(bot, a)) >= STAKE) return;
  const p = (async () => {
    const amount = BOT_CUSDT_MAKE;
    logm.info(`bot ${bot} is short of a stake; making its own test cUSDT`, { bot: short(a.address), amount: formatCusdt(amount) });
    await botSend(bot, a, null, "mint", TEST_USDT, encodeFunctionData({ abi: usdtAbi, functionName: "mint", args: [a.address, amount] }), `bot ${bot} mints ${formatCusdt(amount)} test USDT`);
    await botSend(bot, a, null, "approve", TEST_USDT, encodeFunctionData({ abi: usdtAbi, functionName: "approve", args: [CUSDT, amount] }), `bot ${bot} approves the wrap`);
    const w = await botSend(bot, a, null, "wrap", CUSDT, encodeFunctionData({ abi: cusdtAbi, functionName: "wrap", args: [a.address, amount] }), `bot ${bot} wraps ${formatCusdt(amount)} cUSDT`);
    run("INSERT INTO bot_topups (bot, kind, amount, tx_hash, day, at) VALUES (?,?,?,?,?,?)", bot, "cusdt", amount.toString(), w.hash, utcDay(), now());
    // Read back at the wrap's block: the next stake is only worth sending if the coins are there.
    const v = await cusdtOf(a, w.receipt?.blockNumber);
    cusdtKnown.set(bot, v);
    if (v < STAKE) throw new BotMoneyError(`Bot ${bot} wrapped test cUSDT but still reads ${formatCusdt(v)}.`);
  })();
  making.set(bot, p);
  try {
    await p;
  } finally {
    making.delete(bot);
  }
}

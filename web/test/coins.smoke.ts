// Test coins (coins.ts): mint test USDT, let cUSDT take it, wrap it. Checked in Node with no
// network: Sepolia is played by stand-ins that record what they're sent and act out what each
// transaction would do to the wallet's balances.
//
//   npm run smoke:coins -w web
//
// Every key in here is made by the test for the test, thrown away at the end, and never printed.
import { custom, decodeFunctionData, keccak256, parseAbi, parseTransaction, recoverTransactionAddress, type Address, type Hex } from "viem";
import { generatePrivateKey } from "viem/accounts";
import { CUSDT, TEST_USDT } from "@howl/shared/sepolia.ts";
import { addressOfKey, burnerProvider } from "../src/lib/burner.ts";
import { CoinError, coinsMessage, GAS, getTestCusdt, GIFT, planCoins, type CoinReader, type CoinStep } from "../src/lib/coins.ts";
import { walletMessage } from "../src/lib/wallet.ts";
import { retryTransient, zamaMessage } from "../src/lib/zama.ts";

let pass = 0;
let fail = 0;
function check(name: string, ok: boolean, detail = ""): void {
  if (ok) pass++;
  else fail++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${!ok && detail ? `  (${detail})` : ""}`);
}
async function rejects(p: Promise<unknown>): Promise<unknown> {
  try {
    await p;
    return null;
  } catch (e) {
    return e ?? new Error("rejected with nothing");
  }
}
const same = (a: unknown, b: unknown) => JSON.stringify(a, (_k, v) => (typeof v === "bigint" ? `${v}n` : v)) === JSON.stringify(b, (_k, v) => (typeof v === "bigint" ? `${v}n` : v));

/* --- the plan ------------------------------------------------------------------------------ */

check("a new wallet mints, approves and wraps", same(planCoins(0n, 0n), ["mint", "approve", "wrap"]));
check("USDT already held isn't minted again", same(planCoins(GIFT, 0n), ["approve", "wrap"]));
check("an allowance already given isn't asked for again", same(planCoins(GIFT, GIFT), ["wrap"]));
check("a little USDT still mints the rest", same(planCoins(GIFT - 1n, GIFT * 5n), ["mint", "wrap"]));
check("the plan follows the amount asked for", same(planCoins(10n, 10n, 10n), ["wrap"]));

/* --- a stand-in Sepolia --------------------------------------------------------------------- */

const usdtAbi = parseAbi(["function mint(address to, uint256 amount)", "function approve(address spender, uint256 amount) returns (bool)"]);
const cusdtAbi = parseAbi(["function wrap(address to, uint256 amount)"]);
const ZERO = `0x${"00".repeat(32)}` as Hex;

type Chain = {
  usdt: bigint;
  allowance: bigint;
  wrapped: bigint;
  handle: Hex;
  wei: bigint;
  /** Which kind of transaction the chain reverts, if any. */
  revert: "mint" | "approve" | "wrap" | null;
  /** The receipt never comes. */
  stuck: boolean;
  /** A node a block behind: the new handle never shows. */
  stale: boolean;
  /** The node turns the signed transaction away, as it does when the gas can't be paid. */
  broke: boolean;
  handleReads: number;
  /** A node a block behind on the ETH: the first this-many balance reads still say 0. */
  lagReads: number;
  balanceReads: number;
  /** The chain's height: each receipt is a new block. */
  head: bigint;
  /** A load-balanced node a block behind: reads at "latest" come from the block before the head. */
  lagging: boolean;
  /** How many tries at reading at a given block fail first, as on a node that hasn't reached it. */
  missing: number;
  /** The blocks the USDT balance was read at (undefined: latest). */
  pinned: (bigint | undefined)[];
};
type Sent = { raw: Hex; to: Address; nonce: number; gas: bigint; chainId: number; fn: string; args: readonly unknown[]; from: Address };

function world(start: Partial<Chain> = {}) {
  const chain: Chain = { usdt: 0n, allowance: 0n, wrapped: 0n, handle: ZERO, wei: 10n ** 16n, revert: null, stuck: false, stale: false, broke: false, handleReads: 0, lagReads: 0, balanceReads: 0, head: 100n, lagging: false, missing: 0, pinned: [], ...start };
  const sent: Sent[] = [];
  const pending = new Map<Hex, Sent>();
  const requests: { method: string; params?: unknown }[] = [];
  let nonce = 5; // What the node says the next nonce is. A lagging node keeps saying it.
  // The USDT side of the wallet after each block, for a lagging node to answer from.
  const history = new Map<bigint, { usdt: bigint; allowance: bigint }>([[chain.head - 1n, { usdt: chain.usdt, allowance: chain.allowance }]]);
  /** `tick`: this read counts as one try (the balance read; the allowance read beside it doesn't). */
  const usdtSide = (blockNumber: bigint | undefined, tick = false) => {
    if (!chain.lagging) return chain;
    const b = blockNumber ?? chain.head - 1n;
    if (blockNumber !== undefined && (blockNumber > chain.head || chain.missing > 0)) {
      if (tick && chain.missing > 0) chain.missing--;
      throw Object.assign(new Error("header not found"), { code: -32000 });
    }
    for (let at = b; at >= 0n; at--) {
      const seen = history.get(at);
      if (seen) return seen;
    }
    throw new Error("no history");
  };

  const node = custom({
    async request({ method, params }: { method: string; params?: unknown[] }) {
      requests.push({ method, params });
      switch (method) {
        case "eth_chainId":
          return "0xaa36a7";
        case "eth_getTransactionCount":
          return `0x${nonce.toString(16)}`;
        case "eth_maxPriorityFeePerGas":
          return "0x1";
        case "eth_gasPrice":
          return "0x15";
        case "eth_getBlockByNumber":
          return { number: "0x10", hash: `0x${"11".repeat(32)}`, timestamp: "0x6650f000", baseFeePerGas: "0x10", gasLimit: "0x1c9c380", gasUsed: "0x0", transactions: [] };
        case "eth_estimateGas":
          throw new Error("a fixed gas limit was expected, not an estimate");
        case "eth_sendRawTransaction": {
          if (chain.broke) throw Object.assign(new Error("insufficient funds for gas * price + value: balance 0, tx cost 4200000, overshot 4200000"), { code: -32000 });
          const raw = (params?.[0] ?? "0x") as Hex;
          const tx = parseTransaction(raw);
          const from = await recoverTransactionAddress({ serializedTransaction: raw as never });
          const abi = tx.to?.toLowerCase() === CUSDT.toLowerCase() ? cusdtAbi : usdtAbi;
          const call = decodeFunctionData({ abi, data: tx.data ?? "0x" });
          const s: Sent = { raw, to: tx.to!, nonce: tx.nonce!, gas: tx.gas!, chainId: tx.chainId!, fn: call.functionName, args: call.args ?? [], from };
          sent.push(s);
          const hash = keccak256(raw);
          pending.set(hash, s);
          return hash;
        }
      }
      throw Object.assign(new Error(`stand-in Sepolia has no ${method}`), { code: -32601 });
    },
  });

  const reader = {
    async readContract({ functionName, blockNumber }: { functionName: string; blockNumber?: bigint }) {
      if (functionName === "balanceOf") {
        chain.pinned.push(blockNumber);
        return usdtSide(blockNumber, true).usdt;
      }
      if (functionName === "allowance") return usdtSide(blockNumber).allowance;
      if (functionName === "confidentialBalanceOf") {
        chain.handleReads++;
        return chain.handle;
      }
      throw new Error(`no ${functionName}`);
    },
    async getBalance() {
      return chain.balanceReads++ < chain.lagReads ? 0n : chain.wei;
    },
    async getBlockNumber() {
      return chain.lagging ? chain.head - 1n : chain.head;
    },
    async estimateFeesPerGas() {
      return { maxFeePerGas: 21n, maxPriorityFeePerGas: 1n };
    },
    async waitForTransactionReceipt({ hash }: { hash: Hex }) {
      if (chain.stuck) throw new Error("timed out");
      const s = pending.get(hash);
      if (!s) throw new Error("unknown transaction");
      nonce = Math.max(nonce, s.nonce + 1);
      const blockNumber = ++chain.head;
      const status = act(s);
      history.set(blockNumber, { usdt: chain.usdt, allowance: chain.allowance });
      return { status, blockNumber };
    },
  } as unknown as CoinReader;

  function act(s: Sent): "success" | "reverted" {
      if (chain.revert === s.fn) return "reverted";
      // What the transaction does to the wallet.
      if (s.fn === "mint") chain.usdt += s.args[1] as bigint;
      if (s.fn === "approve") chain.allowance = s.args[1] as bigint;
      if (s.fn === "wrap") {
        const amt = s.args[1] as bigint;
        if (chain.allowance < amt || chain.usdt < amt) return "reverted";
        chain.allowance -= amt;
        chain.usdt -= amt;
        chain.wrapped += amt;
        if (!chain.stale) chain.handle = keccak256(`0x${chain.wrapped.toString(16).padStart(64, "0")}`);
      }
      return "success";
  }

  return { chain, sent, node, reader, requests };
}

const fast = { settleEveryMs: 5, settleForMs: 200, lookMs: 5 };

/* --- a whole run from the Howl wallet ------------------------------------------------------- */

const key = generatePrivateKey();
const me = addressOfKey(key);

{
  const w = world();
  const steps: CoinStep[] = [];
  const out = await getTestCusdt({ provider: burnerProvider(key, w.node), address: me, reader: w.reader, onStep: (s) => steps.push(s), ...fast });
  const [m, a, x] = w.sent;
  check("a new wallet sends three transactions", w.sent.length === 3, `${w.sent.length}`);
  check("1: mint 100 test USDT to me", m?.fn === "mint" && m.to.toLowerCase() === TEST_USDT.toLowerCase() && same(m.args, [me, GIFT]));
  check("2: let cUSDT take exactly 100", a?.fn === "approve" && a.to.toLowerCase() === TEST_USDT.toLowerCase() && same(a.args, [CUSDT, GIFT]));
  check("3: wrap 100 to me", x?.fn === "wrap" && x.to.toLowerCase() === CUSDT.toLowerCase() && same(x.args, [me, GIFT]));
  check("each carries its own gas limit", m?.gas === GAS.mint && a?.gas === GAS.approve && x?.gas === GAS.wrap);
  check("nothing was estimated between steps", !w.requests.some((r) => r.method === "eth_estimateGas"));
  check("nonces run 5, 6, 7", same(w.sent.map((s) => s.nonce), [5, 6, 7]), w.sent.map((s) => s.nonce).join(","));
  check("all signed for Sepolia", w.sent.every((s) => s.chainId === 11155111));
  check("all signed by the wallet itself", w.sent.every((s) => s.from.toLowerCase() === me.toLowerCase()));
  check("100 cUSDT wrapped", w.chain.wrapped === GIFT && w.chain.usdt === 0n);
  check("resolves with the wrap's transaction", out.tx === keccak256(x!.raw) && out.amount === GIFT);
  check("…and the block it landed in, so the balance is read from there on", out.block === w.chain.head && out.block > 100n, `${out.block}`);
  check(
    "steps: checking, then each signed and landed, then settling",
    same(
      steps.map((s) => (s.step === "signing" || s.step === "landing" ? `${s.step}:${s.kind}:${s.n}/${s.of}` : s.step)),
      ["checking", "signing:mint:1/3", "landing:mint:1/3", "signing:approve:2/3", "landing:approve:2/3", "signing:wrap:3/3", "landing:wrap:3/3", "settling"],
    ),
  );
  const bare = key.slice(2).toLowerCase();
  check("the key never reached the node", !JSON.stringify(w.requests).toLowerCase().includes(bare));
}

/* --- picking up where a run stopped -------------------------------------------------------- */

{
  const w = world({ usdt: GIFT });
  const steps: CoinStep[] = [];
  await getTestCusdt({ provider: burnerProvider(key, w.node), address: me, reader: w.reader, onStep: (s) => steps.push(s), ...fast });
  check("USDT held: approve and wrap only", same(w.sent.map((s) => s.fn), ["approve", "wrap"]));
  check("…counted as 1 of 2, 2 of 2", steps.some((s) => s.step === "signing" && s.n === 2 && s.of === 2));
}
{
  const w = world({ usdt: GIFT, allowance: GIFT });
  await getTestCusdt({ provider: burnerProvider(key, w.node), address: me, reader: w.reader, onStep: () => undefined, ...fast });
  check("USDT held and allowed: wrap only", same(w.sent.map((s) => s.fn), ["wrap"]));
}
{
  const w = world({ usdt: 40_000_000n });
  await getTestCusdt({ provider: burnerProvider(key, w.node), address: me, reader: w.reader, onStep: () => undefined, ...fast });
  check("40 USDT held: mints only the 60 missing", w.sent[0]?.fn === "mint" && w.sent[0].args[1] === 60_000_000n && w.chain.wrapped === GIFT);
}

/* --- a node a block behind, right after a run ---------------------------------------------- */

{
  // The first run's wrap spent the USDT and the allowance; a node a block behind still shows both.
  const k = generatePrivateKey();
  const a = addressOfKey(k);
  const w = world({ lagging: true });
  await getTestCusdt({ provider: burnerProvider(k, w.node), address: a, reader: w.reader, onStep: () => undefined, ...fast });
  const first = w.sent.length;
  const wrapBlock = w.chain.head;
  const shown = await w.reader.readContract({ functionName: "balanceOf" } as never);
  check("(the lagging node still shows the 100 USDT the wrap spent)", shown === GIFT && w.chain.usdt === 0n, String(shown));
  const e = await rejects(getTestCusdt({ provider: burnerProvider(k, w.node), address: a, reader: w.reader, onStep: () => undefined, ...fast }));
  check(
    "a run right after another plans from the chain, not the lagging node: mint, approve, wrap",
    !e && same(w.sent.slice(first).map((s) => s.fn), ["mint", "approve", "wrap"]) && w.chain.wrapped === 2n * GIFT,
    `${w.sent.slice(first).map((s) => s.fn).join(",")}${e ? ` / ${coinsMessage(e)}` : ""}`,
  );
  check("…its reads were made at the first run's wrap block", w.chain.pinned.at(-1) === wrapBlock, String(w.chain.pinned.at(-1)));
  check("…while a wallet's first run reads at latest", w.chain.pinned[0] === undefined);
}
{
  // The next run's pinned reads reach a node that hasn't got the block yet, twice.
  const k = generatePrivateKey();
  const a = addressOfKey(k);
  const w = world({ lagging: true });
  await getTestCusdt({ provider: burnerProvider(k, w.node), address: a, reader: w.reader, onStep: () => undefined, ...fast });
  w.chain.missing = 2;
  await getTestCusdt({ provider: burnerProvider(k, w.node), address: a, reader: w.reader, onStep: () => undefined, ...fast });
  check("a node without the block yet is asked again until one has it", w.chain.missing === 0 && w.sent.length === 6 && w.chain.wrapped === 2n * GIFT, `${w.sent.length} sent`);
}
{
  const k = generatePrivateKey();
  const a = addressOfKey(k);
  const w = world({ lagging: true });
  await getTestCusdt({ provider: burnerProvider(k, w.node), address: a, reader: w.reader, onStep: () => undefined, ...fast });
  w.chain.missing = 99;
  const e = await rejects(getTestCusdt({ provider: burnerProvider(k, w.node), address: a, reader: w.reader, onStep: () => undefined, ...fast }));
  check("nodes that never catch up: says so, with nothing sent", e instanceof CoinError && /a little behind/.test(coinsMessage(e)) && w.sent.length === 3 && w.chain.missing === 94, `${coinsMessage(e)} / ${w.chain.missing}`);
}

/* --- what can go wrong ---------------------------------------------------------------------- */

{
  const w = world({ wei: 0n });
  const steps: CoinStep[] = [];
  const e = await rejects(getTestCusdt({ provider: burnerProvider(key, w.node), address: me, reader: w.reader, onStep: (s) => steps.push(s), ...fast }));
  check("no gas: refused before anything is signed", e instanceof CoinError && w.sent.length === 0 && !steps.some((s) => s.step === "signing"));
  check("…and points to step 2's free gas", coinsMessage(e).includes("Step 2"), coinsMessage(e));
  check("…after looking again four times", w.chain.balanceReads === 5, `${w.chain.balanceReads} reads`);
}
{
  // Gas from the faucet landed a moment ago; the node read first is a block behind.
  const w = world({ lagReads: 3 });
  await getTestCusdt({ provider: burnerProvider(key, w.node), address: me, reader: w.reader, onStep: () => undefined, ...fast });
  check("gas that only just arrived is found on a later look", w.sent.length === 3 && w.chain.balanceReads === 4, `${w.chain.balanceReads} reads, ${w.sent.length} sent`);
}
{
  const w = world();
  await getTestCusdt({ provider: burnerProvider(key, w.node), address: me, reader: w.reader, onStep: () => undefined, ...fast });
  check("enough gas at once: the balance is read once", w.chain.balanceReads === 1, `${w.chain.balanceReads} reads`);
}
{
  // Exactly enough for the three limits at the quoted fee passes; one wei less doesn't.
  const need = (GAS.mint + GAS.approve + GAS.wrap) * 21n;
  const ok = world({ wei: need });
  await getTestCusdt({ provider: burnerProvider(key, ok.node), address: me, reader: ok.reader, onStep: () => undefined, ...fast });
  const short = world({ wei: need - 1n });
  const e = await rejects(getTestCusdt({ provider: burnerProvider(key, short.node), address: me, reader: short.reader, onStep: () => undefined, ...fast }));
  check("the gas check covers every limit, to the wei", ok.sent.length === 3 && e instanceof CoinError && short.sent.length === 0);
}
{
  // The reads said there was gas, but by the time it was sent there wasn't (spent elsewhere).
  const w = world({ broke: true });
  const e = await rejects(getTestCusdt({ provider: burnerProvider(key, w.node), address: me, reader: w.reader, onStep: () => undefined, ...fast }));
  check("the node refusing for want of gas points to step 2", coinsMessage(e) === "Not enough Sepolia ETH for gas. Step 2 has free gas.", coinsMessage(e));
}
{
  const w = world({ revert: "approve" });
  const e = await rejects(getTestCusdt({ provider: burnerProvider(key, w.node), address: me, reader: w.reader, onStep: () => undefined, ...fast }));
  check("a reverted approval stops the run before the wrap", e instanceof CoinError && same(w.sent.map((s) => s.fn), ["mint", "approve"]));
  check("…says which step, and links it", coinsMessage(e) === "The approval didn't go through on Sepolia." && (e as CoinError).tx === keccak256(w.sent[1]!.raw));
}
{
  const w = world({ stuck: true });
  const e = await rejects(getTestCusdt({ provider: burnerProvider(key, w.node), address: me, reader: w.reader, onStep: () => undefined, ...fast }));
  check("no receipt: says it may still land, with the transaction", e instanceof CoinError && /may still land/.test(coinsMessage(e)) && (e as CoinError).tx !== null && w.sent.length === 1);
}
{
  const w = world({ stale: true });
  const t0 = Date.now();
  const out = await getTestCusdt({ provider: burnerProvider(key, w.node), address: me, reader: w.reader, onStep: () => undefined, ...fast });
  check("a node that never shows the new balance still ends the run", out.tx === keccak256(w.sent[2]!.raw) && Date.now() - t0 >= 150 && w.chain.handleReads > 3);
}
{
  const w = world();
  await getTestCusdt({ provider: burnerProvider(key, w.node), address: me, reader: w.reader, onStep: () => undefined, settleEveryMs: 1000, settleForMs: 30_000 });
  check("a node that shows it at once ends the wait at once", w.chain.handleReads === 2, `${w.chain.handleReads} reads`);
}

/* --- an extension wallet: what it's asked, and its errors in words ------------------------- */

function extension(answer: (method: string, params: unknown[]) => unknown) {
  const asked: { method: string; params: unknown[] }[] = [];
  return {
    asked,
    provider: {
      async request({ method, params }: { method: string; params?: unknown }) {
        const p = Array.isArray(params) ? params : [];
        asked.push({ method, params: p });
        if (method === "eth_chainId") return "0xaa36a7";
        // Like MetaMask: a method it doesn't know (viem tries wallet_sendTransaction after some
        // failures) is "not found", so viem goes back to the first error.
        if (method.startsWith("wallet_")) throw Object.assign(new Error(`The method "${method}" does not exist`), { code: -32601 });
        return answer(method, p);
      },
      on() {},
      removeListener() {},
    },
  };
}
const ext = (provider: ReturnType<typeof extension>["provider"], w: ReturnType<typeof world>) =>
  getTestCusdt({ provider, address: me, reader: w.reader, onStep: () => undefined, ...fast });

{
  const w = world({ usdt: GIFT, allowance: GIFT });
  const x = extension((m) => (m === "eth_sendTransaction" ? `0x${"ab".repeat(32)}` : null));
  await rejects(ext(x.provider, w)); // Its hash is unknown to the stand-in chain; only the request matters here.
  const send = x.asked.find((a) => a.method === "eth_sendTransaction")?.params[0] as Record<string, string> | undefined;
  check("an extension is asked once per step, with the gas limit set", send?.gas === `0x${GAS.wrap.toString(16)}` && send.to?.toLowerCase() === CUSDT.toLowerCase());
  const chainAsked = x.asked.findIndex((a) => a.method === "eth_chainId");
  const sentAt = x.asked.findIndex((a) => a.method === "eth_sendTransaction");
  check("…from the player's address, after checking it's on Sepolia", send?.from?.toLowerCase() === me.toLowerCase() && chainAsked >= 0 && chainAsked < sentAt);
  check("…and never asked to estimate", !x.asked.some((a) => a.method === "eth_estimateGas"));
}
{
  const w = world();
  const x = extension((m) => {
    if (m === "eth_sendTransaction") throw Object.assign(new Error("User rejected the request."), { code: 4001 });
    return null;
  });
  const e = await rejects(ext(x.provider, w));
  check("a cancelled pop-up, wrapped by viem, reads as a cancel", coinsMessage(e) === "You cancelled that in your wallet.", coinsMessage(e));
}
{
  const w = world();
  const x = extension((m) => {
    if (m === "eth_sendTransaction") throw Object.assign(new Error("insufficient funds for gas * price + value"), { code: -32000 });
    return null;
  });
  const e = await rejects(ext(x.provider, w));
  check("insufficient funds points to step 2", coinsMessage(e) === "Not enough Sepolia ETH for gas. Step 2 has free gas.", coinsMessage(e));
}
{
  const w = world();
  const x = extension(() => null);
  const onMainnet = { ...x.provider, async request(a: { method: string; params?: unknown }) { return a.method === "eth_chainId" ? "0x1" : x.provider.request(a); } };
  const e = await rejects(ext(onMainnet, w));
  check("a wallet on another network is told to switch", /Switch it to Sepolia/.test(coinsMessage(e)), coinsMessage(e));
  check("…before anything is sent", !x.asked.some((a) => a.method === "eth_sendTransaction"));
}
{
  const viemish = Object.assign(new Error("A long message.\n\nRequest Arguments:\n  from: 0x…\n\nVersion: viem@2"), { shortMessage: "Short and plain." });
  check("walletMessage prefers viem's short message", walletMessage(viemish) === "Short and plain.");
  const deep = { message: "outer", cause: { message: "middle", cause: { code: 4001, message: "rejected" } } };
  check("walletMessage finds a code a few causes down", walletMessage(deep) === "You cancelled that in your wallet.");
}


/* --- Reveal right after a wrap ---------------------------------------------------------------- */

{
  // What the Zama SDK throws when a node a block behind still says the new handle isn't ours.
  const stale = () =>
    Object.assign(new Error("Failed to decrypt encrypted values"), {
      code: "DECRYPTION_FAILED",
      cause: new Error(`User address ${me} is not authorized to user decrypt handle 0x${"ab".repeat(32)}!`),
    });
  const coded = (code: string) => Object.assign(new Error(code), { code });

  let n = 0;
  const v = await retryTransient(async () => (++n < 3 ? Promise.reject(stale()) : 7n), { gapMs: 1 });
  check("a decrypt refused by a lagging node is tried again until it works", v === 7n && n === 3, `${n} tries`);

  n = 0;
  let e = await rejects(retryTransient(async () => { n++; throw coded("SIGNING_REJECTED"); }, { gapMs: 1 }));
  check("a cancelled signature is never retried", n === 1 && zamaMessage(e) === "You cancelled the signature, so nothing was revealed.");

  n = 0;
  e = await rejects(retryTransient(async () => { n++; throw coded("KEYPAIR_EXPIRED"); }, { gapMs: 1 }));
  check("nor an expired permit", n === 1);

  n = 0;
  e = await rejects(retryTransient(async () => { n++; throw stale(); }, { gapMs: 1 }));
  check("a node that stays behind: five tries, then it says so in words", n === 5 && zamaMessage(e) === "Sepolia hasn't caught up with your new balance yet. Reveal again in a few seconds.", `${n} / ${zamaMessage(e)}`);

  n = 0;
  await rejects(retryTransient(async () => { n++; throw stale(); }, { gapMs: 1, keepGoing: () => false }));
  check("no more tries once the player has moved on (another account)", n === 1);

  const plain = Object.assign(new Error("Failed to decrypt encrypted values"), { code: "DECRYPTION_FAILED", cause: new Error("wasm trap") });
  check("other decrypt failures read as a try-again, never the SDK's raw words", zamaMessage(plain) === "The balance couldn't be decrypted just now. Try again in a moment.");
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);

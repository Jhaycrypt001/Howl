// Stage 6 gate: one real game on Sepolia with bots, the way a lone tester meets it.
//
//   npm run bots:e2e -w server                 open a Quick table, sit one player, let the bots come
//   npm run bots:e2e -w server -- --watch 42   just watch table 42 to the end (after a crash)
//   npm run bots:e2e -w server -- --ask        call the bots at once instead of waiting for auto-fill
//
// Needs the Howl server running on this machine (it is what runs the bots and the keeper) and, in
// .env, KEEPER_PRIVATE_KEY (opens the table), PASS_SIGNER_PRIVATE_KEY (the player's seat pass),
// DEPLOYER_PRIVATE_KEY (gas for the player if short) and PLAYERS_MNEMONIC (account 1 is the player).
//
// The player is a test wallet that sits, stakes 10 cUSDT and talks twice in the night; it never
// seals, so its card scores as a silent villager or wolf. Everything else is the live server: the
// auto-fill, 14 bots staking and confirming from their own wallets, Gemini (or the fallback) talking,
// bots sealing every moon, then the keeper's reveal, settle and pay. Prints addresses and hashes,
// never keys.
import { encodeFunctionData, formatEther, parseEther, type Hex } from "viem";
import { mnemonicToAccount } from "viem/accounts";
import { CHAT_TYPES, chatDomain, normalizeBody } from "@howl/shared/chat.ts";
import { moonAt } from "@howl/shared/clock.ts";
import type { TableDetail } from "@howl/shared/lobby.ts";
import { MOON_SECS, SEATS, STAKE, formatCusdt } from "@howl/shared/rules.ts";
import { CUSDT, TEST_USDT } from "@howl/shared/sepolia.ts";
import { config, secret } from "../config.ts";
import { all, now, one, run } from "../db.ts";
import { msgOf, pub, readHowl, sendRaw } from "../chain.ts";
import { privateKeyToAccount } from "viem/accounts";
import { xIdHash } from "../auth/x.ts";
import type { Session } from "../auth/x.ts";
import { issue } from "../seats/pass.ts";
import { accept } from "../relay/chat.ts";
import { createTable } from "../keeper/tables.ts";
import { cusdtAbi, cusdtOf, usdtAbi } from "./cusdt.ts";
import { pool } from "./sheets.ts";

const args = process.argv.slice(2);
const flag = (f: string): boolean => args.includes(f);
const opt = (f: string): string | undefined => {
  const i = args.indexOf(f);
  return i >= 0 ? args[i + 1] : undefined;
};
const API = `http://127.0.0.1:${config.port}`;
const t0 = Date.now();
const stamp = (): string => `+${String(Math.round((Date.now() - t0) / 1000)).padStart(4, " ")}s`;
const say = (s: string): void => console.log(`${stamp()}  ${s}`);
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function detail(id: number): Promise<TableDetail> {
  const r = await fetch(`${API}/tables/${id}`);
  if (!r.ok) throw new Error(`GET /tables/${id} answered ${r.status}`);
  return (await r.json()) as TableDetail;
}

const mnemonic = process.env.PLAYERS_MNEMONIC?.trim();
if (!mnemonic) throw new Error("PLAYERS_MNEMONIC isn't set in .env: the test player is account 1 of it.");
const human = mnemonicToAccount(mnemonic, { addressIndex: 1 });
const HUMAN_X = "e2e:bots-1";
const session: Session = { id: "e2e-bots", xId: HUMAN_X, handle: "e2e_tester", name: "E2E tester", avatarUrl: null, xIdHash: xIdHash(HUMAN_X) };

// ── 0. The server must be up: it runs the bots and the keeper. ─────────────────────────────────
const st = await fetch(`${API}/bots/status`).then((r) => r.json() as Promise<{ enabled: boolean; why: string | null }>).catch(() => null);
if (!st) throw new Error(`Howl's server isn't answering on ${API}. Start it first (npm run server).`);
if (!st.enabled) throw new Error(`The server's bots are off: ${st.why}`);

let id = Number(opt("--watch") ?? 0);
let humanSeat: number | null = null;

if (!id) {
  // ── 1. The player has gas and a stake. ─────────────────────────────────────────────────────────
  say(`player ${human.address}`);
  const eth = await pub().getBalance({ address: human.address });
  if (eth < parseEther("0.004")) {
    const d = privateKeyToAccount(secret.deployerKey());
    const sent = await sendRaw(d, human.address, undefined, "gas for the e2e player", { value: parseEther("0.01") - eth });
    say(`topped the player up with ${formatEther(parseEther("0.01") - eth)} ETH  ${sent.hash}`);
  }
  let have = await cusdtOf(human);
  say(`player holds ${formatCusdt(have)} cUSDT`);
  if (have < STAKE) {
    // The same three steps as the game's own "Get test cUSDT": mint test USDT, approve, wrap.
    const amount = 2n * STAKE;
    await sendRaw(human, TEST_USDT, encodeFunctionData({ abi: usdtAbi, functionName: "mint", args: [human.address, amount] }), "e2e player mints test USDT");
    await sendRaw(human, TEST_USDT, encodeFunctionData({ abi: usdtAbi, functionName: "approve", args: [CUSDT, amount] }), "e2e player approves the wrap");
    const w = await sendRaw(human, CUSDT, encodeFunctionData({ abi: cusdtAbi, functionName: "wrap", args: [human.address, amount] }), "e2e player wraps cUSDT");
    have = await cusdtOf(human, w.receipt?.blockNumber);
    say(`player made ${formatCusdt(amount)} test cUSDT and now holds ${formatCusdt(have)}  ${w.hash}`);
    if (have < STAKE) throw new Error("The e2e player wrapped test cUSDT but still reads less than a stake.");
  }

  // ── 2. A Quick table that welcomes bots. ───────────────────────────────────────────────────────
  const made = await createTable({ name: `Bots gate ${new Date().toISOString().slice(5, 16).replace("T", " ")}`, moonSecs: MOON_SECS.demo, verified: true, botsFill: true });
  id = made.id;
  say(`opened table ${id} (Quick, bots fill)  ${made.txHash}`);

  // ── 3. The player sits, as the browser does: a seat pass, then one stake transaction. ─────────
  const pass = await issue(session, { tableId: id, player: human.address });
  say("seat pass issued; encrypting the stake (a worker warms up the first time, about 20 s)");
  const enc = await pool.encrypt([{ value: STAKE.toString(), type: "euint64" }], CUSDT, human.address, 0);
  const handle = enc.handles[0]!;
  const data = encodeFunctionData({ abi: cusdtAbi, functionName: "confidentialTransferAndCall", args: [config.howl, handle, enc.inputProof, pass.stakeData] });
  const sent = await sendRaw(human, CUSDT, data, `e2e player stakes at table ${id}`, { minGas: 3_300_000n, estimateTries: 2 });
  pool.stop();
  const [seated, seat] = await readHowl<[boolean, number]>("seatOf", [BigInt(id), human.address], sent.receipt?.blockNumber);
  if (!seated) throw new Error(`the stake landed (${sent.hash}) but the player holds no seat`);
  humanSeat = seat;
  run("UPDATE seat_passes SET seat = ? WHERE table_id = ? AND x_id = ? AND revoked = 0", seat, id, HUMAN_X);
  say(`player took seat ${seat + 1}  ${sent.hash}`);

  if (flag("--ask")) {
    // What POST /tables/:id/bots writes. (That route needs a real X login, which a script hasn't.)
    run(
      `INSERT INTO bot_requests (table_id, x_id, auto, status, note, created_at, updated_at) VALUES (?,?,0,'queued',NULL,?,?)
       ON CONFLICT(table_id) DO NOTHING`,
      id,
      HUMAN_X,
      now(),
      now(),
    );
    say("asked for bots now");
  } else {
    say("waiting for the auto-fill: a bots-welcome table that sits still for its window gets bots on its own");
  }
} else {
  const p = one<{ seat: number | null }>("SELECT seat FROM seat_passes WHERE table_id = ? AND x_id = ? AND revoked = 0", id, HUMAN_X);
  humanSeat = p?.seat ?? null;
  say(`watching table ${id}`);
}

// ── 4. Watch it to the end, talking twice in the night. ──────────────────────────────────────────
const HUMAN_LINES = [
  "evening all. two wolves here and i'm not one. who wants to say something first?",
  "whoever sealed first this moon, why so fast? that feels rehearsed",
];
let said = 0;
let lastMsg = Number(one<{ m: number | null }>("SELECT MAX(id) AS m FROM messages WHERE table_id = ?", id)?.m ?? 0);
let lastLine = "";
let sealsSeen = 0;
const deadline = Date.now() + 45 * 60_000;

async function humanSays(text: string): Promise<void> {
  if (humanSeat === null) return;
  const body = normalizeBody(text);
  const sentAt = now();
  const nonce = Date.now() * 100 + said;
  const signature = await human.signTypedData({
    domain: chatDomain(config.chainId, config.howl),
    types: CHAT_TYPES,
    primaryType: "Chat",
    message: { table: BigInt(id), seat: humanSeat, sentAt: BigInt(sentAt), nonce: BigInt(nonce), body },
  });
  try {
    await accept(session, { tableId: id, seat: humanSeat, sentAt, nonce, body, signature });
    said++;
  } catch (e) {
    say(`the player's line was refused: ${msgOf(e)}`);
    said++;
  }
}

for (;;) {
  if (Date.now() > deadline) throw new Error(`table ${id} didn't finish within 45 minutes`);
  let d: TableDetail;
  try {
    d = await detail(id);
  } catch (e) {
    say(`read failed: ${msgOf(e)}`);
    await pause(8_000);
    continue;
  }
  const t = d.table;
  const r = d.bots.request;
  const bots = d.seats.filter((s) => s.bot && s.state !== "Empty").length;
  const sealed = d.seats.reduce((n, s) => n + popcount(s.sealed), 0);
  let line = `${t.phase} · ${t.taken}/${SEATS} taken, ${t.confirmed} confirmed, ${bots} bots`;
  if (r) line += ` · request ${r.status}${r.position ? ` #${r.position}` : ""}${r.note ? ` (${r.note})` : ""}`;
  if (t.phase === "Night") {
    const c = moonAt(t.dealtAt, t.moonSecs, d.at);
    line += ` · moon ${c.moon}, ${c.secsLeft}s left · ${sealed} seals`;
    if (humanSeat !== null && said < HUMAN_LINES.length && c.moon === said + 1 && c.secsLeft < t.moonSecs - 15) await humanSays(HUMAN_LINES[said]!);
  }
  if (t.phase === "Settled") {
    const owed = d.seats.filter((s) => s.owed !== "0");
    line += ` · paid ${owed.filter((s) => s.paid).length}/${owed.length}`;
  }
  if (line !== lastLine) say(line);
  lastLine = line;
  if (sealed > sealsSeen) sealsSeen = sealed;

  for (const m of all<{ id: number; seat: number; x_id: string | null; body: string }>(
    "SELECT id, seat, x_id, body FROM messages WHERE table_id = ? AND id > ? ORDER BY id",
    id,
    lastMsg,
  )) {
    lastMsg = m.id;
    const who = m.x_id?.startsWith("bot:") ? `bot ${m.x_id.slice(4)}` : "player";
    say(`  chat  seat ${String(m.seat + 1).padStart(2)} (${who}): ${m.body}`);
  }

  if (t.phase === "Settled" && d.seats.every((s) => s.owed === "0" || s.paid)) break;
  if (t.phase === "Cancelled" || t.phase === "Aborted") throw new Error(`table ${id} ended ${t.phase}`);
  await pause(t.phase === "Night" ? 5_000 : 8_000);
}

// ── 5. What it cost and what happened. ──────────────────────────────────────────────────────────
const botTx = all<{ kind: string; n: number; gas: number; fee: string }>(
  "SELECT kind, COUNT(*) AS n, SUM(gas_used) AS gas, CAST(SUM(CAST(fee_wei AS REAL)) AS TEXT) AS fee FROM bot_txs WHERE table_id = ? GROUP BY kind",
  id,
);
const keeperJobs = all<{ kind: string; tx_hash: string | null }>("SELECT kind, tx_hash FROM keeper_jobs WHERE table_id = ? AND status = 'done' AND tx_hash IS NOT NULL", id);
let keeperFee = 0n;
for (const j of keeperJobs) {
  const rc = await pub().getTransactionReceipt({ hash: j.tx_hash as Hex }).catch(() => null);
  if (rc) keeperFee += rc.gasUsed * rc.effectiveGasPrice;
}
const seals = all<{ status: string; n: number }>("SELECT status, COUNT(*) AS n FROM bot_seals WHERE table_id = ? GROUP BY status", id);
const lines = all<{ bot: number; n: number }>("SELECT x_id LIKE 'bot:%' AS bot, COUNT(*) AS n FROM messages WHERE table_id = ? GROUP BY bot", id);
const st2 = (await fetch(`${API}/bots/status`).then((r) => r.json())) as { gemini: { callsToday: number; failsToday: number; model: string | null } };
const botFee = botTx.reduce((n, r) => n + Number(r.fee ?? 0), 0);

console.log("\n── table", id, "finished ──");
console.log("bot transactions:", botTx.map((r) => `${r.kind} ×${r.n}`).join(", "));
console.log(`bot gas: ${formatEther(BigInt(Math.round(botFee)))} ETH · keeper gas: ${formatEther(keeperFee)} ETH (${keeperJobs.length} jobs)`);
console.log("bot seals:", seals.map((s) => `${s.status} ×${s.n}`).join(", "));
console.log("chat lines:", lines.map((l) => `${l.bot ? "bots" : "player"} ${l.n}`).join(", "));
console.log(`gemini today: ${st2.gemini.callsToday} calls, ${st2.gemini.failsToday} failed, model ${st2.gemini.model ?? "none yet"}`);
process.exit(0);

function popcount(n: number): number {
  let c = 0;
  for (let x = n; x; x &= x - 1) c++;
  return c;
}

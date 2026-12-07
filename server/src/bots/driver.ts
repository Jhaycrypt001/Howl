// The bots at work: they take seats, confirm them, and seal an accusation every moon.
//
// One loop, every few seconds:
//   1. Tables whose creator welcomed bots, that have a player and have gained nobody for a while,
//      get a request of their own, so a lone player is never left waiting on strangers.
//   2. Requests are admitted in order while the server has room (BOT_LIMITS): the rest wait in a
//      queue, and the page shows their place.
//   3. Each admitted table gets one pass: seat bots into its empty seats, confirm their stakes, and
//      once the night is dealt, seal each bot's pick when its moment in the moon comes.
//   4. In quiet moments, encrypt stakes and picks ahead of time, so a game never waits on a proof.
//
// A bot's actions are the same calls a person's browser makes, sent from the bot's own wallet. The
// server holds the bots' keys and nobody else's: a bug here can waste the bots' gas, but it can't
// touch a player's seat or coins.
//
// Every claim to act is written down before acting (bot_seats, bot_seals, keeper_jobs), so a
// restart in the middle of a game picks up where it left off and never stakes or seals twice.
import { encodeFunctionData, type Hex } from "viem";
import type { HDAccount } from "viem/accounts";
import { CUSDT } from "@howl/shared/sepolia.ts";
import { MOONS, SEATS, SEAT_STATES } from "@howl/shared/rules.ts";
import { moonAt, moonStart } from "@howl/shared/clock.ts";
import { botFace } from "@howl/shared/bots.ts";
import { config } from "../config.ts";
import { all, now, one, run, tx, utcDay } from "../db.ts";
import { msgOf, pub, readHowl, sendHowl } from "../chain.ts";
import { HttpError } from "../http.ts";
import { log } from "../log.ts";
import type { Session } from "../auth/x.ts";
import { claimJob, confirmJobArg, decodeName, finishJob, phaseName, syncTable, type TableInfo } from "../keeper/index.ts";
import { publicDecrypt } from "../keeper/decrypt.ts";
import { issue } from "../seats/pass.ts";
import { forgetSeat } from "../relay/chat.ts";
import { BOT_COUNT, botAccounts } from "./wallets.ts";
import { BotMoneyError, botSend, cusdtAbi, ensureCusdt, ensureEth, forgetCusdt, recordTx, spendSummary, spentStake } from "./cusdt.ts";
import { pickFor, pool, slotsLeft, stakeFor, stockSummary, stockUp, sweepSheets } from "./sheets.ts";
import { silence, stopDirector, suspectOf, voice, voicedTables } from "./director.ts";
import { geminiStatus } from "./gemini.ts";
import { BOT_LIMITS, openRequests, requestOf, setBotsOff, tableBots, type RequestRow } from "./requests.ts";
import { walkBots } from "../night/index.ts";
import { FULL_MOON } from "../keeper/schedule.ts";

const logb = log.child("bots");

const TICK_MS = 4_000;
/** Measured 2.76-2.80M on Sepolia; the estimate can't see the stake check's FHE work. */
const STAKE_GAS = 3_300_000n;
/** An ordinary confirm is ~480k; the 15th deals the cards in the same call (7.5M measured). */
const CONFIRM_GAS = 9_000_000n;
/** Measured 1.72M. */
const SEAL_GAS = 2_300_000n;
/** A seal sent with less than this left in the moon could land in the next one. The contract dates a
 *  seal by its block, and on Dec 3 Sepolia went 36 s between two blocks (missed slots): two bots
 *  that sealed with 34 s left had their Moon 1 picks counted for Moon 2. */
const SEAL_MARGIN_SECS = 30;

type SeatRow = { player: Hex; state: number; blind: boolean; paid: boolean; sealedMask: number; owed: bigint };
type Handles = readonly [Hex, Hex, Hex, readonly Hex[]];

const isZero = (h: string): boolean => /^0x0*$/.test(h);
const EMPTY = SEAT_STATES.indexOf("Empty");
const PENDING = SEAT_STATES.indexOf("Pending");

let accounts: HDAccount[] = [];
/** Tables whose pass is running right now. */
const busy = new Set<number>();
/** Stakes, confirms and seals in flight, by key, so a slow one is never started twice. */
const inflight = new Map<string, Promise<void>>();
/** How long each bots-welcome table has sat at its current seat count, for auto-fill. */
const stillSince = new Map<number, { taken: number; since: number }>();

function setRequest(tableId: number, status: RequestRow["status"], note: string | null): void {
  run("UPDATE bot_requests SET status = ?, note = ?, updated_at = ? WHERE table_id = ?", status, note, now(), tableId);
}

function launch(key: string, fn: () => Promise<void>): void {
  if (inflight.has(key)) return;
  const p = fn()
    .catch((e) => logb.warn(`${key} failed`, { err: msgOf(e) }))
    .finally(() => inflight.delete(key));
  inflight.set(key, p);
}

function inflightAt(tableId: number, kind: string): number {
  let n = 0;
  for (const k of inflight.keys()) if (k.startsWith(`${tableId}:${kind}:`)) n++;
  return n;
}

// ── Asking for bots ──────────────────────────────────────────────────────────────────────────────

/** A seated player asks for the empty seats to be filled with bots now. */
export async function requestBots(session: Session, tableId: number): Promise<ReturnType<typeof tableBots>> {
  const off = tableBots(tableId);
  if (!off.enabled) throw new HttpError(503, off.why ?? "Bots are off on this server.", "bots_off");

  const existing = requestOf(tableId);
  if (existing && (existing.status === "queued" || existing.status === "filling" || existing.status === "playing")) return tableBots(tableId);

  // The free database checks first, so a refused caller never costs an RPC read.
  const dayStart = Math.floor(Date.parse(`${utcDay()}T00:00:00Z`) / 1000);
  const mine = one<{ n: number }>("SELECT COUNT(*) AS n FROM bot_requests WHERE x_id = ? AND created_at >= ?", session.xId, dayStart);
  if (Number(mine?.n ?? 0) >= BOT_LIMITS.perAccountPerDay) {
    throw new HttpError(429, `You've called the bots ${BOT_LIMITS.perAccountPerDay} times today. It resets at midnight UTC.`, "bots_daily_limit");
  }
  const pass = one<{ player: Hex }>("SELECT player FROM seat_passes WHERE table_id = ? AND x_id = ? AND revoked = 0", tableId, session.xId);
  if (!pass) throw new HttpError(403, "Take your seat first, then you can call the bots in.", "not_seated");

  const info = await syncTable(tableId);
  if (phaseName(info.phase) !== "Filling") throw new HttpError(409, `Table ${tableId} isn't filling any more.`, "not_filling");
  if (!info.botsFill) throw new HttpError(409, `Table ${tableId} was opened without bots. Its seats are for people only.`, "no_bots_here");
  if (info.taken >= SEATS) throw new HttpError(409, `Table ${tableId} is already full.`, "table_full");
  const fm = one<{ created_at: number }>("SELECT created_at FROM tables WHERE id = ? AND scheduled = 1", tableId);
  if (fm && now() < fm.created_at + FULL_MOON.holdSecs) {
    const left = Math.max(1, Math.ceil((fm.created_at + FULL_MOON.holdSecs - now()) / 60));
    throw new HttpError(409, `The Full Moon's seats are held for people for ${left} more min. The bots fill what's left after that, on their own.`, "full_moon_hold");
  }

  // Only someone sitting here may call the bots in: they're the one about to play against them.
  const [seated] = await readHowl<[boolean, number]>("seatOf", [BigInt(tableId), pass.player]);
  if (!seated) throw new HttpError(403, "Take your seat first, then you can call the bots in.", "not_seated");

  const t = now();
  run(
    `INSERT INTO bot_requests (table_id, x_id, auto, status, note, created_at, updated_at) VALUES (?,?,0,'queued',NULL,?,?)
     ON CONFLICT(table_id) DO UPDATE SET x_id = excluded.x_id, auto = 0, status = 'queued', note = NULL, created_at = excluded.created_at, updated_at = excluded.updated_at`,
    tableId,
    session.xId,
    t,
    t,
  );
  logb.info(`bots requested at table ${tableId}`, { by: session.handle });
  void tick();
  return tableBots(tableId);
}

/** Bots-welcome tables with a player that have gained nobody for a while get bots on their own.
 *
 *  The Full Moon is different: its seats are held for people for FULL_MOON.holdSecs after it opens,
 *  however still it sits, because gathering people at one time is the whole point of it. Once the
 *  hold is up the bots fill it straight away, at the front of their queue, so it starts on time. */
function autoRequests(): void {
  const rows = all<{ id: number; taken: number; scheduled: number; created_at: number }>(
    "SELECT id, taken, scheduled, created_at FROM tables WHERE phase = 1 AND bots_fill = 1 AND taken > 0 AND taken < ?",
    SEATS,
  );
  const t = now();
  const live = new Set(rows.map((r) => r.id));
  for (const id of stillSince.keys()) if (!live.has(id)) stillSince.delete(id);
  for (const r of rows) {
    const fullMoon = r.scheduled === 1;
    if (fullMoon) {
      if (t < r.created_at + FULL_MOON.holdSecs) continue;
    } else {
      if (!BOT_LIMITS.autoAfterSecs) continue;
      const s = stillSince.get(r.id);
      if (!s || s.taken !== r.taken) {
        stillSince.set(r.id, { taken: r.taken, since: t });
        continue;
      }
      if (t - s.since < BOT_LIMITS.autoAfterSecs) continue;
    }
    if (requestOf(r.id)) continue;
    // A human must be sitting here: never fill a table nobody is waiting at.
    const human = one("SELECT id FROM seat_passes WHERE table_id = ? AND is_bot = 0 AND revoked = 0 LIMIT 1", r.id);
    if (!human) continue;
    // The queue runs in created_at order: the Full Moon's request dates from when it opened, ahead
    // of anything asked for since.
    const at = fullMoon ? r.created_at : t;
    run("INSERT OR IGNORE INTO bot_requests (table_id, x_id, auto, status, note, created_at, updated_at) VALUES (?,'auto',1,'queued',NULL,?,?)", r.id, at, t);
    logb.info(fullMoon ? `the Full Moon (table ${r.id}) is past its hold with ${r.taken} seated; calling the bots` : `table ${r.id} sat still with ${r.taken} seated; calling the bots`);
  }
}

// ── The loop ─────────────────────────────────────────────────────────────────────────────────────

let ticking = false;
let ticks = 0;
let lastError: string | null = null;

export async function tick(): Promise<void> {
  if (ticking) return;
  ticking = true;
  try {
    ticks++;
    autoRequests();
    const open = openRequests();
    let active = open.filter((r) => r.status !== "queued").length;
    let filling = open.filter((r) => r.status === "filling").length;
    for (const r of open) {
      if (r.status !== "queued") continue;
      if (active >= BOT_LIMITS.tablesMax || filling >= BOT_LIMITS.fillingMax) break;
      setRequest(r.table_id, "filling", "The bots are taking their seats.");
      r.status = "filling";
      active++;
      filling++;
    }
    for (const r of open) {
      if (r.status === "queued" || busy.has(r.table_id)) continue;
      busy.add(r.table_id);
      void pass(r)
        .catch((e) => {
          // Served by /bots/status, so no URLs: an RPC error names its endpoint, key and all.
          lastError = msgOf(e).replace(/https?:\/\/\S+/g, "<url>").slice(0, 300);
          logb.warn(`bots at table ${r.table_id}`, { err: lastError });
        })
        .finally(() => busy.delete(r.table_id));
    }
    // Background work only when nothing is waiting on it.
    stockUp(stockOrder());
    if (ticks % 900 === 0) sweepSheets();
  } finally {
    ticking = false;
  }
}

/** Every bot, by number, for the stocker. */
function stockOrder(): { n: number; address: Hex }[] {
  return accounts.map((a, i) => ({ n: i + 1, address: a.address }));
}

async function pass(r: RequestRow): Promise<void> {
  const id = r.table_id;
  const info = await syncTable(id);
  const phase = phaseName(info.phase);
  if (phase === "Filling") return fill(id, info);
  if (phase === "Night" || phase === "Revealing") {
    if (r.status !== "playing") setRequest(id, "playing", phase === "Night" ? "The bots are playing." : "The reveal is under way.");
    return play(id, info);
  }
  // Settled, Cancelled or Aborted: the bots' part is over.
  silence(id);
  for (const b of all<{ bot: number }>("SELECT bot FROM bot_seats WHERE table_id = ?", id)) forgetCusdt(b.bot);
  setRequest(id, "done", phase === "Settled" ? "The game is over." : `The table was ${phase.toLowerCase()}.`);
  logb.info(`the bots are done at table ${id}`, { phase });
}

// ── Filling ──────────────────────────────────────────────────────────────────────────────────────

async function fill(id: number, info: TableInfo): Promise<void> {
  if (!info.botsFill) {
    setRequest(id, "failed", "This table was opened without bots.");
    return;
  }
  const seats = await readHowl<readonly SeatRow[]>("seatsOf", [BigInt(id)]);
  const byAddr = new Map(accounts.map((a, i) => [a.address.toLowerCase(), i + 1]));

  // Bot seats still pending (a restart, or a decrypt that failed): confirm them. A bot whose stake is
  // still in flight confirms its own seat once the stake lands, so it's left alone here.
  seats.forEach((s, seat) => {
    const bot = byAddr.get(s.player.toLowerCase());
    if (bot && s.state === PENDING && !inflight.has(`${id}:stake:${bot}`)) launch(`${id}:confirm:${seat}`, () => confirmBot(id, bot, seat));
  });

  const free = seats.filter((s) => s.state === EMPTY).length;
  const need = free - inflightAt(id, "stake");
  if (need <= 0) return;

  const sitting = new Set(seats.map((s) => byAddr.get(s.player.toLowerCase())).filter((b): b is number => !!b));
  const failedHere = new Set(all<{ bot: number }>("SELECT bot FROM bot_seats WHERE table_id = ? AND status = 'failed' AND updated_at > ?", id, now() - 120).map((r) => r.bot));
  // Bots already busy at other tables go last: one key sends one transaction at a time, so a bot at
  // four Quick tables could see its fourth seal queue past the end of a 90-second moon.
  const busyAt = new Map(
    all<{ bot: number; n: number }>(
      `SELECT bot, COUNT(*) AS n FROM bot_seats WHERE table_id != ? AND status IN ('staking','staked','seated')
         AND table_id IN (SELECT table_id FROM bot_requests WHERE status IN ('filling','playing')) GROUP BY bot`,
      id,
    ).map((r) => [r.bot, r.n]),
  );
  const ready = accounts
    .map((_, i) => i + 1)
    .filter((b) => !sitting.has(b) && !inflight.has(`${id}:stake:${b}`) && !failedHere.has(b))
    .sort((a, b) => (busyAt.get(a) ?? 0) - (busyAt.get(b) ?? 0) || slotsLeft(b, "stake") - slotsLeft(a, "stake"));
  if (!ready.length) {
    if (!inflightAt(id, "stake") && !inflightAt(id, "confirm")) {
      setRequest(id, "filling", `${free} seat${free === 1 ? "" : "s"} still empty and every bot is already here or resting. A person can take ${free === 1 ? "it" : "them"}.`);
    }
    return;
  }
  const go = ready.slice(0, need);
  setRequest(id, "filling", `${go.length} bot${go.length === 1 ? " is" : "s are"} taking a seat.`);
  for (const bot of go) launch(`${id}:stake:${bot}`, () => stakeBot(id, bot));
}

async function stakeBot(id: number, bot: number): Promise<void> {
  const a = accounts[bot - 1]!;
  const mark = (status: string, fields: { seat?: number; tx?: string; error?: string } = {}) =>
    run(
      `INSERT INTO bot_seats (table_id, bot, seat, status, stake_tx, error, updated_at) VALUES (?,?,?,?,?,?,?)
       ON CONFLICT(table_id, bot) DO UPDATE SET seat = COALESCE(excluded.seat, seat), status = excluded.status,
         stake_tx = COALESCE(excluded.stake_tx, stake_tx), error = excluded.error, updated_at = excluded.updated_at`,
      id,
      bot,
      fields.seat ?? null,
      status,
      fields.tx ?? null,
      fields.error ?? null,
      now(),
    );
  mark("staking");
  try {
    await ensureEth(bot, a);
    await ensureCusdt(bot, a);
    const issued = await issue(null, { tableId: id, player: a.address, isBot: true, botXId: `bot:${bot}` });
    const enc = await stakeFor(bot, a.address);
    // The table may have filled while the proof was made: don't send a stake that can only revert.
    const info = await syncTable(id);
    if (phaseName(info.phase) !== "Filling" || info.taken >= SEATS) {
      mark("skipped", { error: "the table filled first" });
      return;
    }
    const data = encodeFunctionData({ abi: cusdtAbi, functionName: "confidentialTransferAndCall", args: [config.howl, enc.handle, enc.proof, issued.stakeData] });
    const sent = await botSend(bot, a, id, "stake", CUSDT, data, `bot ${bot} stakes at table ${id}`, { minGas: STAKE_GAS, estimateTries: 2 });
    spentStake(bot);
    const [seated, seat] = await readHowl<[boolean, number]>("seatOf", [BigInt(id), a.address], sent.receipt?.blockNumber);
    if (!seated) throw new Error(`the stake landed (${sent.hash}) but the bot holds no seat`);
    mark("staked", { seat, tx: sent.hash });
    run("UPDATE seat_passes SET seat = ? WHERE table_id = ? AND x_id = ? AND revoked = 0", seat, id, `bot:${bot}`);
    forgetSeat(id, a.address);
    logb.info(`${botFace(bot)?.name} (bot ${bot}) took seat ${seat + 1} at table ${id}`, { hash: sent.hash });
    await confirmBot(id, bot, seat, sent.receipt?.blockNumber);
  } catch (e) {
    const err = e instanceof BotMoneyError || e instanceof HttpError ? e.message : msgOf(e);
    mark("failed", { error: err.slice(0, 300) });
    if (e instanceof BotMoneyError) setRequest(id, "filling", err);
    throw e;
  }
}

/** Hands the KMS's answer to "was the stake exactly 10?" back to the contract, from the bot's own
 *  wallet. Claims the keeper's job row first, so the keeper doesn't confirm the same seat too. */
async function confirmBot(id: number, bot: number, seat: number, atBlock?: bigint): Promise<void> {
  const a = accounts[bot - 1]!;
  const handles = await readHowl<Handles>("handlesOf", [BigInt(id), seat], atBlock);
  const check = handles[0];
  // A public node a block behind the stake: the next pass reads it again.
  if (isZero(check)) return;
  const job = claimJob(id, "confirmSeat", confirmJobArg(seat, check));
  if (job === null) return; // the keeper, or an earlier pass, has it
  const label = `bot ${bot} confirms seat ${seat} at table ${id}`;
  let opened;
  let sent;
  try {
    opened = await publicDecrypt([check], `stake check for bot ${bot} at table ${id}`);
    sent = await sendHowl(a, "confirmSeat", [BigInt(id), seat, opened.cleartexts, opened.proof], label, { minGas: CONFIRM_GAS });
  } catch (e) {
    finishJob(job, "failed", { error: msgOf(e) });
    throw e;
  }
  // The send landed: nothing after this may mark it failed, or a later pass would send it again.
  finishJob(job, "done", { txHash: sent.hash, gasUsed: sent.gasUsed });
  try {
    recordTx(bot, id, "confirm", sent);
    const ok = opened.values[0] === 1n;
    run("UPDATE bot_seats SET status = ?, error = ?, updated_at = ? WHERE table_id = ? AND bot = ?", ok ? "seated" : "refused", ok ? null : "the stake check said no; the seat was freed", now(), id, bot);
    if (!ok) {
      // The bot's cUSDT was short of what we thought. Read it fresh next time.
      forgetCusdt(bot);
      logb.warn(`bot ${bot}'s stake at table ${id} was refused; its seat is free again`);
    }
    await syncTable(id);
  } catch (e) {
    logb.warn(`${label} landed but the follow-up failed`, { err: msgOf(e) });
  }
}

// ── Playing ──────────────────────────────────────────────────────────────────────────────────────

async function play(id: number, info: TableInfo): Promise<void> {
  const seats = await readHowl<readonly SeatRow[]>("seatsOf", [BigInt(id)]);
  const byAddr = new Map(accounts.map((a, i) => [a.address.toLowerCase(), i + 1]));
  const botSeats = new Map<number, number>();
  seats.forEach((s, seat) => {
    const bot = byAddr.get(s.player.toLowerCase());
    if (bot && s.state !== EMPTY) botSeats.set(seat, bot);
  });
  if (!botSeats.size) {
    setRequest(id, "done", "No bot holds a seat here.");
    return;
  }
  const phase = phaseName(info.phase);
  voice(
    {
      id,
      name: decodeName(info.name),
      phase,
      dealtAt: info.dealtAt,
      moonSecs: info.moonSecs,
      seats: seats.map((s, seat) => ({ seat, player: s.player, sealedMask: Number(s.sealedMask) })).filter((s) => s.player && !/^0x0+$/.test(s.player)),
      bots: botSeats,
    },
    accounts,
  );
  // 5b.4: and their feet, round the square, for whoever is watching
  walkBots(id, { phase, dealtAt: info.dealtAt, moonSecs: info.moonSecs, bots: botSeats, suspect: (seat) => suspectOf(id, seat) });
  if (phase !== "Night" || !info.dealtAt) return;

  const t = now();
  const clock = moonAt(info.dealtAt, info.moonSecs, t);
  if (clock.moon < 1 || clock.moon > MOONS) return;
  if (clock.secsLeft < SEAL_MARGIN_SECS) return;
  const start = moonStart(info.dealtAt, info.moonSecs, clock.moon);
  for (const [seat, bot] of botSeats) {
    if ((Number(seats[seat]!.sealedMask) >> (clock.moon - 1)) & 1) continue;
    // Each bot seals at its own moment, a fifth to half of the way into the moon, so the bots don't
    // all seal in one block, the humans get some chat to sway them, and a slow block still lands it
    // inside the moon.
    const due = start + Math.floor(info.moonSecs * sealFraction(id, bot, clock.moon));
    if (t < due) continue;
    launch(`${id}:seal:${bot}:${clock.moon}`, () => sealBot(id, bot, seat, clock.moon, info));
  }
}

/** A fixed point in [0.2, 0.5) for this bot, this table, this moon. */
function sealFraction(id: number, bot: number, moon: number): number {
  let h = (id * 2654435761 + bot * 40503 + moon * 9973) >>> 0;
  h ^= h >>> 13;
  h = Math.imul(h, 1274126177) >>> 0;
  return 0.2 + ((h % 1000) / 1000) * 0.3;
}

async function sealBot(id: number, bot: number, seat: number, moon: number, info: TableInfo): Promise<void> {
  const a = accounts[bot - 1]!;
  // The primary key is the guard: one row per bot per moon, written before anything is sent.
  const claimed = tx(() => {
    const row = one<{ status: string; updated_at: number }>("SELECT status, updated_at FROM bot_seals WHERE table_id = ? AND bot = ? AND moon = ?", id, bot, moon);
    // A "sending" row older than three minutes is a send that died with the server; play() only
    // gets here when the chain says this moon is still unsealed, so it is safe to go again.
    const stale = row?.status === "sending" && now() - row.updated_at > 180;
    if (row && row.status !== "failed" && !stale) return false;
    run(
      `INSERT INTO bot_seals (table_id, bot, moon, target, status, tx_hash, error, updated_at) VALUES (?,?,?,-1,'sending',NULL,NULL,?)
       ON CONFLICT(table_id, bot, moon) DO UPDATE SET status = 'sending', error = NULL, updated_at = excluded.updated_at`,
      id,
      bot,
      moon,
      now(),
    );
    return true;
  });
  if (!claimed) return;

  const target = chooseTarget(id, bot, seat);
  try {
    const enc = await pickFor(bot, a.address, target);
    const left = moonAt(info.dealtAt, info.moonSecs, now());
    if (left.moon !== moon || left.secsLeft < SEAL_MARGIN_SECS) {
      run("UPDATE bot_seals SET status = 'missed', target = ?, error = ?, updated_at = ? WHERE table_id = ? AND bot = ? AND moon = ?", target, "the moon was ending", now(), id, bot, moon);
      return;
    }
    const sent = await sendHowl(a, "seal", [BigInt(id), enc.handle, enc.proof], `bot ${bot} seals moon ${moon} at table ${id}`, { minGas: SEAL_GAS });
    run("UPDATE bot_seals SET status = 'sent', target = ?, tx_hash = ?, updated_at = ? WHERE table_id = ? AND bot = ? AND moon = ?", target, sent.hash, now(), id, bot, moon);
    try {
      recordTx(bot, id, "seal", sent);
    } catch (e) {
      logb.warn("couldn't record a seal's fee", { err: msgOf(e) });
    }
    // The chain counts the seal for the moon its block falls in. Say so when that isn't this one.
    const landed = await landedMoon(info, sent.receipt?.blockNumber);
    if (landed !== null && landed !== moon) {
      run("UPDATE bot_seals SET status = 'late', error = ?, updated_at = ? WHERE table_id = ? AND bot = ? AND moon = ?", `its block fell in moon ${landed}`, now(), id, bot, moon);
      logb.warn(`bot ${bot}'s moon ${moon} seal at table ${id} landed in moon ${landed}`, { hash: sent.hash });
      return;
    }
    logb.info(`bot ${bot} sealed moon ${moon} at table ${id}`, { hash: sent.hash });
  } catch (e) {
    run("UPDATE bot_seals SET status = 'failed', target = ?, error = ?, updated_at = ? WHERE table_id = ? AND bot = ? AND moon = ?", target, msgOf(e).slice(0, 300), now(), id, bot, moon);
    throw e;
  }
}

/** The moon a block's timestamp falls in, or null if the block can't be read. */
async function landedMoon(info: TableInfo, block: bigint | undefined): Promise<number | null> {
  if (block === undefined) return null;
  try {
    const b = await pub().getBlock({ blockNumber: block });
    return moonAt(info.dealtAt, info.moonSecs, Number(b.timestamp)).moon;
  } catch {
    return null;
  }
}

/** Whom a bot accuses: its suspect from the chat if it has one, else a seat the table talks about,
 *  else anyone. Never itself, and never a seat it already named this game: naming a wolf you
 *  already found scores nothing, so a fresh seat each moon is the better play even blind. */
function chooseTarget(id: number, bot: number, seat: number): number {
  const before = new Set(all<{ target: number }>("SELECT target FROM bot_seals WHERE table_id = ? AND bot = ? AND status = 'sent'", id, bot).map((r) => r.target));
  const ok = (x: number) => x !== seat && x >= 0 && x < SEATS && !before.has(x);
  const s = suspectOf(id, seat);
  if (s !== null && ok(s)) return s;
  const choices = Array.from({ length: SEATS }, (_, i) => i).filter(ok);
  return choices[Math.floor(Math.random() * choices.length)] ?? (seat + 1) % SEATS;
}

// ── Starting, stopping, status ───────────────────────────────────────────────────────────────────

let loop: NodeJS.Timeout | null = null;

export function startBots(): () => Promise<void> {
  const missing = ["BOT_MNEMONIC", "DEPLOYER_PRIVATE_KEY"].filter((k) => !process.env[k]?.trim());
  if (process.env.BOTS_ENABLED?.trim() === "0") {
    setBotsOff("Bots are switched off on this server.");
    return async () => {};
  }
  if (missing.length) {
    setBotsOff("Bots aren't set up on this server yet.");
    logb.warn("bots are off", { missing: missing.join(",") });
    return async () => {};
  }
  try {
    accounts = botAccounts();
  } catch (e) {
    setBotsOff("Bots aren't set up on this server yet.");
    logb.warn("bots are off", { err: msgOf(e) });
    return async () => {};
  }
  setBotsOff(null);
  // Requests that were mid-fill when the server stopped carry on; the claims in bot_seats,
  // bot_seals and keeper_jobs make the rest safe to repeat.
  logb.info("bots are on", { bots: BOT_COUNT, ...BOT_LIMITS, gemini: geminiStatus().configured ? "set" : "NOT SET" });
  loop = setInterval(() => void tick(), TICK_MS);
  void tick();
  return async () => {
    if (loop) clearInterval(loop);
    loop = null;
    setBotsOff("The server is restarting.");
    stopDirector();
    pool.stop();
  };
}

export function botsStatus() {
  const open = openRequests();
  return {
    enabled: tableBots(0).enabled,
    why: tableBots(0).why,
    limits: BOT_LIMITS,
    tables: {
      queued: open.filter((r) => r.status === "queued").length,
      filling: open.filter((r) => r.status === "filling").length,
      playing: open.filter((r) => r.status === "playing").length,
      voiced: voicedTables(),
    },
    inflight: inflight.size,
    encrypt: pool.status(),
    stock: stockSummary(),
    gemini: geminiStatus(),
    spend: spendSummary(),
    lastError,
  };
}


// The lobby: which tables are open, who is sitting at one, and opening a new one.
//
// Nothing here is authoritative. The table list comes from the keeper's cache of the chain, and a
// table's seats are read from the chain on request. What only this server knows is who is behind
// a wallet (the X handle on the seat pass) and which tables are private.
//
// A private table is an ordinary `verified` table on chain. Anyone can see it there, but a
// verified table refuses every stake without a seat pass, and this server signs a pass for it
// only to someone who shows its invite code. No contract change, and no way round it: the pass
// signer's key is the only one the contract accepts.
import { randomInt, timingSafeEqual } from "node:crypto";
import type { Hex } from "viem";
import {
  checkTableName,
  fillsBy,
  INVITE_ALPHABET,
  INVITE_LENGTH,
  validMoonSecs,
  type CreatedTableReply,
  type LobbyTable,
  type PhaseName,
  type SeatView,
  type TableDetail,
  type TablesList,
} from "@howl/shared/lobby.ts";
import { FILL_TIMEOUT_SECS, PHASES, SEAT_STATES, SEATS } from "@howl/shared/rules.ts";
import { config } from "../config.ts";
import { all, now, one, run, tx, utcDay } from "../db.ts";
import { msgOf, pub, readHowl } from "../chain.ts";
import { HttpError } from "../http.ts";
import { log } from "../log.ts";
import { cacheTable, type TableInfo } from "../keeper/index.ts";
import { createTable } from "../keeper/tables.ts";
import { FULL_MOON, fullMoonView } from "../keeper/schedule.ts";
import type { Session } from "../auth/x.ts";
import { botFace } from "@howl/shared/bots.ts";
import { tableBots } from "../bots/requests.ts";

const logl = log.child("lobby");

const FILLING = PHASES.indexOf("Filling");
const NIGHT = PHASES.indexOf("Night");
const REVEALING = PHASES.indexOf("Revealing");

/** A row of the keeper's `tables` cache. */
interface CacheRow {
  id: number;
  name: string;
  phase: number;
  moon_secs: number;
  verified: number;
  bots_fill: number;
  taken: number;
  confirmed: number;
  created_at: number;
  dealt_at: number;
  night_end: number;
  scheduled: number;
}

const COLS = "id, name, phase, moon_secs, verified, bots_fill, taken, confirmed, created_at, dealt_at, night_end, scheduled";

/** The private tables' ids and codes, and which tables an account opened or holds a pass at. */
function privateCodes(): Map<number, string> {
  const rows = all<{ table_id: number; code: string }>(
    "SELECT table_id, code FROM lobby_tables WHERE table_id IS NOT NULL AND code IS NOT NULL",
  );
  return new Map(rows.map((r) => [r.table_id, r.code]));
}

function codeOf(tableId: number): string | null {
  return one<{ code: string }>("SELECT code FROM lobby_tables WHERE table_id = ? AND code IS NOT NULL", tableId)?.code ?? null;
}

/** Tables this account opened from the lobby, or holds an unrevoked seat pass at. */
function tablesOf(xId: string): Set<number> {
  const rows = all<{ id: number }>(
    `SELECT table_id AS id FROM lobby_tables WHERE x_id = ? AND table_id IS NOT NULL
     UNION
     SELECT table_id AS id FROM seat_passes WHERE x_id = ? AND revoked = 0`,
    xId,
    xId,
  );
  return new Set(rows.map((r) => r.id));
}

const phaseOf = (n: number): PhaseName => PHASES[n] ?? "None";

function toLobby(r: CacheRow, code: string | null, mine: boolean, showCode = mine): LobbyTable {
  return {
    id: r.id,
    name: r.name,
    phase: phaseOf(r.phase),
    moonSecs: r.moon_secs,
    verified: r.verified === 1,
    botsFill: r.bots_fill === 1,
    taken: r.taken,
    confirmed: r.confirmed,
    createdAt: r.created_at,
    dealtAt: r.dealt_at,
    nightEnd: r.night_end,
    fillsBy: fillsBy(r.created_at),
    private: code !== null,
    // Only to someone already holding it: the person who opened it, someone seated through it, or
    // someone who has just shown it.
    ...(code !== null && showCode ? { code } : {}),
    mine,
    fullMoon: r.scheduled === 1,
    botsAt: r.scheduled === 1 ? r.created_at + FULL_MOON.holdSecs : 0,
  };
}

/** Same length and same bytes, compared in constant time. */
function sameCode(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/* ========================================================================================
 * GET /tables
 * ======================================================================================== */

export function listTables(session: Session | null): TablesList {
  const t = now();
  const codes = privateCodes();
  const mineIds = session ? tablesOf(session.xId) : new Set<number>();
  const view = (r: CacheRow) => toLobby(r, codes.get(r.id) ?? null, mineIds.has(r.id));

  // A table past its fill deadline is waiting to be cancelled, not to be joined.
  const open = all<CacheRow>(
    `SELECT ${COLS} FROM tables WHERE phase = ? AND created_at > ? ORDER BY scheduled DESC, taken DESC, id DESC LIMIT 60`,
    FILLING,
    t - FILL_TIMEOUT_SECS,
  )
    .filter((r) => !codes.has(r.id))
    .slice(0, 50)
    .map(view);

  const live = all<CacheRow>(`SELECT ${COLS} FROM tables WHERE phase IN (?, ?) ORDER BY dealt_at DESC LIMIT 30`, NIGHT, REVEALING)
    .filter((r) => !codes.has(r.id))
    .slice(0, 20)
    .map(view);

  // Yours: everything still going, plus what finished in the last three days. Still going sorts
  // first, so a busy few days of finished games can never push a live seat off the list.
  let mine: LobbyTable[] = [];
  if (mineIds.size) {
    const ids = [...mineIds];
    mine = all<CacheRow>(
      `SELECT ${COLS} FROM tables WHERE id IN (${ids.map(() => "?").join(",")})
         AND (phase IN (?, ?, ?) OR created_at > ?) ORDER BY phase IN (?, ?, ?) DESC, id DESC LIMIT 40`,
      ...ids,
      FILLING,
      NIGHT,
      REVEALING,
      t - 3 * 24 * 60 * 60,
      FILLING,
      NIGHT,
      REVEALING,
    ).map(view);
  }

  const total = Number(one<{ n: number | null }>("SELECT MAX(id) AS n FROM tables")?.n ?? 0);
  return { at: t, open, live, mine, total, fullMoon: fullMoonView(t) };
}

/* ========================================================================================
 * GET /tables/:id
 * ======================================================================================== */

/** What `seatsOf` returns per seat. */
export interface SeatRow {
  player: Hex;
  state: number;
  blind: boolean;
  paid: boolean;
  sealedMask: number;
  owed: bigint;
}

const ZERO = "0x0000000000000000000000000000000000000000";

export interface ChainView {
  info: TableInfo;
  seats: readonly SeatRow[];
  block: bigint;
  at: number;
}

/** One chain read per table at a time, reused for two seconds: a table screen polls, and ten
 *  people watching one table shouldn't make ten times the RPC calls. */
const views = new Map<number, Promise<ChainView>>();

/** How far past the head a caller's "at least this block" may point. A stake lands a block or two
 *  ahead of a lagging node; a number far beyond that is made up, and would skip the cache and send
 *  every request to the RPC for a block that doesn't exist yet. */
const AT_LEAST_SLACK = 32n;

export async function readChain(id: number, atLeast: bigint): Promise<ChainView> {
  const cached = views.get(id);
  if (cached) {
    const v = await cached.catch(() => null);
    if (v && atLeast > v.block + AT_LEAST_SLACK) atLeast = 0n;
    if (v && Date.now() - v.at < 2_000 && v.block >= atLeast) return v;
  }
  const p = (async () => {
    // Both reads at one block, so the seat grid and the table's counts can't disagree. A caller
    // who has just staked says which block it landed in, and the read is never older than that.
    const latest = await pub().getBlockNumber();
    const block = latest > atLeast || atLeast > latest + AT_LEAST_SLACK ? latest : atLeast;
    const [info, seats] = await Promise.all([
      readHowl<TableInfo>("tableInfo", [BigInt(id)], block),
      readHowl<readonly SeatRow[]>("seatsOf", [BigInt(id)], block),
    ]);
    cacheTable(id, info);
    return { info, seats, block, at: Date.now() };
  })();
  views.set(id, p);
  p.catch(() => {
    if (views.get(id) === p) views.delete(id);
  });
  return p;
}

/** Whether a table id exists, from the cache first and the chain if the cache hasn't seen it. */
export async function exists(id: number): Promise<boolean> {
  if (one("SELECT id FROM tables WHERE id = ?", id)) return true;
  return BigInt(id) <= (await tableCountCached());
}

/** tableCount, reused for 5 s: asking about made-up table ids must not cost one RPC call each. */
let countCache: { at: number; p: Promise<bigint> } | null = null;
function tableCountCached(): Promise<bigint> {
  if (countCache && Date.now() - countCache.at < 5_000) return countCache.p;
  const p = readHowl<bigint>("tableCount");
  countCache = { at: Date.now(), p };
  p.catch(() => {
    if (countCache?.p === p) countCache = null;
  });
  return p;
}

/** The X handle behind each seated wallet, when exactly one account holds a pass for it here. */
function handlesAt(tableId: number): Map<string, { handle: string | null; bot: boolean }> {
  const rows = all<{ player: string; x_id: string; is_bot: number; handle: string | null }>(
    `SELECT p.player, p.x_id, p.is_bot, a.handle FROM seat_passes p
       LEFT JOIN accounts a ON a.x_id = p.x_id
      WHERE p.table_id = ? AND p.revoked = 0`,
    tableId,
  );
  const by = new Map<string, typeof rows>();
  for (const r of rows) by.set(r.player, [...(by.get(r.player) ?? []), r]);
  const out = new Map<string, { handle: string | null; bot: boolean }>();
  for (const [player, rs] of by) {
    // Two accounts each asked for a pass for one wallet (a shared wallet). Whichever staked took
    // the seat, and nothing here can tell which, so name nobody rather than maybe the wrong one.
    const ids = new Set(rs.map((r) => r.x_id));
    const r = rs[0]!;
    // A bot has no X account; its name is its own, from its id "bot:<n>".
    const name = r.is_bot ? (botFace(Number(r.x_id.replace(/^bot:/, "")))?.name ?? null) : r.handle;
    out.set(player, ids.size === 1 ? { handle: name, bot: r.is_bot === 1 } : { handle: null, bot: false });
  }
  return out;
}

export async function tableDetail(
  id: number,
  session: Session | null,
  code: string | null,
  atLeast: bigint,
): Promise<TableDetail> {
  if (!(await exists(id))) throw new HttpError(404, `There is no table ${id}.`, "no_such_table");
  const chain = await readChain(id, atLeast);

  const row = one<CacheRow>(`SELECT ${COLS} FROM tables WHERE id = ?`, id);
  if (!row) throw new HttpError(500, "The table didn't reach the cache.", "cache_miss");

  const priv = codeOf(id);
  const holds = session ? tablesOf(session.xId).has(id) : false;
  const shown = priv !== null && code !== null && sameCode(code, priv);
  // Someone who opened the table, holds a pass at it, or has just shown its code sees inside it.
  const insider = priv === null || holds || shown;

  const names = insider ? handlesAt(id) : new Map<string, { handle: string | null; bot: boolean }>();
  const seats: SeatView[] = chain.seats.slice(0, SEATS).map((s, seat) => {
    const empty = s.player === ZERO || SEAT_STATES[s.state] === "Empty";
    const who = empty ? undefined : names.get(s.player.toLowerCase());
    return {
      seat,
      state: SEAT_STATES[s.state] ?? "Empty",
      player: empty ? null : s.player,
      handle: who?.handle ?? null,
      // The chain marks a bot's seat blind; the pass row agrees when this server issued it.
      bot: !empty && (s.blind || who?.bot === true),
      sealed: empty ? 0 : Number(s.sealedMask),
      owed: String(s.owed),
      paid: s.paid,
    };
  });

  const passFor = session
    ? (one<{ player: Hex }>("SELECT player FROM seat_passes WHERE table_id = ? AND x_id = ? AND revoked = 0", id, session.xId)?.player ?? null)
    : null;

  return {
    at: now(),
    table: toLobby(row, priv, holds, holds || shown),
    seats,
    locked: !insider,
    passFor,
    // settle() writes the wolves and the house's cut; before it, wolfA and wolfB are both 0.
    result:
      PHASES[Number(chain.info.phase)] === "Settled"
        ? { wolves: [Number(chain.info.wolfA), Number(chain.info.wolfB)], house: String(chain.info.house) }
        : null,
    bots: tableBots(id),
  };
}

/* ========================================================================================
 * GET /join/:code
 * ======================================================================================== */

export function tableForCode(code: string): number {
  const row = one<{ table_id: number | null }>("SELECT table_id FROM lobby_tables WHERE code = ?", code);
  if (!row?.table_id) throw new HttpError(404, "That invite link doesn't open any table. Ask for a fresh one.", "no_such_invite");
  return row.table_id;
}

/** The pass signer's question: may this person sit at this table? Only a private table asks. */
export function assertMayJoin(tableId: number, code: string | undefined): void {
  const priv = codeOf(tableId);
  if (priv === null) return;
  if (!code || !sameCode(code, priv)) {
    throw new HttpError(403, `Table ${tableId} is private. You need its invite link to take a seat.`, "invite_needed");
  }
}

/* ========================================================================================
 * POST /tables
 * ======================================================================================== */

export interface CreateRequest {
  name?: unknown;
  moonSecs?: unknown;
  private?: unknown;
  botsFill?: unknown;
}

function newCode(): string {
  let s = "";
  for (let i = 0; i < INVITE_LENGTH; i++) s += INVITE_ALPHABET[randomInt(INVITE_ALPHABET.length)];
  return s;
}

/** Checks the caps and writes the row that holds this account's place, before any gas is spent. */
function reserve(xId: string, name: string, isPrivate: boolean): { rowId: number; code: string | null } {
  const t = now();
  const day = utcDay();
  const { openPerAccount, perAccountPerDay, perDay } = config.lobby;
  return tx(() => {
    if (one("SELECT id FROM lobby_tables WHERE x_id = ? AND status = 'pending'", xId)) {
      throw new HttpError(429, "Your last table is still being opened. Give it a few seconds.", "already_opening");
    }
    const filling = Number(
      one<{ n: number }>(
        `SELECT COUNT(*) AS n FROM lobby_tables l JOIN tables t ON t.id = l.table_id
          WHERE l.x_id = ? AND l.status = 'done' AND t.phase = ? AND t.created_at > ?`,
        xId,
        FILLING,
        t - FILL_TIMEOUT_SECS,
      )?.n ?? 0,
    );
    if (filling >= openPerAccount) {
      throw new HttpError(
        429,
        `You already have ${filling} tables waiting for players. Fill one first, or let it lapse after 24 hours.`,
        "too_many_open",
      );
    }
    const mineToday = Number(
      one<{ n: number }>("SELECT COUNT(*) AS n FROM lobby_tables WHERE x_id = ? AND day = ? AND status != 'failed'", xId, day)?.n ?? 0,
    );
    if (mineToday >= perAccountPerDay) {
      throw new HttpError(429, `You've opened ${mineToday} tables today, the most one account can. More tomorrow (UTC).`, "daily_limit");
    }
    const allToday = Number(one<{ n: number }>("SELECT COUNT(*) AS n FROM lobby_tables WHERE day = ? AND status != 'failed'", day)?.n ?? 0);
    if (allToday >= perDay) {
      throw new HttpError(429, "Howl has opened as many tables today as it pays gas for. Join an open one, or try tomorrow (UTC).", "house_daily_cap");
    }

    // A code collision is about one in 10^14; take a fresh one rather than reason about it.
    let code: string | null = null;
    if (isPrivate) {
      do code = newCode();
      while (one("SELECT id FROM lobby_tables WHERE code = ?", code));
    }
    const r = run(
      "INSERT INTO lobby_tables (x_id, name, code, status, day, created_at) VALUES (?,?,?,'pending',?,?)",
      xId,
      name,
      code,
      day,
      t,
    );
    return { rowId: r.lastInsertRowid, code };
  });
}

export async function openTable(session: Session, req: CreateRequest): Promise<CreatedTableReply> {
  const checked = checkTableName(typeof req.name === "string" ? req.name : "");
  if (!checked.ok) throw new HttpError(400, checked.why, "bad_name");
  if (!validMoonSecs(req.moonSecs)) throw new HttpError(400, "Pick how long each Moon lasts: between 1 and 60 minutes.", "bad_moon");
  if (req.private !== undefined && typeof req.private !== "boolean") throw new HttpError(400, "private is true or false.", "bad_private");
  if (req.botsFill !== undefined && typeof req.botsFill !== "boolean") throw new HttpError(400, "botsFill is true or false.", "bad_bots");
  const isPrivate = req.private === true;
  const botsFill = req.botsFill === true;
  const name = checked.name;

  const { rowId, code } = reserve(session.xId, name, isPrivate);

  let made: Awaited<ReturnType<typeof createTable>>;
  try {
    // Always verified: one seat per X account is the game's promise, at every table it opens.
    made = await createTable({ name, moonSecs: req.moonSecs, verified: true, botsFill });
  } catch (e) {
    run("UPDATE lobby_tables SET status = 'failed', error = ? WHERE id = ?", msgOf(e).slice(0, 500), rowId);
    logl.warn("could not open a table", { name, err: msgOf(e) });
    throw new HttpError(502, "Sepolia didn't take the new table. Nothing of yours was spent; try again in a moment.", "create_failed");
  }
  run("UPDATE lobby_tables SET status = 'done', table_id = ? WHERE id = ?", made.id, rowId);
  logl.info("opened a table", { id: made.id, name, private: isPrivate, botsFill, by: session.handle });

  // So the new table is in the list the moment the player looks. Outside the send's try: a read
  // that fails here must not mark a table that really exists as failed.
  try {
    await readChain(made.id, made.block ?? 0n);
  } catch (e) {
    logl.warn("opened a table but couldn't read it back yet; the keeper will", { id: made.id, err: msgOf(e) });
  }

  return { id: made.id, name, txHash: made.txHash, private: isPrivate, ...(code ? { code } : {}) };
}

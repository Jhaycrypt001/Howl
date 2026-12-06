// The leaderboard (GET /leaderboard): every player ranked by what settle() paid them, net of stakes.
//
// Nothing here is a claim of the server's own. A settled table never changes again, so each one is
// read from the chain once -- tableInfo and seatsOf at a single block -- and every seat's payout
// kept in `results`. The server adds only who was behind a wallet (the X account on its seat
// pass), which is what lets a player be one row however many wallets they played from. Anyone can
// re-check a table's payouts on /proof.
import type { Hex } from "viem";
import { botFace } from "@howl/shared/bots.ts";
import {
  isPeriod,
  PAGE_SIZE,
  type LeaderboardReply,
  type Period,
  type Standing,
} from "@howl/shared/leaderboard.ts";
import { PHASES, SEATS, STAKE } from "@howl/shared/rules.ts";
import { all, now, one, run, tx } from "../db.ts";
import { msgOf, pub, readHowl } from "../chain.ts";
import { HttpError, type Router } from "../http.ts";
import { log } from "../log.ts";
import { maybeSession } from "../auth/routes.ts";
import type { TableInfo } from "../keeper/index.ts";

const logl = log.child("leaderboard");

const SETTLED = PHASES.indexOf("Settled");
const STAKE_UNITS = Number(STAKE);

interface SeatRow {
  player: Hex;
  blind: boolean;
  owed: bigint;
}

/* ========================================================================================
 * Reading settled tables in
 * ======================================================================================== */

/** The account behind each wallet at a table, when exactly one account held a pass for it. */
function accountsAt(tableId: number): Map<string, { xId: string; bot: boolean }> {
  const rows = all<{ player: string; x_id: string; is_bot: number }>(
    "SELECT player, x_id, is_bot FROM seat_passes WHERE table_id = ? AND revoked = 0",
    tableId,
  );
  const by = new Map<string, { xIds: Set<string>; bot: boolean }>();
  for (const r of rows) {
    const k = r.player.toLowerCase();
    const e = by.get(k) ?? { xIds: new Set<string>(), bot: false };
    e.xIds.add(r.x_id);
    e.bot ||= r.is_bot === 1;
    by.set(k, e);
  }
  const out = new Map<string, { xId: string; bot: boolean }>();
  // Two accounts asked for a pass for one wallet: whichever staked took the seat, and nothing here
  // can tell which, so the wallet ranks on its own rather than under maybe the wrong person.
  for (const [k, e] of by) if (e.xIds.size === 1) out.set(k, { xId: [...e.xIds][0]!, bot: e.bot });
  return out;
}

async function indexTable(id: number): Promise<boolean> {
  const block = await pub().getBlockNumber();
  const [info, seats] = await Promise.all([
    readHowl<TableInfo>("tableInfo", [BigInt(id)], block),
    readHowl<readonly SeatRow[]>("seatsOf", [BigInt(id)], block),
  ]);
  if (Number(info.phase) !== SETTLED) return false;
  const who = accountsAt(id);
  const wolves = new Set([Number(info.wolfA), Number(info.wolfB)]);
  const playedAt = Number(info.nightEnd) || now();
  tx(() => {
    for (let seat = 0; seat < SEATS; seat++) {
      const s = seats[seat]!;
      const acct = who.get(s.player.toLowerCase());
      run(
        `INSERT OR REPLACE INTO results (table_id, seat, player, x_id, is_bot, wolf, owed, played_at)
         VALUES (?,?,?,?,?,?,?,?)`,
        id,
        seat,
        s.player.toLowerCase(),
        acct?.xId ?? null,
        s.blind || acct?.bot ? 1 : 0,
        wolves.has(seat) ? 1 : 0,
        Number(s.owed),
        playedAt,
      );
    }
    run("INSERT OR REPLACE INTO results_tables (table_id, block, indexed_at) VALUES (?,?,?)", id, block.toString(), now());
  });
  bump();
  return true;
}

/** Settled tables (by the keeper's cache) not yet read in. */
function unread(limit: number): number[] {
  return all<{ id: number }>(
    `SELECT t.id FROM tables t LEFT JOIN results_tables r ON r.table_id = t.id
      WHERE t.phase = ? AND r.table_id IS NULL ORDER BY t.id LIMIT ?`,
    SETTLED,
    limit,
  ).map((r) => r.id);
}

const pendingCount = (): number =>
  Number(
    one<{ n: number }>(
      `SELECT COUNT(*) AS n FROM tables t LEFT JOIN results_tables r ON r.table_id = t.id
        WHERE t.phase = ? AND r.table_id IS NULL`,
      SETTLED,
    )?.n ?? 0,
  );

let busy = false;

/** One pass: read in up to `max` newly settled tables. Returns how many went in. */
export async function indexResults(max = 25): Promise<number> {
  if (busy) return 0;
  busy = true;
  let n = 0;
  try {
    for (const id of unread(max)) {
      try {
        if (await indexTable(id)) n++;
      } catch (e) {
        logl.warn("could not read a settled table", { table: id, err: msgOf(e) });
      }
    }
  } finally {
    busy = false;
  }
  if (n) logl.info("read in", { tables: n });
  return n;
}

/** Keeps the leaderboard up with the chain. Returns the function that stops it. */
export function startResults(everyMs = 20_000): () => void {
  void indexResults(200);
  const t = setInterval(() => void indexResults(), everyMs);
  return () => clearInterval(t);
}

/* ========================================================================================
 * Ranking
 * ======================================================================================== */

/** Ticks whenever a table is read in, so a cached ranking is never staler than the data. */
let version = 0;
const bump = () => void version++;

interface Ranked {
  who: string;
  x_id: string | null;
  player: string;
  bot: number;
  games: number;
  won: number;
  net: number;
  up: number;
  wolf: number;
  best: number;
  last: number;
  rank: number;
}

const DAY = 86_400;

/** The period's start and next reset, in UTC. A week starts Monday 00:00. */
export function periodBounds(p: Period, t = now()): { since: number | null; resetsAt: number | null } {
  if (p === "all") return { since: null, resetsAt: null };
  const today = t - (t % DAY);
  if (p === "day") return { since: today, resetsAt: today + DAY };
  const dow = (new Date(today * 1000).getUTCDay() + 6) % 7; // Monday = 0
  const since = today - dow * DAY;
  return { since, resetsAt: since + 7 * DAY };
}

const cache = new Map<string, { version: number; at: number; rows: Ranked[]; games: number; paid: number }>();

function rankedFor(period: Period, bots: boolean): { rows: Ranked[]; games: number; paid: number } {
  const key = `${period}:${bots ? 1 : 0}`;
  const hit = cache.get(key);
  // The day and week windows move with the clock, so a cached ranking also expires on its own.
  if (hit && hit.version === version && Date.now() - hit.at < 30_000) return hit;

  const { since } = periodBounds(period);
  const where = `WHERE r.played_at >= ? ${bots ? "" : "AND r.is_bot = 0"}
                   AND (r.x_id IS NULL OR r.x_id NOT IN (SELECT x_id FROM accounts WHERE banned = 1))`;
  const rows = all<Ranked>(
    // One row per X account (or bot); a pass whose account is gone falls back to its wallet.
    `WITH k AS (
       SELECT r.*, CASE WHEN r.x_id LIKE 'bot:%' OR EXISTS (SELECT 1 FROM accounts a WHERE a.x_id = r.x_id)
                        THEN r.x_id END AS xid
         FROM results r ${where}
     ), s AS (
       SELECT COALESCE(xid, player) AS who, MAX(xid) AS x_id, MAX(player) AS player, MAX(is_bot) AS bot,
              COUNT(*) AS games, SUM(owed) AS won, SUM(owed) - COUNT(*) * ? AS net,
              SUM(CASE WHEN owed > ? THEN 1 ELSE 0 END) AS up, SUM(wolf) AS wolf,
              MAX(owed) AS best, MAX(played_at) AS last
         FROM k
        GROUP BY COALESCE(xid, player)
     )
     SELECT *, RANK() OVER (ORDER BY net DESC, won DESC) AS rank FROM s
      ORDER BY net DESC, won DESC, games ASC, last ASC, who`,
    since ?? 0,
    STAKE_UNITS,
    STAKE_UNITS,
  );
  const agg = one<{ games: number; paid: number | null }>(
    `SELECT COUNT(DISTINCT r.table_id) AS games, SUM(r.owed) AS paid FROM results r WHERE r.played_at >= ?`,
    since ?? 0,
  );
  const out = { version, at: Date.now(), rows, games: Number(agg?.games ?? 0), paid: Number(agg?.paid ?? 0) };
  cache.set(key, out);
  return out;
}

const botNo = (xId: string): number => Number(xId.replace(/^bot:/, ""));

function standing(r: Ranked, accounts: Map<string, { handle: string; name: string; avatar_url: string | null }>, meId: string | null): Standing {
  const base = {
    rank: Number(r.rank),
    games: Number(r.games),
    up: Number(r.up),
    wolf: Number(r.wolf),
    won: String(r.won),
    net: String(r.net),
    best: String(r.best),
    last: Number(r.last),
    me: meId !== null && r.x_id === meId,
  };
  if (r.x_id && (r.bot || r.x_id.startsWith("bot:"))) {
    return { ...base, kind: "bot", handle: botFace(botNo(r.x_id))?.name ?? "A bot", name: null, avatar: null, address: null };
  }
  const a = r.x_id ? accounts.get(r.x_id) : undefined;
  if (a) return { ...base, kind: "x", handle: a.handle, name: a.name, avatar: a.avatar_url, address: null };
  // No X account on file for this pass (a deleted test account): the wallet is all there is to show.
  // A blind seat with no pass on record is still a bot: the chain marks it.
  if (r.bot) return { ...base, kind: "bot", handle: "A bot", name: null, avatar: null, address: r.player };
  return { ...base, kind: "wallet", handle: null, name: null, avatar: null, address: r.player };
}

function accountsOf(xIds: string[]): Map<string, { handle: string; name: string; avatar_url: string | null }> {
  const ids = [...new Set(xIds.filter((x) => !x.startsWith("bot:")))];
  if (!ids.length) return new Map();
  const rows = all<{ x_id: string; handle: string; name: string; avatar_url: string | null }>(
    `SELECT x_id, handle, name, avatar_url FROM accounts WHERE x_id IN (${ids.map(() => "?").join(",")})`,
    ...ids,
  );
  return new Map(rows.map((r) => [r.x_id, r]));
}

/** Which ranked rows a search matches: an @handle or bot name (prefix, any case) or a wallet (prefix). */
function matcher(q: string, ranked: Ranked[]): (r: Ranked) => boolean {
  const s = q.trim().toLowerCase().replace(/^@/, "");
  if (/^0x[0-9a-f]{1,40}$/.test(s)) {
    // Only rows that show a wallet: a search must never tie a wallet to an X handle or a bot.
    const cand = ranked.filter((r) => r.player.startsWith(s) && !r.x_id?.startsWith("bot:"));
    const named = accountsOf(cand.flatMap((r) => (r.x_id ? [r.x_id] : [])));
    const shown = new Set(cand.filter((r) => !r.x_id || !named.has(r.x_id)));
    return (r) => shown.has(r);
  }
  const hits = new Set(
    all<{ x_id: string }>("SELECT x_id FROM accounts WHERE handle LIKE ? ESCAPE '\\' COLLATE NOCASE LIMIT 200", s.replace(/[\\%_]/g, "\\$&") + "%").map(
      (r) => r.x_id,
    ),
  );
  return (r) => {
    if (!r.x_id) return false;
    if (r.x_id.startsWith("bot:")) return (botFace(botNo(r.x_id))?.name ?? "").toLowerCase().startsWith(s);
    return hits.has(r.x_id);
  };
}

export function leaderboard(opts: { period: Period; bots: boolean; page: number; q: string | null; meId: string | null }): LeaderboardReply {
  const { rows: ranked, games, paid } = rankedFor(opts.period, opts.bots);
  const view = opts.q ? ranked.filter(matcher(opts.q, ranked)) : ranked;
  const pages = Math.max(1, Math.ceil(view.length / PAGE_SIZE));
  const page = Math.min(Math.max(1, opts.page), pages);
  const slice = view.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  const meRow = opts.meId ? (ranked.find((r) => r.x_id === opts.meId) ?? null) : null;
  const accounts = accountsOf([...slice, ...(meRow ? [meRow] : [])].flatMap((r) => (r.x_id ? [r.x_id] : [])));
  const { since, resetsAt } = periodBounds(opts.period);
  return {
    at: now(),
    period: opts.period,
    bots: opts.bots,
    since,
    resetsAt,
    q: opts.q,
    page,
    pages,
    total: view.length,
    rows: slice.map((r) => standing(r, accounts, opts.meId)),
    me: meRow ? standing(meRow, accounts, opts.meId) : null,
    totals: { players: ranked.length, games, paid: String(paid) },
    pending: pendingCount(),
  };
}

export function leaderboardRoutes(r: Router): void {
  r.get("/leaderboard", (ctx) => {
    const sp = ctx.url.searchParams;
    const period = sp.get("period") ?? "week";
    if (!isPeriod(period)) throw new HttpError(400, "period is week, day or all.", "bad_period");
    const rawPage = sp.get("page") ?? "1";
    if (!/^\d{1,5}$/.test(rawPage)) throw new HttpError(400, "page is a number.", "bad_page");
    const q = (sp.get("q") ?? "").trim();
    if (q.length > 42) throw new HttpError(400, "That search is too long.", "bad_q");
    return leaderboard({
      period,
      bots: sp.get("bots") === "1",
      page: Number(rawPage),
      q: q || null,
      meId: maybeSession(ctx)?.xId ?? null,
    });
  });
}

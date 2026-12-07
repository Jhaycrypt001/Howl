// Howl's own memory, in Node 24's built-in SQLite. Nothing here is authoritative about the game:
// the chain is. This stores what the chain can't hold -- who is logged in, who chatted, who the
// faucet has paid -- plus a cache of on-chain state so the lobby loads without 15 RPC round trips.
import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { config } from "./config.ts";
import { log } from "./log.ts";

export type Row = Record<string, string | number | bigint | Uint8Array | null>;

const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;

-- 2.2 X login. One row per X account that has ever logged in.
CREATE TABLE IF NOT EXISTS accounts (
  x_id        TEXT PRIMARY KEY,
  x_id_hash   TEXT NOT NULL UNIQUE,
  handle      TEXT NOT NULL,
  name        TEXT NOT NULL,
  avatar_url  TEXT,
  created_at  INTEGER NOT NULL,
  last_seen   INTEGER NOT NULL,
  banned      INTEGER NOT NULL DEFAULT 0,
  ban_reason  TEXT,
  -- 5.6 the mask they walk the Hollow in, 0..14, or NULL for whatever their browser picked
  mask        INTEGER
);
CREATE INDEX IF NOT EXISTS accounts_handle ON accounts(handle);

-- In-flight OAuth 2.0 + PKCE attempts. Short-lived; sweep() deletes stale rows.
CREATE TABLE IF NOT EXISTS oauth_states (
  state         TEXT PRIMARY KEY,
  code_verifier TEXT NOT NULL,
  redirect_to   TEXT,
  created_at    INTEGER NOT NULL
);

-- A logged-in browser. The cookie carries the id; the secret hash proves the cookie isn't forged.
CREATE TABLE IF NOT EXISTS sessions (
  id          TEXT PRIMARY KEY,
  x_id        TEXT NOT NULL REFERENCES accounts(x_id) ON DELETE CASCADE,
  secret_hash TEXT NOT NULL,
  created_at  INTEGER NOT NULL,
  expires_at  INTEGER NOT NULL,
  last_seen   INTEGER NOT NULL,
  user_agent  TEXT
);
CREATE INDEX IF NOT EXISTS sessions_x_id ON sessions(x_id);

-- 2.3 Seat passes. One per (table, x_id): the UNIQUE index is what refuses a second seat.
CREATE TABLE IF NOT EXISTS seat_passes (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  table_id   INTEGER NOT NULL,
  x_id       TEXT NOT NULL,
  player     TEXT NOT NULL,
  is_bot     INTEGER NOT NULL DEFAULT 0,
  deadline   INTEGER NOT NULL,
  signature  TEXT NOT NULL,
  issued_at  INTEGER NOT NULL,
  seat       INTEGER,
  revoked    INTEGER NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX IF NOT EXISTS seat_passes_one_per_account
  ON seat_passes(table_id, x_id) WHERE revoked = 0;
CREATE INDEX IF NOT EXISTS seat_passes_player ON seat_passes(table_id, player);

-- 2.4 Faucet. Every drip is recorded, so the per-account and per-day caps are enforceable.
CREATE TABLE IF NOT EXISTS faucet_drips (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  x_id       TEXT NOT NULL,
  to_addr    TEXT NOT NULL,
  wei        TEXT NOT NULL,
  tx_hash    TEXT,
  day        TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  status     TEXT NOT NULL DEFAULT 'pending'
);
CREATE INDEX IF NOT EXISTS faucet_by_day ON faucet_drips(day);
CREATE INDEX IF NOT EXISTS faucet_by_account ON faucet_drips(x_id, day);
CREATE INDEX IF NOT EXISTS faucet_by_addr ON faucet_drips(to_addr, day);

-- A proof-of-work challenge the faucet handed out. One use only.
CREATE TABLE IF NOT EXISTS faucet_challenges (
  nonce      TEXT PRIMARY KEY,
  x_id       TEXT NOT NULL,
  bits       INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  used_at    INTEGER
);

-- 2.5 Chat. Every message keeps the signature it arrived with, so a browser can re-check it.
CREATE TABLE IF NOT EXISTS messages (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  table_id   INTEGER NOT NULL,
  seat       INTEGER NOT NULL,
  signer     TEXT NOT NULL,
  x_id       TEXT,
  body       TEXT NOT NULL,
  signature  TEXT NOT NULL,
  sent_at    INTEGER NOT NULL,
  nonce      INTEGER,
  grant_json TEXT,
  recv_at    INTEGER NOT NULL,
  moon       INTEGER NOT NULL DEFAULT 0,
  hidden     INTEGER NOT NULL DEFAULT 0,
  heard      INTEGER NOT NULL DEFAULT 65535
);
CREATE INDEX IF NOT EXISTS messages_table ON messages(table_id, id);
CREATE INDEX IF NOT EXISTS messages_nonce ON messages(table_id, seat, nonce);

CREATE TABLE IF NOT EXISTS mutes (
  x_id       TEXT NOT NULL,
  muted_x_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (x_id, muted_x_id)
);

CREATE TABLE IF NOT EXISTS reports (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  message_id  INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  by_x_id     TEXT NOT NULL,
  reason      TEXT,
  created_at  INTEGER NOT NULL
);

-- A one-time chat key, for a player on MetaMask who won't sign every message by hand.
CREATE TABLE IF NOT EXISTS chat_keys (
  table_id   INTEGER NOT NULL,
  player     TEXT NOT NULL,
  chat_addr  TEXT NOT NULL,
  signature  TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (table_id, player)
);
CREATE INDEX IF NOT EXISTS chat_keys_addr ON chat_keys(table_id, chat_addr);

-- 2.6 Keeper. A cache of each table's on-chain state, refreshed every tick.
CREATE TABLE IF NOT EXISTS tables (
  id          INTEGER PRIMARY KEY,
  name        TEXT NOT NULL,
  creator     TEXT NOT NULL,
  phase       INTEGER NOT NULL,
  moon_secs   INTEGER NOT NULL,
  verified    INTEGER NOT NULL,
  bots_fill   INTEGER NOT NULL,
  taken       INTEGER NOT NULL,
  confirmed   INTEGER NOT NULL,
  created_at  INTEGER NOT NULL,
  dealt_at    INTEGER NOT NULL,
  night_end   INTEGER NOT NULL,
  scheduled   INTEGER NOT NULL DEFAULT 0,
  paid_out    INTEGER NOT NULL DEFAULT 0,
  synced_at   INTEGER NOT NULL
);

-- Every transaction the keeper sends: one row, so a crash mid-send is recoverable and the
-- keeper never double-sends a call it already landed.
CREATE TABLE IF NOT EXISTS keeper_jobs (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  table_id    INTEGER NOT NULL,
  kind        TEXT NOT NULL,
  arg         TEXT,
  status      TEXT NOT NULL DEFAULT 'pending',
  attempts    INTEGER NOT NULL DEFAULT 0,
  tx_hash     TEXT,
  gas_used    INTEGER,
  error       TEXT,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS keeper_jobs_once
  ON keeper_jobs(table_id, kind, arg) WHERE status IN ('pending','sent','done');
CREATE INDEX IF NOT EXISTS keeper_jobs_open ON keeper_jobs(status, id);

-- Tables the keeper should create on a timetable ("Nightly Blood Moon, 20:00 UTC").
CREATE TABLE IF NOT EXISTS schedule (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  name        TEXT NOT NULL,
  at_utc      TEXT NOT NULL,
  moon_secs   INTEGER NOT NULL,
  verified    INTEGER NOT NULL DEFAULT 1,
  bots_fill   INTEGER NOT NULL DEFAULT 0,
  enabled     INTEGER NOT NULL DEFAULT 1,
  last_run    TEXT
);

-- 3.5 Tables opened from the lobby. The chain only knows a table is "verified"; this row is what
-- makes one private, by holding the invite code a player must show to get a seat pass.
CREATE TABLE IF NOT EXISTS lobby_tables (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  -- NULL while createTable is in flight. UNIQUE ignores NULLs, which is what this wants.
  table_id    INTEGER UNIQUE,
  x_id        TEXT NOT NULL,
  name        TEXT NOT NULL,
  -- NULL for a public table. Here a NULL that never collides is the point: many public tables.
  code        TEXT UNIQUE,
  status      TEXT NOT NULL DEFAULT 'pending',
  day         TEXT NOT NULL,
  created_at  INTEGER NOT NULL,
  error       TEXT
);
-- One table being opened per account at a time. x_id is never NULL, so this index really bites.
CREATE UNIQUE INDEX IF NOT EXISTS lobby_tables_one_in_flight ON lobby_tables(x_id) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS lobby_tables_by_day ON lobby_tables(day, x_id);

-- Small key/value store: the last block the event scanner read, and the like.
CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);

-- 3.8 A finished table's picks and points, as Zama's KMS opened them. Opened once per table: they
-- can't change after the Night, and every viewer of the reveal reads this row, not the relayer.
CREATE TABLE IF NOT EXISTS reveals (
  table_id    INTEGER PRIMARY KEY,
  body        TEXT NOT NULL,
  opened_at   INTEGER NOT NULL
);

-- Stage 6 bots. A "sheet" is one encryption that carries many values: one zero-knowledge proof
-- costs the same ~10 s for 1 value or 120, so each bot encrypts its stakes and its picks in bulk
-- ahead of time. vals is the SECRET part of a pick sheet: which seat each handle encrypts. It
-- never leaves this database (howl/server/data is gitignored) and is never sent to a browser.
CREATE TABLE IF NOT EXISTS bot_sheets (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  bot         INTEGER NOT NULL,
  kind        TEXT NOT NULL,
  handles     TEXT NOT NULL,
  proof       TEXT NOT NULL,
  vals        TEXT NOT NULL,
  slots       INTEGER NOT NULL,
  used        INTEGER NOT NULL DEFAULT 0,
  created_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS bot_sheets_by_bot ON bot_sheets(bot, kind, used);

-- Someone asked for bots at a table, or the server did for a table that waited too long.
-- queued -> filling -> playing -> done, or failed / cancelled.
CREATE TABLE IF NOT EXISTS bot_requests (
  table_id    INTEGER PRIMARY KEY,
  x_id        TEXT NOT NULL,
  auto        INTEGER NOT NULL DEFAULT 0,
  status      TEXT NOT NULL,
  note        TEXT,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);

-- One bot at one table. staking -> staked -> seated, or failed.
CREATE TABLE IF NOT EXISTS bot_seats (
  table_id    INTEGER NOT NULL,
  bot         INTEGER NOT NULL,
  seat        INTEGER,
  status      TEXT NOT NULL,
  stake_tx    TEXT,
  error       TEXT,
  updated_at  INTEGER NOT NULL,
  PRIMARY KEY (table_id, bot)
);

-- One bot's accusation for one moon. The primary key is what stops a second seal being sent.
CREATE TABLE IF NOT EXISTS bot_seals (
  table_id    INTEGER NOT NULL,
  bot         INTEGER NOT NULL,
  moon        INTEGER NOT NULL,
  target      INTEGER NOT NULL,
  status      TEXT NOT NULL,
  tx_hash     TEXT,
  error       TEXT,
  updated_at  INTEGER NOT NULL,
  PRIMARY KEY (table_id, bot, moon)
);

-- Gas and test cUSDT the server sent the bots, so the daily cap is enforceable and every wei is
-- accounted for.
CREATE TABLE IF NOT EXISTS bot_topups (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  bot         INTEGER NOT NULL,
  kind        TEXT NOT NULL,
  amount      TEXT NOT NULL,
  tx_hash     TEXT,
  day         TEXT NOT NULL,
  at          INTEGER NOT NULL
);

-- Every transaction a bot sent, with what it cost, so the ETH the bots spend is never a guess.
CREATE TABLE IF NOT EXISTS bot_txs (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  bot         INTEGER NOT NULL,
  table_id    INTEGER,
  kind        TEXT NOT NULL,
  tx_hash     TEXT NOT NULL,
  gas_used    INTEGER NOT NULL,
  fee_wei     TEXT NOT NULL,
  day         TEXT NOT NULL,
  at          INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS bot_txs_by_day ON bot_txs(day);

-- Gemini calls per UTC day, so a restart doesn't reset the daily cap.
CREATE TABLE IF NOT EXISTS bot_llm_usage (
  day         TEXT PRIMARY KEY,
  calls       INTEGER NOT NULL DEFAULT 0,
  fails       INTEGER NOT NULL DEFAULT 0
);

-- The leaderboard's source: what settle() wrote for every seat of every settled table, read from
-- the chain once (a settled table never changes again). x_id is the seat pass's account, when
-- exactly one account held a pass for that wallet there; NULL ranks the wallet on its own.
CREATE TABLE IF NOT EXISTS results (
  table_id    INTEGER NOT NULL,
  seat        INTEGER NOT NULL,
  player      TEXT NOT NULL,
  x_id        TEXT,
  is_bot      INTEGER NOT NULL,
  wolf        INTEGER NOT NULL,
  owed        INTEGER NOT NULL,
  played_at   INTEGER NOT NULL,
  PRIMARY KEY (table_id, seat)
);
CREATE INDEX IF NOT EXISTS results_by_time ON results(played_at);
CREATE TABLE IF NOT EXISTS results_tables (
  table_id    INTEGER PRIMARY KEY,
  block       TEXT NOT NULL,
  indexed_at  INTEGER NOT NULL
);
`;

let handle: DatabaseSync | null = null;

/** Columns added after a table first shipped. `CREATE TABLE IF NOT EXISTS` is a no-op on a
 *  database that already has the table, so a new column has to be added explicitly or the live
 *  database silently keeps the old shape and every insert naming the column fails. */
const MIGRATIONS: { table: string; column: string; ddl: string }[] = [
  // 2.5: a chat-key grant expires, so a key left behind in a closed tab goes quiet on its own.
  { table: "chat_keys", column: "expires_at", ddl: "ALTER TABLE chat_keys ADD COLUMN expires_at INTEGER NOT NULL DEFAULT 0" },
  // 2.6: set once every seat at a finished table has been paid, so the keeper stops re-reading it.
  { table: "tables", column: "paid_out", ddl: "ALTER TABLE tables ADD COLUMN paid_out INTEGER NOT NULL DEFAULT 0" },
  // 3.7: what a browser needs to re-check a message's signature itself. The nonce is inside the
  // signed message, and a chat key's grant is the seat's own signature vouching for that key.
  { table: "messages", column: "nonce", ddl: "ALTER TABLE messages ADD COLUMN nonce INTEGER" },
  { table: "messages", column: "grant_json", ddl: "ALTER TABLE messages ADD COLUMN grant_json TEXT" },
  // 5.6: the mask a logged-in walker picked at the stall, so it follows them to any browser.
  { table: "accounts", column: "mask", ddl: "ALTER TABLE accounts ADD COLUMN mask INTEGER" },
  // 5b.5: who was near enough to hear a line at Night (shared/night.ts HEARD_ALL = 65535: everyone).
  { table: "messages", column: "heard", ddl: "ALTER TABLE messages ADD COLUMN heard INTEGER NOT NULL DEFAULT 65535" },
];

function migrate(d: DatabaseSync): void {
  for (const m of MIGRATIONS) {
    const cols = d.prepare(`PRAGMA table_info(${m.table})`).all() as { name: string }[];
    if (!cols.length) continue; // the CREATE above already made it with the column
    if (cols.some((c) => c.name === m.column)) continue;
    d.exec(m.ddl);
    log.child("db").info("migrated", { table: m.table, added: m.column });
  }
}

export function db(): DatabaseSync {
  if (handle) return handle;
  mkdirSync(dirname(config.dbPath), { recursive: true });
  const d = new DatabaseSync(config.dbPath);
  d.exec(SCHEMA);
  migrate(d);
  handle = d;
  log.child("db").info("open", { path: config.dbPath });
  return d;
}

export function closeDb(): void {
  handle?.close();
  handle = null;
}

/** Rows from a SELECT. */
export function all<T = Row>(sql: string, ...params: unknown[]): T[] {
  return db()
    .prepare(sql)
    .all(...(params as never[])) as T[];
}

/** The first row, or undefined. */
export function one<T = Row>(sql: string, ...params: unknown[]): T | undefined {
  return db()
    .prepare(sql)
    .get(...(params as never[])) as T | undefined;
}

/** An INSERT/UPDATE/DELETE. Returns the new row id and how many rows changed. */
export function run(sql: string, ...params: unknown[]): { lastInsertRowid: number; changes: number } {
  const r = db()
    .prepare(sql)
    .run(...(params as never[]));
  return { lastInsertRowid: Number(r.lastInsertRowid), changes: Number(r.changes) };
}

/** Runs fn in a transaction, rolling back if it throws. node:sqlite has no wrapper of its own. */
export function tx<T>(fn: () => T): T {
  const d = db();
  d.exec("BEGIN IMMEDIATE");
  try {
    const out = fn();
    d.exec("COMMIT");
    return out;
  } catch (e) {
    d.exec("ROLLBACK");
    throw e;
  }
}

export function getMeta(k: string): string | undefined {
  return one<{ v: string }>("SELECT v FROM meta WHERE k = ?", k)?.v;
}

export function setMeta(k: string, v: string): void {
  run("INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v", k, v);
}

/** Unix seconds. */
export const now = (): number => Math.floor(Date.now() / 1000);

/** A UTC date as YYYY-MM-DD, the faucet's day key. */
export const utcDay = (at = Date.now()): string => new Date(at).toISOString().slice(0, 10);

/** Deletes rows nothing will ever read again. Called on a timer by main.ts. */
export function sweep(): void {
  const t = now();
  run("DELETE FROM oauth_states WHERE created_at < ?", t - 600);
  run("DELETE FROM sessions WHERE expires_at < ?", t);
  run("DELETE FROM faucet_challenges WHERE created_at < ?", t - 3600);
  // An expired grant is already refused on use; deleting it keeps the table from growing forever.
  run("DELETE FROM chat_keys WHERE expires_at != 0 AND expires_at < ?", t);
  // A create the process died in the middle of. createTable lands in seconds or not at all, so
  // after ten minutes the row is only blocking its owner from opening another table.
  run("UPDATE lobby_tables SET status = 'failed', error = 'interrupted' WHERE status = 'pending' AND created_at < ?", t - 600);
}

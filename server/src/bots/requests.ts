// Who asked for bots where, and the limits on it. Kept apart from the driver so the lobby can show a
// table's bot status without importing the code that sends transactions.
//
// Bots cost the house real Sepolia gas (about 0.0005 ETH a bot a game) and Gemini calls, so they
// are a shared, limited thing: so many tables at once across the whole server, and so many requests
// per X account per day. Past the first limit a request waits in a queue, in order, and the page
// says where it stands.
import type { BotRequestView, TableBots } from "@howl/shared/lobby.ts";
import { all, one } from "../db.ts";

function envNum(name: string, fallback: number): number {
  const v = Number(process.env[name]?.trim());
  return Number.isFinite(v) && v >= 0 ? v : fallback;
}

export const BOT_LIMITS = {
  /** Tables with bots at them at once: filling and playing together. */
  tablesMax: Math.max(1, envNum("BOT_TABLES_MAX", 4)),
  /** Of those, how many may be staking at the same moment. Filling is the heavy part: 14 stakes,
   *  14 decrypts and 14 confirms. */
  fillingMax: Math.max(1, envNum("BOT_FILLING_MAX", 2)),
  /** A bots-welcome table with a player that gains nobody for this long gets bots on its own. */
  autoAfterSecs: envNum("BOT_AUTO_FILL_SECS", 120),
  /** Requests one X account may make in a UTC day. */
  perAccountPerDay: Math.max(1, envNum("BOT_REQUESTS_PER_ACCOUNT_PER_DAY", 8)),
};

/** Null while the bots run; otherwise why they don't, in words a player can read. */
let offWhy: string | null = "The bots haven't started on this server.";

export function setBotsOff(why: string | null): void {
  offWhy = why;
}

export function botsOffWhy(): string | null {
  return offWhy;
}

export interface RequestRow {
  table_id: number;
  x_id: string;
  auto: number;
  status: BotRequestView["status"];
  note: string | null;
  created_at: number;
  updated_at: number;
}

export function requestOf(tableId: number): RequestRow | undefined {
  return one<RequestRow>("SELECT * FROM bot_requests WHERE table_id = ?", tableId);
}

export function openRequests(): RequestRow[] {
  return all<RequestRow>("SELECT * FROM bot_requests WHERE status IN ('queued','filling','playing') ORDER BY created_at, table_id");
}

export function botRequestView(tableId: number): BotRequestView | null {
  const r = requestOf(tableId);
  if (!r) return null;
  let position: number | null = null;
  if (r.status === "queued") {
    const ahead = one<{ n: number }>(
      "SELECT COUNT(*) AS n FROM bot_requests WHERE status = 'queued' AND (created_at < ? OR (created_at = ? AND table_id < ?))",
      r.created_at,
      r.created_at,
      r.table_id,
    );
    position = Number(ahead?.n ?? 0) + 1;
  }
  return { status: r.status, note: r.note, position, auto: r.auto === 1 };
}

export function tableBots(tableId: number): TableBots {
  return {
    enabled: offWhy === null,
    why: offWhy,
    request: botRequestView(tableId),
    autoAfterSecs: BOT_LIMITS.autoAfterSecs,
    tablesMax: BOT_LIMITS.tablesMax,
  };
}

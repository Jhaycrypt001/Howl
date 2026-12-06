// The leaderboard's wire format (GET /leaderboard), shared by the server that ranks and the page
// that shows it. Amounts are cUSDT base units as decimal strings, like every other payout field.

export const PERIODS = ["week", "day", "all"] as const;
export type Period = (typeof PERIODS)[number];

export const PERIOD_LABEL: Record<Period, string> = { week: "This week", day: "Today", all: "All time" };

/** Rows per page. */
export const PAGE_SIZE = 25;

export const isPeriod = (v: unknown): v is Period => typeof v === "string" && (PERIODS as readonly string[]).includes(v);

export interface Standing {
  rank: number;
  /** "x": an X account (one per seat, by the seat pass) · "bot": one of Howl's bots · "wallet":
   *  a wallet no single account held a pass for, ranked on its own. */
  kind: "x" | "bot" | "wallet";
  /** The X handle, or the bot's name. Null for a wallet row. */
  handle: string | null;
  name: string | null;
  avatar: string | null;
  /** Only on a wallet row: an X player's wallets are theirs to show, not the leaderboard's. */
  address: string | null;
  games: number;
  /** Games that paid back more than the stake. */
  up: number;
  /** Games dealt a wolf's card (known only after the reveal, from settle()). */
  wolf: number;
  /** Everything settle() paid this player, stakes included. */
  won: string;
  /** won minus the stakes put in: what the player is actually up, or down. Signed. */
  net: string;
  /** The largest single payout. */
  best: string;
  /** When their latest counted game ended (unix seconds). */
  last: number;
  me: boolean;
}

export interface LeaderboardReply {
  at: number;
  period: Period;
  bots: boolean;
  /** The period's start and the next reset (unix seconds, UTC); null for all time. */
  since: number | null;
  resetsAt: number | null;
  q: string | null;
  page: number;
  pages: number;
  /** Players in this view (after the bots switch and the search). */
  total: number;
  rows: Standing[];
  /** The signed-in player's own row in this period, wherever it falls; null if unranked. */
  me: Standing | null;
  totals: { players: number; games: number; paid: string };
  /** Settled tables the server hasn't read into the leaderboard yet (it catches up within a minute). */
  pending: number;
}

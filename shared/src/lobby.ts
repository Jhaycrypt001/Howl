// The lobby's shapes: what GET /tables and GET /tables/:id answer, and the rules for opening a
// table. One file so the server that writes them and the browser that reads them can't drift.
import { hasLink, normalizeBody } from "./chat.ts";
import { FILL_TIMEOUT_SECS, MAX_MOON_SECS, MIN_MOON_SECS, MOON_SECS, PHASES, SEAT_STATES } from "./rules.ts";

export type PhaseName = (typeof PHASES)[number];
export type SeatStateName = (typeof SEAT_STATES)[number];

/** One table, as the lobby lists it. Read from the keeper's cache of the chain. */
export interface LobbyTable {
  id: number;
  name: string;
  phase: PhaseName;
  moonSecs: number;
  /** Every seat needs a seat pass: one seat per X account. */
  verified: boolean;
  botsFill: boolean;
  /** Seats with a stake in them, Pending or Confirmed. */
  taken: number;
  confirmed: number;
  createdAt: number;
  /** 0 until the 15th seat confirms and the cards are dealt. */
  dealtAt: number;
  /** When Moon 3 sets. 0 until dealt. */
  nightEnd: number;
  /** After this, an unfilled table can be cancelled by anyone and every stake comes back. */
  fillsBy: number;
  /** Opened from the lobby as private: only people holding the invite code can sit. */
  private: boolean;
  /** The invite code, only ever sent to someone who already holds it. */
  code?: string;
  /** You opened it, or you hold a seat pass at it. */
  mine: boolean;
  /** Opened by the schedule as the day's Full Moon. */
  fullMoon: boolean;
  /** The Full Moon only: when its seats stop being held for people and bots fill the rest, as long
   *  as one person is sitting. 0 for any other table. */
  botsAt: number;
}

/** The daily Full Moon table, as the lobby counts down to it. */
export interface FullMoonView {
  /** "HH:MM", UTC, every day. */
  atUtc: string;
  moonSecs: number;
  /** How long after it opens the seats are held for people, before bots fill what's still empty. */
  holdSecs: number;
  /** When the next one opens, unix seconds: tomorrow's once today's has opened. */
  nextAt: number;
}

export interface TablesList {
  /** The server's clock, in unix seconds, so the browser's own clock being off doesn't matter. */
  at: number;
  /** Public tables still taking seats. */
  open: LobbyTable[];
  /** Public tables in play (Night or Revealing), to watch. */
  live: LobbyTable[];
  /** Yours, private ones included. Empty when you aren't signed in. */
  mine: LobbyTable[];
  /** How many tables the contract has opened, all time. */
  total: number;
  /** The daily Full Moon, or null when this server doesn't run one. */
  fullMoon: FullMoonView | null;
}

/** One seat, as the table screen draws it. */
export interface SeatView {
  /** 0-based, as the contract numbers them. The screen shows seat + 1. */
  seat: number;
  state: SeatStateName;
  /** Null for an empty seat. */
  player: `0x${string}` | null;
  /** The X handle behind the seat pass, when exactly one account holds a pass for that wallet
   *  here. Null for an empty seat, a bot, a table without passes, or a private table you can't see into. */
  handle: string | null;
  bot: boolean;
  /** Which Moons this seat has sealed an accusation in: bit 0 is Moon 1. Public on chain; what
   *  was accused is not. */
  sealed: number;
  /** What `settle` decided this seat is owed, in cUSDT base units (a decimal string: JSON has no
   *  bigint). "0" until the table settles, and for a seat that won nothing. */
  owed: string;
  /** `pay` has handled this seat: its winnings, or its refund at a cancelled table, have gone out. */
  paid: boolean;
}

/** What `settle` wrote, once a table is Settled. */
export interface TableResult {
  /** The wolves' seats, 0-based. */
  wolves: [number, number];
  /** The house's fee plus rounding dust, in cUSDT base units. */
  house: string;
}

export interface TableDetail {
  at: number;
  table: LobbyTable;
  seats: SeatView[];
  /** A private table you hold no code for: you can see the chain's facts, not who is sitting. */
  locked: boolean;
  /** The wallet your X account holds a seat pass for here, if any. */
  passFor: `0x${string}` | null;
  /** Settled tables only. */
  result: TableResult | null;
  /** Whether bots can come to this table, and how far along they are. */
  bots: TableBots;
}

/** Bots coming to one table (Stage 6). */
export interface BotRequestView {
  /** queued: waiting for a free bot slot. filling: bots are staking. playing: bots are in the game.
   *  done: the table finished. failed: the bots couldn't sit (see note). */
  status: "queued" | "filling" | "playing" | "done" | "failed";
  /** Plain words for the player: why it failed, or what is happening. */
  note: string | null;
  /** Place in the queue, from 1, while queued. */
  position: number | null;
  /** True when the server called them because the table sat still; false when a player asked. */
  auto: boolean;
}

export interface TableBots {
  /** False when this server isn't running bots at all. `why` says why. */
  enabled: boolean;
  why: string | null;
  request: BotRequestView | null;
  /** A bots-welcome table that has a player and gains nobody for this long gets bots on its own. */
  autoAfterSecs: number;
  /** How many tables the bots can play at once, across the whole server. */
  tablesMax: number;
}

export interface CreatedTableReply {
  id: number;
  name: string;
  txHash: `0x${string}`;
  private: boolean;
  code?: string;
}

/** The Moon lengths the Create dialog offers. Any whole number of seconds in range works on chain. */
export const MOON_PRESETS: readonly { secs: number; label: string; note: string }[] = [
  { secs: MOON_SECS.demo, label: "Quick", note: "1.5 min a Moon. The hard mode: three Moons in under five minutes" },
  { secs: MOON_SECS.short, label: "Short", note: "10 min a Moon" },
  { secs: MOON_SECS.normal, label: "Normal", note: "15 min a Moon" },
  { secs: MOON_SECS.long, label: "Long", note: "20 min a Moon" },
];

/** How a table name is written onto the chain: the normalised text, at most 32 bytes. */
export const NAME_MAX_BYTES = 32;

/** A table name, cleaned, or the reason it can't be one. Names are public and on chain for ever,
 *  so the same rules as chat apply: no links, no invisible characters. */
export function checkTableName(raw: string): { ok: true; name: string } | { ok: false; why: string } {
  const name = normalizeBody(raw);
  if (!name) return { ok: false, why: "Give the table a name." };
  // Control characters survive normalizeBody (it only folds whitespace and strips bidi tricks).
  if (/\p{Cc}/u.test(name)) return { ok: false, why: "That name has a character a table name can't hold." };
  const bytes = new TextEncoder().encode(name).length;
  if (bytes > NAME_MAX_BYTES) return { ok: false, why: `That name is ${bytes} bytes; it has to fit in ${NAME_MAX_BYTES}.` };
  if (hasLink(name)) return { ok: false, why: "A table name can't hold a link." };
  return { ok: true, name };
}

export const validMoonSecs = (n: unknown): n is number =>
  typeof n === "number" && Number.isInteger(n) && n >= MIN_MOON_SECS && n <= MAX_MOON_SECS;

/** Invite codes: 10 characters from an alphabet without lookalikes (no 0/o, 1/l/i). */
export const INVITE_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";
export const INVITE_LENGTH = 10;
export const isInviteCode = (s: string): boolean => new RegExp(`^[${INVITE_ALPHABET}]{${INVITE_LENGTH}}$`).test(s);

export const fillsBy = (createdAt: number): number => createdAt + FILL_TIMEOUT_SECS;

/** "15 min", "1.5 min", "45 s": how long one Moon lasts, for a list column. */
export function moonLength(secs: number): string {
  if (secs < 60) return `${secs} s`;
  const min = secs / 60;
  return `${Number.isInteger(min) ? min : min.toFixed(1)} min`;
}

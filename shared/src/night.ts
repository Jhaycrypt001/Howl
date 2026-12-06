// The square at Night, live: what the browser and the server agree on about who is standing where.
//
// A seated browser joins its table's night room (server/src/night) and proves its seat, then says
// where its figure is. The room tells everyone where every seat that's up is standing, bots included,
// and decides from where people stand who was near enough to hear what (EAR).
import { SEATS } from "./rules.ts";

/** How often the room says where everyone is, in ms. */
export const NIGHT_TICK_MS = 200;
/** How often a browser says where it is while up, and while sitting (to say it's still there). */
export const NIGHT_SEND_MS = 200;
export const NIGHT_KEEP_MS = 2_000;
/** A browser the room hasn't heard from in this long has gone: its figure goes back to its log. */
export const NIGHT_QUIET_MS = 10_000;

/** How far a voice carries at Night, in metres. The square is 80 m across: from your log you hear the
 *  ring and the fire; from your door you hear your neighbours and nobody at the fire. */
export const EAR = 20;
/** Bit 15 of a line's `heard` mask: someone at the fire, so a spectator watching the fire hears it. */
export const FIRE_BIT = 1 << 15;
/** A seat's bit in a line's `heard` mask. */
export const seatBit = (seat: number): number => 1 << seat;
/** Every seat's bit, without the fire. A line with fewer than these was a whisper. */
export const ALL_SEATS = (1 << SEATS) - 1;
/** Every seat and the fire: what a line said before or after the Night was heard by. */
export const HEARD_ALL = ALL_SEATS + FIRE_BIT;
/** A line not every seat heard. */
export const isWhisper = (heard: number): boolean => (heard & ALL_SEATS) !== ALL_SEATS;
/** Whether a listener heard a line: a seat by its own bit, a spectator only what was said at the fire. */
export const hears = (seat: number | null, heard: number): boolean =>
  seat === null ? (heard & FIRE_BIT) !== 0 : (heard & seatBit(seat)) !== 0;
/** How many seats heard a line. */
export const heardCount = (heard: number): number => {
  let n = 0;
  for (let s = 0; s < SEATS; s++) if (heard & seatBit(s)) n++;
  return n;
};

/** What a seat's wallet, or its chat key, signs to say "this socket is me" when it has no X login
 *  to show. Plain text, so any wallet can sign it; dated, so an old one can't be replayed. */
export const nightProof = (tableId: number, at: number): string =>
  `Howl: this browser is walking for my seat at table ${tableId}.\n${at}`;
/** How old a proof may be, in seconds, either way: generous, as a laptop clock can be minutes out. */
export const NIGHT_PROOF_SECS = 300;

// 5b.5 You hear only who's near you.
//
// At Night a line in the chat carries EAR metres from where its speaker stands, and no further. When
// the relay takes a line it works out, from where everyone is standing in the night room, which seats
// were near enough to hear it, and stores that as the line's `heard` mask: one bit a seat, and FIRE_BIT
// if it was said near the fire. From then on the line goes only to sockets that have proved a seat
// whose bit is set, and to spectators only if it was said at the fire. That holds for the live
// broadcast and for catching up on history.
//
// When the Night ends every line is shown to everyone, and a line some seats never heard is marked as
// a whisper.
//
// This module knows nothing about the night room or how a seat is proved: the night room tells it
// where a seat is standing (setWhereFor) and which seat a socket proved (setListening). That keeps it
// free of import cycles, and gives the tests a seam.
import { EAR, FIRE_BIT, HEARD_ALL, hears, seatBit } from "@howl/shared/night.ts";
import { SEATS } from "@howl/shared/rules.ts";
import { around, RING } from "@howl/shared/square.ts";
import { sendTo, watchers, type Client } from "./index.ts";

type Where = (tableId: number, seat: number) => { x: number; z: number };

/** Until the night room says otherwise, everyone is on their log. */
let whereFor: Where = (_tableId, seat) => {
  const [x, z] = around(seat, RING);
  return { x, z };
};

/** Set by the night room, so a line knows where everyone stood when it was said. */
export function setWhereFor(fn: Where): void {
  whereFor = fn;
}

/** Which seats, and whether the fire, were near enough to hear a seat speak just now. */
export function heardMask(tableId: number, speaker: number): number {
  const me = whereFor(tableId, speaker);
  let mask = seatBit(speaker);
  for (let s = 0; s < SEATS; s++) {
    if (s === speaker) continue;
    const p = whereFor(tableId, s);
    if (Math.hypot(p.x - me.x, p.z - me.z) <= EAR) mask |= seatBit(s);
  }
  if (Math.hypot(me.x, me.z) <= EAR) mask |= FIRE_BIT;
  return mask;
}

/* --- which seat a socket listens as ------------------------------------------------------------- */

const listening = new WeakMap<Client, { tableId: number; seat: number | null }>();

/** The night room proved (or failed to prove) a seat for this chat socket at this table. */
export function setListening(c: Client, tableId: number, seat: number | null): void {
  listening.set(c, { tableId, seat });
}

/** The seat a socket hears as at a table: the one it proved by `hear`, or by speaking or taking a
 *  chat key there (both carry the seat's signature). Null is a spectator. */
export function listenerSeat(c: Client, tableId: number): number | null {
  const l = listening.get(c);
  if (l && l.tableId === tableId && l.seat !== null) return l.seat;
  return c.tableId === tableId ? c.seat : null;
}

/** A line to everyone watching its table who heard it. */
export function deliver(line: { tableId: number; heard: number }): void {
  for (const c of watchers(line.tableId)) {
    if (line.heard === HEARD_ALL || hears(listenerSeat(c, line.tableId), line.heard)) sendTo(c, "chat", line);
  }
}

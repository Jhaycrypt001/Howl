// Scheduled tables: "Nightly Blood Moon, 20:00 UTC".
//
// A fifteen-seat game needs fifteen people in the same half hour. A lobby of permanently open
// tables each holding three players is how that fails -- nobody waits at a table that might never
// fill. A table that opens at a time everyone knows gives them a reason to turn up together, which
// is the whole purpose of this file.
//
// The rule is one table per schedule entry per UTC day. `last_run` holds the day it last opened
// one, so a restart, a double tick or a clock that jumps cannot open two.
import type { FullMoonView } from "@howl/shared/lobby.ts";
import { MAX_MOON_SECS, MIN_MOON_SECS, MOON_SECS } from "@howl/shared/rules.ts";
import { all, now, run, tx } from "../db.ts";
import { msgOf } from "../chain.ts";
import { log } from "../log.ts";
import { createTable } from "./tables.ts";

const logs = log.child("keeper:schedule");

export interface ScheduleRow {
  id: number;
  name: string;
  /** "HH:MM", UTC. A fixed UTC time, not a local one: players are in every timezone, and a
   *  schedule that drifts with daylight saving would move the game twice a year for half of them. */
  at_utc: string;
  moon_secs: number;
  verified: number;
  bots_fill: number;
  enabled: number;
  last_run: string | null;
}

/** "2026-11-26" for a unix time, UTC. The day key `last_run` holds. */
export function utcDayOf(at: number): string {
  return new Date(at * 1000).toISOString().slice(0, 10);
}

/** Minutes since midnight UTC for a "HH:MM", or null if it isn't one. */
export function minutesOf(hhmm: string): number | null {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(hhmm.trim());
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

/** Adds a schedule entry. Refuses anything the chain would reject later, now, while a human is
 *  watching -- a bad moon length discovered at 20:00 UTC is a missed game. */
export function addSchedule(entry: {
  name: string;
  atUtc: string;
  moonSecs: number;
  verified?: boolean;
  botsFill?: boolean;
}): ScheduleRow {
  if (minutesOf(entry.atUtc) === null) {
    throw new Error(`"${entry.atUtc}" isn't a time of day. Use HH:MM in UTC, for example 20:00.`);
  }
  if (!Number.isInteger(entry.moonSecs) || entry.moonSecs < MIN_MOON_SECS || entry.moonSecs > MAX_MOON_SECS) {
    throw new Error(`moonSecs must be ${MIN_MOON_SECS}–${MAX_MOON_SECS}, got ${entry.moonSecs}.`);
  }
  // Checked here so a 33-byte name fails at the desk rather than at the table.
  const bytes = new TextEncoder().encode(entry.name).length;
  if (!bytes || bytes > 32) throw new Error(`A table name must be 1–32 bytes of UTF-8; "${entry.name}" is ${bytes}.`);

  const r = run(
    "INSERT INTO schedule (name, at_utc, moon_secs, verified, bots_fill, enabled) VALUES (?,?,?,?,?,1)",
    entry.name,
    entry.atUtc.trim(),
    entry.moonSecs,
    entry.verified === false ? 0 : 1,
    entry.botsFill ? 1 : 0,
  );
  const row = list().find((s) => s.id === Number(r.lastInsertRowid));
  if (!row) throw new Error("the schedule entry vanished immediately after being written");
  logs.info("schedule added", { id: row.id, name: row.name, at: row.at_utc, moonSecs: row.moon_secs });
  return row;
}

export function list(): ScheduleRow[] {
  return all<ScheduleRow>("SELECT * FROM schedule ORDER BY at_utc, id");
}

export function setEnabled(id: number, enabled: boolean): void {
  run("UPDATE schedule SET enabled = ? WHERE id = ?", enabled ? 1 : 0, id);
}

/** How late an entry may still open its table.
 *
 *  Without a window, a keeper that was down all day would come up and open every missed table at
 *  once. With it, a game missed by more than half an hour is simply missed: players who turned up
 *  at 20:00 have gone by 21:30, and an empty table that nobody is waiting at just has to be
 *  cancelled 24 hours later. */
export const GRACE_MINS = 30;

/** The entries due right now and not yet opened today. */
export function due(at: number): ScheduleRow[] {
  const day = utcDayOf(at);
  const d = new Date(at * 1000);
  const minsNow = d.getUTCHours() * 60 + d.getUTCMinutes();
  return list().filter((s) => {
    if (!s.enabled) return false;
    if (s.last_run === day) return false; // already opened today
    const mins = minutesOf(s.at_utc);
    if (mins === null) return false;
    return minsNow >= mins && minsNow - mins <= GRACE_MINS;
  });
}

/** Claims an entry for today, inside a transaction, returning false if it was already claimed.
 *
 *  The `WHERE last_run IS NOT ?` is what makes the UPDATE itself the race winner: two ticks
 *  overlapping cannot both claim the same entry, so they cannot both open a table. Claiming BEFORE
 *  sending means a crash mid-send loses that day's table rather than opening two -- the right way
 *  round, because a duplicate table splits the players it was meant to gather. */
function claim(id: number, day: string): boolean {
  return tx(() => {
    const r = run("UPDATE schedule SET last_run = ? WHERE id = ? AND (last_run IS NULL OR last_run != ?)", day, id, day);
    return r.changes === 1;
  });
}

/** Un-claims an entry whose table never opened, so the next tick inside the window may retry. */
function release(id: number, day: string): void {
  run("UPDATE schedule SET last_run = NULL WHERE id = ? AND last_run = ?", id, day);
}

/** Opens whatever the schedule says is due. Returns the ids of the tables it created. */
export async function openDue(at: number): Promise<number[]> {
  const entries = due(at);
  if (!entries.length) return [];
  const day = utcDayOf(at);
  const made: number[] = [];

  for (const s of entries) {
    if (!claim(s.id, day)) continue;
    try {
      const { id, txHash, gasUsed } = await createTable({
        name: s.name,
        moonSecs: s.moon_secs,
        verified: s.verified === 1,
        botsFill: s.bots_fill === 1,
      });
      run("UPDATE tables SET scheduled = 1 WHERE id = ?", id);
      made.push(id);
      logs.info("scheduled table opened", { schedule: s.id, table: id, name: s.name, at: s.at_utc, gasUsed, tx: txHash });
    } catch (e) {
      // Give the slot back: an RPC hiccup at 20:00 shouldn't cost the whole evening, and the
      // window means this can only be retried for the next GRACE_MINS minutes.
      release(s.id, day);
      logs.error("could not open the scheduled table", { schedule: s.id, name: s.name, err: msgOf(e) });
    }
  }
  return made;
}

/* ========================================================================================
 * The Full Moon: one big table, every day, at the same time
 * ======================================================================================== */

/** The daily table. FULL_MOON_UTC moves it ("off" switches it off); FULL_MOON_HOLD_SECS is how long
 *  the seats are held for people before the bots fill whatever is still empty. */
export const FULL_MOON = (() => {
  const at = (process.env.FULL_MOON_UTC ?? "20:00").trim();
  const num = (name: string, fallback: number, lo: number, hi: number) => {
    const v = Number(process.env[name]?.trim());
    return Number.isInteger(v) && v >= lo && v <= hi ? v : fallback;
  };
  return {
    name: "Full Moon",
    on: at.toLowerCase() !== "off" && minutesOf(at) !== null,
    atUtc: minutesOf(at) !== null ? at : "20:00",
    moonSecs: num("FULL_MOON_MOON_SECS", MOON_SECS.short, MIN_MOON_SECS, MAX_MOON_SECS),
    holdSecs: num("FULL_MOON_HOLD_SECS", 15 * 60, 0, 6 * 60 * 60),
  };
})();

/** The Full Moon's schedule row, once the keeper has made sure it exists. Null while the keeper
 *  isn't running: a countdown to a table nothing will open is a promise the lobby can't keep. */
let fullMoonId: number | null = null;

/** Makes sure the Full Moon is on the schedule at the configured time. Run when the keeper starts. */
export function ensureFullMoon(): void {
  const row = list().find((s) => s.name === FULL_MOON.name);
  if (!FULL_MOON.on) {
    if (row?.enabled) setEnabled(row.id, false);
    fullMoonId = null;
    return;
  }
  if (!row) {
    fullMoonId = addSchedule({ name: FULL_MOON.name, atUtc: FULL_MOON.atUtc, moonSecs: FULL_MOON.moonSecs, verified: true, botsFill: true }).id;
    return;
  }
  if (row.at_utc !== FULL_MOON.atUtc || row.moon_secs !== FULL_MOON.moonSecs || !row.enabled || !row.bots_fill) {
    run("UPDATE schedule SET at_utc = ?, moon_secs = ?, enabled = 1, bots_fill = 1, verified = 1 WHERE id = ?", FULL_MOON.atUtc, FULL_MOON.moonSecs, row.id);
    logs.info("Full Moon schedule updated", { at: FULL_MOON.atUtc, moonSecs: FULL_MOON.moonSecs });
  }
  fullMoonId = row.id;
}

/** When the next Full Moon opens, in unix seconds: today's slot, or tomorrow's once today's has
 *  opened or its window has closed. */
function nextOpen(s: ScheduleRow, at: number): number {
  const dayStart = Math.floor(at / 86_400) * 86_400;
  const slot = dayStart + (minutesOf(s.at_utc) as number) * 60;
  const gone = s.last_run === utcDayOf(at) || at > slot + GRACE_MINS * 60;
  return gone ? slot + 86_400 : slot;
}

/** The lobby's Full Moon line, or null when there is no Full Moon on this server. */
export function fullMoonView(at = now()): FullMoonView | null {
  if (fullMoonId === null) return null;
  const s = list().find((r) => r.id === fullMoonId);
  if (!s || !s.enabled || minutesOf(s.at_utc) === null) return null;
  return { atUtc: s.at_utc, moonSecs: s.moon_secs, holdSecs: FULL_MOON.holdSecs, nextAt: nextOpen(s, at) };
}

/** The next time each enabled entry will open a table, for the lobby's "next game" line. */
export function nextRuns(at = now()): { name: string; atUtc: string; inSecs: number }[] {
  const d = new Date(at * 1000);
  const minsNow = d.getUTCHours() * 60 + d.getUTCMinutes();
  const day = utcDayOf(at);
  return list()
    .filter((s) => s.enabled && minutesOf(s.at_utc) !== null)
    .map((s) => {
      const mins = minutesOf(s.at_utc) as number;
      // Today's slot is gone if it has already run or the window has closed.
      const goneToday = s.last_run === day || minsNow - mins > GRACE_MINS;
      const delta = goneToday ? mins + 24 * 60 - minsNow : mins - minsNow;
      return { name: s.name, atUtc: s.at_utc, inSecs: Math.max(delta, 0) * 60 - d.getUTCSeconds() };
    })
    .sort((a, b) => a.inSecs - b.inSecs);
}

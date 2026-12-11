// The square at Night, live: where everyone who is up off their log is standing.
//
// A seated player's browser joins its table's night room and proves its seat, either by the X login
// the socket opened with (the seat pass that login holds, checked against the chain) or by a
// signature over nightProof() from the seat's wallet or its chat key. From then on it says where its
// figure is: a few times a second while it's up, every 2 s while it sits. Every 200 ms the room tells
// everyone in it, seated or watching, where every seat that's up is standing. A socket can only ever
// move the seat it proved, and no faster than a person runs.
//
// The bots walk too. The server walks them round the same square the browser draws, with the same
// walls (shared/square.ts): now and then a bot gets up to read its card at its door, to stand in
// front of whoever it suspects, to warm its hands at the fire or look at the well or the board, and
// then it comes back and sits down. At most a few are up at once, and only while someone is in the
// room to see it: a room nobody is in costs nothing.
//
// The hearing rule asks positionOf() who stood near enough to hear a line (relay/hear.ts), and a chat socket
// proves its seat the same way a walking one does ("hear"), so it is sent the lines its seat heard.
import { recoverMessageAddress, type Hex } from "viem";
import { moonAt } from "@howl/shared/clock.ts";
import { NIGHT_KEEP_MS, NIGHT_PROOF_SECS, NIGHT_QUIET_MS, NIGHT_TICK_MS, nightProof } from "@howl/shared/night.ts";
import { MOONS, SEATS } from "@howl/shared/rules.ts";
import { around, BOARD, COTTAGE_AT, doorstep, facingIn, pushOut, RING, SQUARE_BOUND, SQUARE_SOLIDS, STAND, WELL } from "@howl/shared/square.ts";
import { now, one } from "../db.ts";
import { msgOf } from "../chain.ts";
import { log } from "../log.ts";
import { seatOf, speakerFor } from "../relay/chat.ts";
import { socketSession } from "../relay/handlers.ts";
import { setListening, setWhereFor } from "../relay/hear.ts";
import { onClose, onMessage, sendTo, type Client } from "../relay/index.ts";

const logn = log.child("night");

/** Positions faster than this from one browser are dropped (it sends every 200 ms). */
const MIN_POS_MS = 120;
/** A seat that sat down this recently is still sent, so every browser sees it reach its log. */
const FRESH_MS = 2_000;
/** Nobody runs faster than this, in m/s: a claimed jump further than this allows is cut short. */
const MAX_SPEED = 8.5;
/** How fast a bot strolls, in m/s. */
const BOT_WALK = 2.1;
/** A bot's body, for the walls. A little thinner than the browser's, so the two never argue. */
const BOT_BODY = 0.3;
/** At most this many bots up at once at a table. */
const BOTS_UP = 4;
/** Bots head home this many seconds before the last Moon sets, so they are seated when the Night ends:
 *  a walk back from the far side of the square takes about twenty. */
const HOMEWARD_SECS = 30;
/** A table the bot driver hasn't mentioned in this long has no bots walking any more. */
const FEED_STALE_MS = 60_000;

let quietMs = NIGHT_QUIET_MS;

type P = [number, number];

export interface Pos {
  x: number;
  z: number;
  yaw: number;
  /** 1 on the log, 0 standing. */
  sit: number;
  /** When it last moved, in ms. */
  movedAt: number;
  /** When it was last placed, in ms. */
  at: number;
}

/** One part of a bot's errand. A walk finds its way, and a linger starts its clock, when it begins:
 *  from wherever the bot actually is by then. */
type Leg =
  | { kind: "rise" }
  | { kind: "walk"; to: P; path: P[] | null; since: number; from: P }
  | { kind: "linger"; secs: number; until: number | null; face: P }
  | { kind: "sit" };

interface BotWalker {
  seat: number;
  legs: Leg[];
  /** On its way back to its log because the Moon is setting: nothing new until it's there. */
  homing: boolean;
  /** When it next thinks about getting up, in ms. */
  nextAt: number;
  /** Went to read its card this Night. */
  read: boolean;
}

interface Member {
  c: Client;
  room: Room;
  /** The seat this socket proved, or null: it watches. */
  seat: number | null;
  posAt: number;
  heardAt: number;
}

/** What the bot driver says about a table, every few seconds while it plays there. */
export interface BotFeed {
  phase: string;
  dealtAt: number;
  moonSecs: number;
  /** seat -> bot number. */
  bots: ReadonlyMap<number, number>;
  /** Whom the bot at a seat suspects, if anyone. */
  suspect: (seat: number) => number | null;
}

interface Room {
  tableId: number;
  members: Map<Client, Member>;
  seats: Map<number, Pos>;
  bots: Map<number, BotWalker>;
  feed: BotFeed | null;
  fedAt: number;
  steppedAt: number;
}

const rooms = new Map<number, Room>();
const bySocket = new Map<Client, Member>();
let timer: ReturnType<typeof setInterval> | null = null;

const r2 = (v: number): number => Math.round(v * 100) / 100;
const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const clamp = (v: number, a: number, b: number): number => (v < a ? a : v > b ? b : v);
const wrap = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a));
const rand = (a: number, b: number): number => a + Math.random() * (b - a);
const polar = (r: number, a: number): P => [Math.sin(a) * r, Math.cos(a) * r];
const angleOf = (x: number, z: number): number => Math.atan2(x, z);
/** Where a seat's figure stands while it gets up or sits down: `out` metres in front of its log. */
const front = (seat: number, out: number): P => around(seat, RING - out);

function homePos(seat: number, t: number): Pos {
  const [x, z] = around(seat, RING);
  return { x: r2(x), z: r2(z), yaw: r2(wrap(facingIn(seat))), sit: 1, movedAt: 0, at: t };
}

function roomOf(tableId: number): Room {
  let r = rooms.get(tableId);
  if (!r) {
    r = { tableId, members: new Map(), seats: new Map(), bots: new Map(), feed: null, fedAt: 0, steppedAt: Date.now() };
    rooms.set(tableId, r);
  }
  return r;
}

function dropIfIdle(r: Room): void {
  if (!r.members.size && (!r.feed || Date.now() - r.fedAt > FEED_STALE_MS)) rooms.delete(r.tableId);
}

function startTimer(): void {
  if (timer) return;
  timer = setInterval(tick, NIGHT_TICK_MS);
  timer.unref?.();
}

function leave(m: Member): void {
  bySocket.delete(m.c);
  m.room.members.delete(m.c);
  // its figure goes back to its log, unless another tab of the same seat is still here
  if (m.seat !== null && ![...m.room.members.values()].some((o) => o.seat === m.seat) && !m.room.bots.has(m.seat)) {
    m.room.seats.delete(m.seat);
  }
  dropIfIdle(m.room);
  if (![...rooms.values()].some((r) => r.members.size) && timer) {
    clearInterval(timer);
    timer = null;
  }
}

/** The seam for the quiet timeout, so a test needn't sit through ten real seconds. Null puts it back. */
export function setQuietForTests(ms: number | null): void {
  quietMs = ms ?? NIGHT_QUIET_MS;
}

/* --- proving a seat ------------------------------------------------------------------------------ */

type Proof = { seat: number; how: "x" | "signature" } | { seat: null; how: null; why: string };

async function proveSeat(c: Client, tableId: number, data: Record<string, unknown>): Promise<Proof> {
  let why = "no_proof";
  const s = socketSession(c);
  if (s) {
    const row = one<{ player: string }>("SELECT player FROM seat_passes WHERE table_id = ? AND x_id = ? AND revoked = 0", tableId, s.xId);
    if (row) {
      try {
        const at = await seatOf(tableId, row.player as Hex);
        if (at.seated) return { seat: at.seat, how: "x" };
        why = "not_seated";
      } catch (e) {
        why = "chain";
        logn.warn("seat check failed", { table: tableId, err: msgOf(e) });
      }
    }
  }
  const at = Number(data.at);
  const sigs = Array.isArray(data.sigs) ? data.sigs.slice(0, 3) : [];
  if (sigs.length && Number.isInteger(at)) {
    if (Math.abs(now() - at) > NIGHT_PROOF_SECS) return { seat: null, how: null, why: "bad_clock" };
    for (const sig of sigs) {
      if (typeof sig !== "string" || !/^0x[0-9a-fA-F]{130}$/.test(sig)) continue;
      try {
        const signer = await recoverMessageAddress({ message: nightProof(tableId, at), signature: sig as Hex });
        const sp = await speakerFor(tableId, signer);
        if (sp) return { seat: sp.seat, how: "signature" };
        why = "not_seated";
      } catch (e) {
        why = "chain";
        logn.warn("seat proof failed", { table: tableId, err: msgOf(e) });
      }
    }
  }
  return { seat: null, how: null, why };
}

/* --- a person's figure --------------------------------------------------------------------------- */

/** Puts a seat where its browser says it is: on its log if it says it's sitting, otherwise where it
 *  says, cut short if it got there faster than anyone runs, and never outside the square. */
function placePerson(r: Room, seat: number, x: number, z: number, yaw: number, sit: number, t: number): void {
  const was = r.seats.get(seat) ?? homePos(seat, t);
  let p: Pos;
  const s = clamp(sit, 0, 1);
  if (s >= 1) p = homePos(seat, t);
  else {
    const dt = clamp((t - was.at) / 1000, 0.1, 2);
    const max = MAX_SPEED * dt + 0.5;
    let dx = x - was.x;
    let dz = z - was.z;
    const d = Math.hypot(dx, dz);
    if (d > max) {
      dx *= max / d;
      dz *= max / d;
    }
    let nx = was.x + dx;
    let nz = was.z + dz;
    const out = Math.hypot(nx, nz);
    if (out > SQUARE_BOUND) {
      nx *= SQUARE_BOUND / out;
      nz *= SQUARE_BOUND / out;
    }
    p = { x: r2(nx), z: r2(nz), yaw: r2(wrap(yaw)), sit: r2(s), movedAt: was.movedAt, at: t };
  }
  if (Math.abs(p.x - was.x) > 0.01 || Math.abs(p.z - was.z) > 0.01 || p.sit !== was.sit || Math.abs(p.yaw - was.yaw) > 0.05) p.movedAt = t;
  r.seats.set(seat, p);
}

/* --- the bots' feet ------------------------------------------------------------------------------ */

/** Inside the ring of logs: paths there run round at IN_R, clear of the hearth. */
const INSIDE = RING - 0.5;
const IN_R = 7.4;
/** Outside it: paths run round at OUT_R, clear of the logs and short of the well and the board. */
const OUT_R = 13;
/** Through a gap between two logs: from here inside to here outside. */
const GAP_IN = 7.8;
const GAP_OUT = 10.4;
const STEP = (2 * Math.PI) / SEATS;

/** Points along a circle of radius r from angle a0 to a1 the short way round, no more than `most`
 *  radians apart, so the straight line between two of them stays well clear of what's inside. */
function arc(r: number, a0: number, a1: number, most: number): P[] {
  const d = wrap(a1 - a0);
  const n = Math.max(1, Math.ceil(Math.abs(d) / most));
  return Array.from({ length: n }, (_, k) => polar(r, a0 + (d * (k + 1)) / n));
}

/** Of the two gaps either side of angle a, the one nearer angle `toward`. Gaps sit halfway between
 *  two seats' logs. */
function gapBeside(a: number, toward: number): number {
  const k = Math.floor(a / STEP - 0.5);
  const g0 = (k + 0.5) * STEP;
  const g1 = g0 + STEP;
  return Math.abs(wrap(toward - g0)) <= Math.abs(wrap(toward - g1)) ? g0 : g1;
}

/** Outside the ring, from a to b: in (or out) to the walkway, round it, then out to b. */
function outside(a: P, b: P): P[] {
  const aa = angleOf(...a);
  const ba = angleOf(...b);
  if (Math.abs(wrap(ba - aa)) < 0.35) return [b];
  return [polar(OUT_R, aa), ...arc(OUT_R, aa, ba, 0.45), b];
}

/** The tall things out past the logs that a straight way could run into: the well, the tree, and the
 *  notice board (as the circle round it). Cottages aren't here: every door faces the fire. */
const TALL = SQUARE_SOLIDS.flatMap((s) =>
  s.low ? [] : s.kind === "circle" ? [{ x: s.x, z: s.z, r: s.r }] : s.w < 3 ? [{ x: s.x, z: s.z, r: Math.hypot(s.w, s.d) / 2 }] : [],
);
const CLEAR = 0.55;

/** From a to b, stepping round anything tall in the way on the side the way already leans to. */
function detour(a: P, b: P, depth = 0): P[] {
  const dx = b[0] - a[0];
  const dz = b[1] - a[1];
  const len2 = dx * dx + dz * dz;
  if (len2 < 1e-6 || depth > 3) return [b];
  for (const o of TALL) {
    const u = clamp(((o.x - a[0]) * dx + (o.z - a[1]) * dz) / len2, 0, 1);
    const cx = a[0] + dx * u;
    const cz = a[1] + dz * u;
    const d = Math.hypot(cx - o.x, cz - o.z);
    if (d >= o.r + CLEAR) continue;
    const len = Math.sqrt(len2);
    const [sx, sz] = d > 1e-3 ? [(cx - o.x) / d, (cz - o.z) / d] : [-dz / len, dx / len];
    const side: P = [o.x + sx * (o.r + CLEAR + 0.45), o.z + sz * (o.r + CLEAR + 0.45)];
    return [...detour(a, side, depth + 1), ...detour(side, b, depth + 1)];
  }
  return [b];
}

/** A way from one point in the square to another that doesn't walk into the hearth, step over a log
 *  or into the well: round inside the ring, or out through a gap and round outside it. */
export function route(from: P, to: P): P[] {
  const out: P[] = [];
  let a = from;
  for (const b of plan(from, to)) {
    out.push(...detour(a, b));
    a = b;
  }
  return out;
}

function plan(from: P, to: P): P[] {
  const fin = Math.hypot(...from) < INSIDE;
  const tin = Math.hypot(...to) < INSIDE;
  const fa = angleOf(...from);
  const ta = angleOf(...to);
  if (fin && tin) return [...arc(IN_R, fa, ta, 0.9), to];
  if (fin) {
    const g = gapBeside(fa, ta);
    return [polar(GAP_IN, g), polar(GAP_OUT, g), ...outside(polar(GAP_OUT, g), to)];
  }
  if (tin) {
    const g = gapBeside(ta, fa);
    return [...outside(from, polar(GAP_OUT, g)), polar(GAP_IN, g), ...arc(IN_R, g, ta, 0.9), to];
  }
  return outside(from, to);
}

/** Somewhere for a bot to go, and what to look at once there. */
function errand(r: Room, b: BotWalker, moon: number): { to: P; face: P; secs: number } {
  const seat = b.seat;
  // in the first minutes everyone goes to read their card at their door: so do the bots, mostly
  if (moon <= 1 && !b.read) {
    b.read = true;
    if (Math.random() < 0.8) {
      const d = doorstep(seat, 1.0);
      const c = COTTAGE_AT[seat] as (typeof COTTAGE_AT)[number];
      return { to: [d.x, d.z], face: [c.x, c.z], secs: rand(3, 6) };
    }
  }
  const roll = Math.random();
  const sus = r.feed?.suspect(seat) ?? null;
  if (roll < 0.5) {
    // stand in front of someone: whom it suspects, or now and then someone else, to keep you guessing
    let who = sus !== null && Math.random() < 0.75 ? sus : Math.floor(Math.random() * SEATS);
    if (who === seat) who = (seat + 1 + Math.floor(Math.random() * (SEATS - 1))) % SEATS;
    const them = r.seats.get(who);
    if (them && them.sit < 1) {
      // they're up: go and stand a step nearer the fire than they are
      const d = Math.hypot(them.x, them.z);
      return { to: polar(Math.max(2.8, d - 1.4), angleOf(them.x, them.z)), face: [them.x, them.z], secs: rand(4, 7) };
    }
    return { to: front(who, 1.5), face: around(who, RING), secs: rand(5, 9) };
  }
  if (roll < 0.7) return { to: polar(rand(3.4, 4.4), rand(0, Math.PI * 2)), face: [0, 0], secs: rand(6, 10) };
  if (roll < 0.85) {
    const a = angleOf(WELL.x, WELL.z);
    return { to: polar(20 - 2.3, a + rand(-0.06, 0.06)), face: [WELL.x, WELL.z], secs: rand(4, 7) };
  }
  const a = angleOf(BOARD.x, BOARD.z);
  return { to: polar(19.5 - 1.7, a + rand(-0.04, 0.04)), face: [BOARD.x, BOARD.z], secs: rand(5, 9) };
}

const walkTo = (to: P): Leg => ({ kind: "walk", to, path: null, since: 0, from: to });

/** Straight home: to the spot in front of its log, then down onto it. Halfway up, just down again. */
function homeward(b: BotWalker, p: Pos): Leg[] {
  return p.sit > 0 ? [{ kind: "sit" }] : [walkTo(front(b.seat, STAND)), { kind: "sit" }];
}

/** One step of one bot's errand. */
function stepBot(b: BotWalker, p: Pos, dt: number, t: number): void {
  const leg = b.legs[0];
  if (!leg) return;
  const turnTo = (want: number, rate: number) => {
    p.yaw = wrap(p.yaw + wrap(want - p.yaw) * Math.min(1, dt * rate));
  };
  if (leg.kind === "rise") {
    p.sit = Math.max(0, p.sit - dt * 2.5);
    [p.x, p.z] = front(b.seat, STAND * (1 - p.sit));
    p.yaw = wrap(facingIn(b.seat));
    if (p.sit <= 0) b.legs.shift();
    return;
  }
  if (leg.kind === "sit") {
    const want = wrap(facingIn(b.seat));
    if (p.sit <= 0) {
      turnTo(want, 6);
      if (Math.abs(wrap(want - p.yaw)) > 0.12) return;
    }
    p.sit = Math.min(1, p.sit + dt / 0.8);
    [p.x, p.z] = front(b.seat, STAND * (1 - p.sit));
    if (p.sit >= 1) {
      Object.assign(p, homePos(b.seat, t));
      b.legs.shift();
    }
    return;
  }
  if (leg.kind === "linger") {
    leg.until ??= t + leg.secs * 1000;
    turnTo(angleOf(leg.face[0] - p.x, leg.face[1] - p.z), 5);
    if (t >= leg.until) b.legs.shift();
    return;
  }
  // walking: the way is found from wherever the bot is when it sets off
  if (!leg.path) {
    leg.path = route([p.x, p.z], leg.to);
    leg.since = t;
    leg.from = [p.x, p.z];
  }
  let left = BOT_WALK * dt;
  while (left > 0 && leg.path.length) {
    const [tx, tz] = leg.path[0] as P;
    const dx = tx - p.x;
    const dz = tz - p.z;
    const d = Math.hypot(dx, dz);
    if (d < 0.3) {
      leg.path.shift();
      continue;
    }
    turnTo(angleOf(dx, dz), 8);
    const step = Math.min(left, d, 0.25);
    const body = { x: p.x + (dx / d) * step, z: p.z + (dz / d) * step };
    pushOut(body, BOT_BODY);
    p.x = body.x;
    p.z = body.z;
    left -= step;
  }
  if (!leg.path.length) {
    b.legs.shift();
    return;
  }
  // stuck on something: give up on that point and make for the next (or stop here, if it was the last)
  if (t - leg.since > 2_000) {
    if (Math.hypot(p.x - leg.from[0], p.z - leg.from[1]) < 0.4) leg.path.shift();
    leg.since = t;
    leg.from = [p.x, p.z];
  }
}

/** The bots at one table, for one tick: up, about their errand, and back down before the Moon sets. */
function stepBots(r: Room, t: number): void {
  const dt = clamp((t - r.steppedAt) / 1000, 0, 0.5);
  r.steppedAt = t;
  const f = r.feed;
  if (!f || !r.bots.size) return;
  const clock = f.phase === "Night" && f.dealtAt > 0 ? moonAt(f.dealtAt, f.moonSecs, Math.floor(t / 1000)) : null;
  // a bot may be up from the minute everyone reads their card until a little before the Night ends
  const open = !!clock && clock.moon <= MOONS && (clock.moon < MOONS || clock.secsLeft > HOMEWARD_SECS);
  let up = 0;
  for (const b of r.bots.values()) if (b.legs.length) up++;

  for (const b of r.bots.values()) {
    const p = r.seats.get(b.seat) ?? homePos(b.seat, t);
    r.seats.set(b.seat, p);
    const was = [p.x, p.z, p.yaw, p.sit];
    if (!open) {
      // the last Moon is setting, or the Night is over: whoever is up heads home now
      if (b.legs.length && !b.homing) {
        b.legs = homeward(b, p);
        b.homing = true;
      }
    } else if (!b.legs.length && t >= b.nextAt) {
      if (up >= BOTS_UP) b.nextAt = t + rand(3_000, 8_000);
      else {
        const e = errand(r, b, clock!.moon);
        b.legs = [{ kind: "rise" }, walkTo(e.to), { kind: "linger", secs: e.secs, until: null, face: e.face }, walkTo(front(b.seat, STAND)), { kind: "sit" }];
        up++;
      }
    }
    if (b.legs.length) {
      stepBot(b, p, dt, t);
      if (!b.legs.length) {
        // back on its log: not up again for a while
        b.homing = false;
        b.nextAt = t + (f.moonSecs * rand(0.22, 0.5) + rand(4, 12)) * 1000;
      }
    }
    p.x = r2(p.x);
    p.z = r2(p.z);
    p.yaw = r2(p.yaw);
    p.sit = r2(p.sit);
    p.at = t;
    if (p.x !== was[0] || p.z !== was[1] || p.sit !== was[3] || Math.abs(p.yaw - (was[2] as number)) > 0.01) p.movedAt = t;
  }
}

/** Called by the bot driver every few seconds for each table it plays: which seats are bots, and the
 *  table's clock. A bot only walks once the cards are dealt, and only while someone is in the room. */
export function walkBots(tableId: number, feed: BotFeed): void {
  if (!rooms.has(tableId) && (feed.phase !== "Night" || !feed.dealtAt)) return;
  const r = roomOf(tableId);
  const t = Date.now();
  r.feed = feed;
  r.fedAt = t;
  if (feed.phase !== "Night" || !feed.dealtAt) return;
  for (const [seat] of feed.bots) {
    if (r.bots.has(seat)) continue;
    // each bot first gets up at its own moment, from the minute everyone reads their card
    r.bots.set(seat, { seat, legs: [], homing: false, nextAt: Math.max(t, feed.dealtAt * 1000) + rand(4_000, 40_000), read: false });
  }
  for (const seat of [...r.bots.keys()]) {
    if (!feed.bots.has(seat)) {
      r.bots.delete(seat);
      r.seats.delete(seat);
    }
  }
}

/* --- the tick ------------------------------------------------------------------------------------ */

function tick(): void {
  const t = Date.now();
  for (const m of [...bySocket.values()]) {
    if (t - m.heardAt <= quietMs) continue;
    leave(m);
    sendTo(m.c, "night_left", { reason: "quiet" });
  }
  for (const r of [...rooms.values()]) {
    if (!r.members.size) {
      r.steppedAt = t;
      dropIfIdle(r);
      continue;
    }
    if (r.feed && t - r.fedAt > FEED_STALE_MS) {
      for (const seat of r.bots.keys()) r.seats.delete(seat);
      r.bots.clear();
      r.feed = null;
    }
    stepBots(r, t);
    const p: number[][] = [];
    for (const [seat, s] of r.seats) {
      if (s.sit < 1 || t - s.movedAt <= FRESH_MS) p.push([seat, s.x, s.z, s.yaw, s.sit]);
    }
    for (const m of r.members.values()) {
      sendTo(m.c, "night_tick", { at: t, p: m.seat === null ? p : p.filter((row) => row[0] !== m.seat) });
    }
  }
}

export function registerNight(): void {
  setWhereFor((tableId, seat) => positionOf(tableId, seat));

  // A chat socket says which seat it listens as, proved like night_join: by its X login, or a
  // signature from the seat's wallet or chat key. Unproved, it hears what a spectator hears.
  onMessage("hear", async (c, data) => {
    const tableId = Number(data.tableId);
    if (!Number.isInteger(tableId) || tableId < 1) {
      sendTo(c, "hearing", { tableId: null, seat: null, why: "bad_table" });
      return;
    }
    const proof = await proveSeat(c, tableId, data);
    setListening(c, tableId, proof.seat);
    sendTo(c, "hearing", { tableId, seat: proof.seat, ...(proof.seat === null ? { why: proof.why } : {}) });
  });

  onMessage("night_join", async (c, data) => {
    const tableId = Number(data.tableId);
    if (!Number.isInteger(tableId) || tableId < 1) {
      sendTo(c, "night_refused", { code: "bad_table", message: "That isn't a table number." });
      return;
    }
    let m = bySocket.get(c);
    if (m && m.room.tableId !== tableId) {
      leave(m);
      m = undefined;
    }
    if (!m) {
      const room = roomOf(tableId);
      m = { c, room, seat: null, posAt: 0, heardAt: Date.now() };
      room.members.set(c, m);
      bySocket.set(c, m);
      room.steppedAt = Date.now();
      startTimer();
    }
    m.heardAt = Date.now();
    const proof = await proveSeat(c, tableId, data);
    // the socket may have gone, or moved to another table, while the chain was asked
    if (bySocket.get(c) !== m) return;
    if (m.seat !== null && m.seat !== proof.seat && ![...m.room.members.values()].some((o) => o !== m && o.seat === m!.seat)) m.room.seats.delete(m.seat);
    m.seat = proof.seat;
    sendTo(c, "night_welcome", {
      tableId,
      seat: m.seat,
      how: proof.how,
      ...(proof.seat === null ? { why: proof.why } : {}),
      tick: NIGHT_TICK_MS,
      keep: NIGHT_KEEP_MS,
    });
    logn.info("joined", { table: tableId, seat: m.seat, how: proof.how, here: m.room.members.size });
  });

  // [x, z, yaw, sit], numbers only. From a watcher it's only a sign of life.
  onMessage("night_pos", (c, data) => {
    const m = bySocket.get(c);
    if (!m) return;
    const t = Date.now();
    m.heardAt = t;
    if (m.seat === null || t - m.posAt < MIN_POS_MS) return;
    const p = data.p;
    if (!Array.isArray(p) || p.length < 4) return;
    const [x, z, yaw, sit] = p as unknown[];
    if (!finite(x) || !finite(z) || !finite(yaw) || !finite(sit)) return;
    m.posAt = t;
    placePerson(m.room, m.seat, x, z, yaw, sit, t);
  });

  onMessage("night_leave", (c) => {
    const m = bySocket.get(c);
    if (m) leave(m);
    sendTo(c, "night_left", {});
  });

  onClose((c) => {
    const m = bySocket.get(c);
    if (m) leave(m);
  });
}

/* --- for the hearing rule and the tests ---------------------------------------------------------------------- */

/** Where a seat's figure is at Night: where it was last placed, or on its log. */
export function positionOf(tableId: number, seat: number): { x: number; z: number; up: boolean } {
  const p = rooms.get(tableId)?.seats.get(seat);
  if (p) return { x: p.x, z: p.z, up: p.sit < 1 };
  const [x, z] = around(seat, RING);
  return { x, z, up: false };
}

/** For /health and the smoke test. */
export function nightCounts(): { table: number; here: number; seated: number; bots: number; up: number }[] {
  return [...rooms.values()]
    .map((r) => ({
      table: r.tableId,
      here: r.members.size,
      seated: [...r.members.values()].filter((m) => m.seat !== null).length,
      bots: r.bots.size,
      up: [...r.seats.values()].filter((p) => p.sit < 1).length,
    }))
    .sort((a, b) => a.table - b.table);
}

/** Runs the room's clock by hand, for a test that can't wait for real bots to stroll. */
export function stepForTests(tableId: number, ms: number): void {
  const r = rooms.get(tableId);
  if (!r) return;
  const end = r.steppedAt + ms;
  for (let t = r.steppedAt + NIGHT_TICK_MS; t <= end; t += NIGHT_TICK_MS) stepBots(r, t);
}

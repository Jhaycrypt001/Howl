// 5.5 The Hollow's live presence: everyone walking the clearing, five times a second.
//
// A browser in the Hollow joins, then says where its figure is (at most about 8 times a second; the
// rest are dropped). Every 200 ms the server sends each walker the figures near it: the nearest
// NEAREST within RADIUS metres, not everyone in the clearing. A Hollow holds CAP walkers; the next
// one to arrive opens a second Hollow, and so on. A walker the server hasn't heard from in 10 s is
// taken out: browsers say where they are at least every 2 s, so silence means the tab was put away.
//
// What a browser learns about the others is deliberately thin. An id is a small number for this
// visit, never an X id or a wallet. A name is the X handle the socket opened with, or "Guest": the
// browser never gets to say its own name, so nobody can walk around as someone else.
//
// 5.6: a logged-in walker's mask is kept on their account, so it's their look in any browser.
import { db } from "../db.ts";
import { log } from "../log.ts";
import { socketSession } from "../relay/handlers.ts";
import { onClose, onMessage, sendTo, type Client } from "../relay/index.ts";

const logh = log.child("hollow");

export const TICK_MS = 200;
/** How far a walker sees others, in metres. The clearing is 58 m across. */
export const RADIUS = 30;
/** And at most this many of them, the nearest first. */
export const NEAREST = 40;
export const CAP = 60;
/** The clearing's edge is 29 m from the Owl's tree; anything further is clamped to it. */
const BOUND = 29.5;
const MASKS = 15;
const MIN_POS_MS = 120;
const MIN_EMOTE_MS = 1000;
const MIN_MASK_SAVE_MS = 1000;
/** A browser in the Hollow says where it is at least every 2 s, standing still or not. One silent
 *  this long is a tab that was put away without closing (a phone in a pocket, a page in the back/
 *  forward cache): its figure goes, rather than stand in the clearing for as long as the socket lasts. */
const QUIET_MS = 10_000;
let quietMs = QUIET_MS;

interface Room {
  n: number;
  walkers: Map<number, Walker>;
  nextId: number;
}

interface Walker {
  id: number;
  c: Client;
  room: Room;
  name: string;
  xId: string | null;
  mask: number;
  x: number;
  z: number;
  yaw: number;
  speed: number;
  sit: number;
  /** The table and seat they're sitting on or walking to, or null. */
  seat: [number, number] | null;
  posAt: number;
  emoteAt: number;
  maskSavedAt: number;
  /** When this browser last said anything to the Hollow. */
  heardAt: number;
  /** Who this walker was sent last tick: anyone missing now is gone, anyone new needs a name. */
  seen: Set<number>;
}

const rooms: Room[] = [];
const bySocket = new Map<Client, Walker>();
let timer: ReturnType<typeof setInterval> | null = null;

const r2 = (v: number): number => Math.round(v * 100) / 100;
const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const clamp = (v: number, a: number, b: number): number => (v < a ? a : v > b ? b : v);
const maskOk = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0 && (v as number) < MASKS;

/** The lowest-numbered Hollow with room, or a new one. */
function roomWithSpace(): Room {
  const open = rooms.filter((r) => r.walkers.size < CAP).sort((a, b) => a.n - b.n)[0];
  if (open) return open;
  let n = 1;
  while (rooms.some((r) => r.n === n)) n++;
  const r: Room = { n, walkers: new Map(), nextId: 1 };
  rooms.push(r);
  return r;
}

function freeId(r: Room): number {
  // counting up rather than reusing the lowest, so a browser never mistakes a newcomer for
  // someone who just left with the same number
  for (let k = 0; k < 65535; k++) {
    const id = r.nextId;
    r.nextId = r.nextId >= 65535 ? 1 : r.nextId + 1;
    if (!r.walkers.has(id)) return id;
  }
  throw new Error("no free walker id");
}

function savedMask(xId: string): number | null {
  const row = db().prepare("SELECT mask FROM accounts WHERE x_id = ?").get(xId) as { mask: number | null } | undefined;
  return row && maskOk(row.mask) ? row.mask : null;
}

function leave(w: Walker): void {
  bySocket.delete(w.c);
  w.room.walkers.delete(w.id);
  const at = rooms.indexOf(w.room);
  if (!w.room.walkers.size && at >= 0) rooms.splice(at, 1);
  logh.info("walker left", { hollow: w.room.n, here: w.room.walkers.size });
  if (!rooms.length && timer) {
    clearInterval(timer);
    timer = null;
  }
}

/** The seam for the quiet timeout, so a test needn't sit through ten real seconds. Null puts it back. */
export function setQuietForTests(ms: number | null): void {
  quietMs = ms ?? QUIET_MS;
}

/** One tick: the silent go first, then everyone hears about everyone near them. */
function tick(): void {
  const at = Date.now();
  for (const w of [...bySocket.values()]) {
    if (at - w.heardAt <= quietMs) continue;
    leave(w);
    // if the tab ever wakes it reads this and joins again, as a newcomer
    sendTo(w.c, "hollow_left", { reason: "quiet" });
  }
  for (const room of rooms) {
    const all = [...room.walkers.values()];
    for (const w of all) {
      const near: { o: Walker; d: number }[] = [];
      for (const o of all) {
        if (o === w) continue;
        const d = Math.hypot(o.x - w.x, o.z - w.z);
        if (d <= RADIUS) near.push({ o, d });
      }
      near.sort((a, b) => a.d - b.d);
      if (near.length > NEAREST) near.length = NEAREST;

      const now = new Set<number>();
      const p: (number | null)[][] = [];
      const meet: [number, string][] = [];
      for (const { o } of near) {
        now.add(o.id);
        p.push([o.id, o.x, o.z, o.yaw, o.speed, o.sit, o.mask, o.seat ? o.seat[0] : null, o.seat ? o.seat[1] : null]);
        if (!w.seen.has(o.id)) meet.push([o.id, o.name]);
      }
      const gone = [...w.seen].filter((id) => !now.has(id));
      w.seen = now;
      sendTo(w.c, "hollow_tick", { at, here: all.length, p, ...(meet.length ? { meet } : {}), ...(gone.length ? { gone } : {}) });
    }
  }
}

export function registerHollow(): void {
  onMessage("hollow_join", (c, data) => {
    let w = bySocket.get(c);
    const s = socketSession(c);
    if (!w) {
      const room = roomWithSpace();
      w = {
        id: freeId(room),
        c,
        room,
        name: s ? `@${s.handle}` : "Guest",
        xId: s?.xId ?? null,
        mask: 0,
        x: 0,
        z: 23,
        yaw: Math.PI,
        speed: 0,
        sit: 0,
        seat: null,
        posAt: 0,
        emoteAt: 0,
        maskSavedAt: 0,
        heardAt: 0,
        seen: new Set(),
      };
      room.walkers.set(w.id, w);
      bySocket.set(c, w);
      timer ??= setInterval(tick, TICK_MS);
      timer.unref?.();
      logh.info("walker joined", { hollow: room.n, here: room.walkers.size, signedIn: Boolean(s) });
    }
    w.heardAt = Date.now();
    // the account's mask wins over the browser's: it's your look wherever you log in
    const saved = w.xId ? savedMask(w.xId) : null;
    w.mask = saved ?? (maskOk(data.mask) ? data.mask : w.mask);
    if (finite(data.x) && finite(data.z)) place(w, data.x, data.z, finite(data.yaw) ? data.yaw : w.yaw);
    sendTo(c, "hollow_welcome", { id: w.id, hollow: w.room.n, here: w.room.walkers.size, cap: CAP, tick: TICK_MS, radius: RADIUS, mask: w.mask, saved: saved !== null });
  });

  // [x, z, yaw, speed, sit, mask, seatTable, seatIndex], numbers only
  onMessage("hollow_pos", (c, data) => {
    const w = bySocket.get(c);
    if (!w) return; // a position before joining (or after leaving) is dropped, not an error
    const now = Date.now();
    w.heardAt = now; // too soon to use is still a sign of life
    if (now - w.posAt < MIN_POS_MS) return;
    const p = data.p;
    if (!Array.isArray(p) || p.length < 5) return;
    const [x, z, yaw, speed, sit, mask, st, si] = p as unknown[];
    if (!finite(x) || !finite(z) || !finite(yaw) || !finite(speed) || !finite(sit)) return;
    w.posAt = now;
    place(w, x, z, yaw);
    w.speed = r2(clamp(speed, 0, 9));
    w.sit = r2(clamp(sit, 0, 1));
    if (maskOk(mask)) w.mask = mask;
    w.seat = Number.isInteger(st) && Number.isInteger(si) && (st as number) > 0 && (si as number) >= 0 && (si as number) < MASKS ? [st as number, si as number] : null;
  });

  // a wave (1) or a bow (2), passed straight on to whoever can see you
  onMessage("hollow_emote", (c, data) => {
    const w = bySocket.get(c);
    if (!w || (data.e !== 1 && data.e !== 2)) return;
    const now = Date.now();
    w.heardAt = now;
    if (now - w.emoteAt < MIN_EMOTE_MS) return;
    w.emoteAt = now;
    for (const o of w.room.walkers.values()) {
      if (o !== w && o.seen.has(w.id)) sendTo(o.c, "hollow_emote", { id: w.id, e: data.e });
    }
  });

  // 5.6: keep the mask on the account. A guest's stays in their browser only.
  onMessage("hollow_mask", (c, data) => {
    const s = socketSession(c);
    if (!maskOk(data.mask)) {
      sendTo(c, "hollow_mask", { saved: false, reason: "bad_mask" });
      return;
    }
    const w = bySocket.get(c);
    if (w) {
      w.mask = data.mask;
      w.heardAt = Date.now();
    }
    if (!s) {
      sendTo(c, "hollow_mask", { mask: data.mask, saved: false, reason: "not_logged_in" });
      return;
    }
    const now = Date.now();
    if (w && now - w.maskSavedAt < MIN_MASK_SAVE_MS) {
      sendTo(c, "hollow_mask", { mask: data.mask, saved: false, reason: "too_fast" });
      return;
    }
    if (w) w.maskSavedAt = now;
    db().prepare("UPDATE accounts SET mask = ? WHERE x_id = ?").run(data.mask, s.xId);
    sendTo(c, "hollow_mask", { mask: data.mask, saved: true });
  });

  onMessage("hollow_leave", (c) => {
    const w = bySocket.get(c);
    if (w) leave(w);
    sendTo(c, "hollow_left", {});
  });

  onClose((c) => {
    const w = bySocket.get(c);
    if (w) leave(w);
  });
}

function place(w: Walker, x: number, z: number, yaw: number): void {
  const d = Math.hypot(x, z);
  const k = d > BOUND ? BOUND / d : 1;
  w.x = r2(x * k);
  w.z = r2(z * k);
  w.yaw = r2(Math.atan2(Math.sin(yaw), Math.cos(yaw)));
}

/** For /health and the smoke test: how many Hollows are open and how full. */
export function hollowCounts(): { hollow: number; here: number }[] {
  return rooms.map((r) => ({ hollow: r.n, here: r.walkers.size })).sort((a, b) => a.hollow - b.hollow);
}

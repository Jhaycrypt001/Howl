// Your figure in the Hollow: how it walks, where the camera follows, how it finds its seat.
//
// The feel follows Crownfall's player controller (MIT): movement relative to the camera, a turn
// rate that tightens as you speed up, a pivot on the spot for a sharp turn, and a follow camera that
// orbits on a drag, settles back behind you when you stop looking around, and pulls in rather than
// pass through a wall. It's all plain numbers in module state, advanced once a frame, so the DOM
// overlay, the figures and (later) the presence feed read the same thing.
//
// Taking a seat walks you there: round the outside of the ring to the gap beside your stump, in
// through it, a step along the inside, then you turn to the fire and sit.
import { Vector3, type PerspectiveCamera } from "three";
import { fovFor } from "../camera.tsx";
import { clock, patchStage, REDUCED, stage, type Near } from "../stage.ts";
import { moveBody, nearestFree, setLiveSlots, solid, type World } from "./collide.ts";
import { inRing, markFront, NEAR_MARK, NEAR_RING, ringSeat, SEAT_R, seatPhi, slotCentre, SPAWN, toRing, type Mark } from "./layout.ts";
import { SEATS } from "@howl/shared/rules.ts";

export const WALK = 3.6;
export const RUN = 7.5;
export const BODY = 0.35;
/** Half the angle between two stumps: the gap beside a seat. */
const GAP = Math.PI / SEATS;
/** The path round the outside of a ring, and round the inside. */
const OUT_R = 7.3;
const IN_R = 3.2;
/** Where you stand in front of your stump before you sit. */
const STAND = 0.38;
/** Further than this from a ring, taking a seat there brings you to its edge first. */
const FAR = 9;

type Leg = "none" | "around" | "through" | "inner" | "final" | "sit" | "seated";

export const me = {
  x: SPAWN.x,
  z: SPAWN.z,
  /** Where the figure faces. */
  yaw: SPAWN.yaw,
  /** Where it's going, which the facing turns toward. */
  dir: SPAWN.yaw,
  speed: 0,
  /** 0 standing, 1 sitting. */
  sit: 0,
  /** The seat you're walking to or sitting on: the table, its ring's place, the seat. */
  seat: null as { table: number; slot: number; i: number } | null,
  leg: "none" as Leg,
  /** Which way round the ring: +1 or -1. */
  side: 1,
  /** 1 a wave, 2 a bow, and when it began on `clock()`. */
  emote: 0 as 0 | 1 | 2,
  emoteAt: -1e9,
  /** You were moved, not walked: the camera cuts. */
  cut: true,
  /** You've walked since the page opened. */
  moved: false,
};

export const input = {
  /** KeyboardEvent.code values held down. */
  keys: new Set<string>(),
  run: false,
  /** The touch stick, -1..1, +y forward. */
  jx: 0,
  jy: 0,
  /** When you last dragged the view. */
  lastLook: -1e9,
  touch: false,
};

export const cam = {
  /** The camera sits at your position plus (sin yaw, cos yaw) times its distance. */
  yaw: SPAWN.yaw + Math.PI,
  pitch: 0.3,
  dist: 5.5,
};
/** What the camera is easing toward between walking and looking on. */
const ease = { dist: 13, pitch: 0.42, side: 0 };
const camAt = { px: 0, py: 0, pz: 0, ax: 0, ay: 0, az: 0 };

const clamp = (x: number, a: number, b: number): number => (x < a ? a : x > b ? b : x);
const wrap = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a));

/* --- what the overlay calls ------------------------------------------------------------------- */

export function setWalking(on: boolean): void {
  if (!on) {
    input.keys.clear();
    input.run = false;
    input.jx = input.jy = 0;
  }
  patchStage({ walking: on });
}

/** A drag across the view, in pixels. */
export function look(dx: number, dy: number, touch: boolean): void {
  cam.yaw -= dx * (touch ? 0.006 : 0.0028);
  cam.pitch = clamp(cam.pitch + dy * (touch ? 0.004 : 0.002), -0.12, 1.15);
  input.lastLook = clock();
}

export function zoom(deltaY: number): void {
  cam.dist = clamp(cam.dist * Math.exp(deltaY * 0.001), 2.5, 14);
}

/** E: whatever you're standing beside. */
export function use(): void {
  const n = stage.near;
  if (!n) return;
  if (n.kind === "mark") {
    patchStage({ panel: n.mark });
    return;
  }
  if (n.id === stage.table && stage.me !== null) {
    // your own table: back to your stump
    if (me.leg === "none") {
      seatKey = "";
      seenEmpty = n.id;
    }
    return;
  }
  stage.go?.(n.id);
}

export function emote(e: 1 | 2): void {
  const t = clock();
  if (t - me.emoteAt < 1.2) return;
  me.emote = e;
  me.emoteAt = t;
  onEmote?.(e);
}
/** The presence feed listens here, to tell everyone else. */
export let onEmote: ((e: 1 | 2) => void) | null = null;
export function listenEmote(f: ((e: 1 | 2) => void) | null): void {
  onEmote = f;
}

/* --- moving ----------------------------------------------------------------------------------- */

function place(x: number, z: number, yaw: number): void {
  const [fx, fz] = nearestFree(x, z, BODY);
  me.x = fx;
  me.z = fz;
  me.yaw = me.dir = yaw;
  me.speed = 0;
  cam.yaw = yaw + Math.PI;
  me.cut = true;
}

/** Spots beside where you appear, for when someone's already standing on it. */
const ROOM: readonly (readonly [number, number])[] = [
  [0, 0],
  [1.6, 0],
  [-1.6, 0],
  [3.2, 0],
  [0, -1.6],
  [1.6, -1.6],
  [-1.6, -1.6],
  [3.2, -1.6],
];

/** Two people arriving together would stand inside each other, each hidden in the other's back.
 *  The presence feed calls this once you can see who's here: it moves you to the first spot nobody
 *  is on, facing the Owl's tree. Only before your first step, and only from where you appeared. */
export function makeRoom(taken: (x: number, z: number) => boolean): void {
  if (me.moved || me.seat || Math.hypot(me.x - SPAWN.x, me.z - SPAWN.z) > 0.3) return;
  for (const [dx, dz] of ROOM) {
    const x = SPAWN.x + dx;
    const z = SPAWN.z + dz;
    if (taken(x, z)) continue;
    if (dx || dz) place(x, z, Math.atan2(-x, -z));
    return;
  }
}

/** Anything that walks: you here, or you up off your log in the square. */
export interface Mover {
  yaw: number;
  speed: number;
}

export function turn(target: number, dt: number, b: Mover = me): void {
  const d = wrap(target - b.yaw);
  const pivot = Math.abs(d) > 2.35 && b.speed < 1.5;
  const rate = pivot ? 16 : 12.5 + (5.2 - 12.5) * Math.min(1, b.speed / RUN);
  const max = rate * dt;
  b.yaw = wrap(b.yaw + clamp(d, -max, max));
}

export function accel(want: number, run: boolean, dt: number, b: Mover = me): void {
  b.speed += clamp(want - b.speed, -62 * dt, (run ? 38 : 30) * dt);
}

export function axes(): [number, number] {
  const k = input.keys;
  let ix = (k.has("KeyD") || k.has("ArrowRight") ? 1 : 0) - (k.has("KeyA") || k.has("ArrowLeft") ? 1 : 0);
  let iz = (k.has("KeyW") || k.has("ArrowUp") ? 1 : 0) - (k.has("KeyS") || k.has("ArrowDown") ? 1 : 0);
  ix += input.jx;
  iz += input.jy;
  const l = Math.hypot(ix, iz);
  if (l > 1) {
    ix /= l;
    iz /= l;
  }
  return [ix, iz];
}

/** Your stump, and the way it faces (toward the fire). */
function stump(): { x: number; z: number; ry: number } | null {
  return me.seat ? ringSeat(me.seat.slot, me.seat.i, SEAT_R) : null;
}

/** Standing up and walking off, from wherever you were in taking a seat. */
function leave(): void {
  me.leg = "none";
  if (me.sit <= 0) me.seat = null;
}

function free(dt: number): void {
  // still getting up off a stump
  if (me.sit > 0) {
    me.sit = Math.max(0, me.sit - dt * 2.5);
    const s = stump();
    if (s) {
      const k = STAND * (1 - me.sit);
      me.x = s.x + Math.sin(s.ry) * k;
      me.z = s.z + Math.cos(s.ry) * k;
    }
    me.speed = 0;
    if (me.sit === 0) {
      me.seat = null;
      [me.x, me.z] = nearestFree(me.x, me.z, BODY);
    }
    return;
  }
  const [ix, iz] = stage.walking ? axes() : [0, 0];
  const mag = Math.hypot(ix, iz);
  if (mag > 0.01) {
    const fx = -Math.sin(cam.yaw);
    const fz = -Math.cos(cam.yaw);
    me.dir = Math.atan2(fx * iz - fz * ix, fz * iz + fx * ix);
    turn(me.dir, dt);
  }
  const run = input.run || (input.touch && mag > 0.92);
  accel(mag > 0.01 ? Math.min(1, mag) * (run ? RUN : WALK) : 0, run, dt);
  if (me.speed > 0.001) {
    moveBody(me, Math.sin(me.dir) * me.speed * dt, Math.cos(me.dir) * me.speed * dt, BODY);
    me.moved = true;
  }
}

/** One frame of walking to your seat. */
function auto(dt: number): void {
  const s = me.seat;
  if (!s) {
    me.leg = "none";
    return;
  }
  const [lx, lz] = toRing(s.slot, me.x, me.z);
  const r = Math.hypot(lx, lz);
  const phi = Math.atan2(lx, lz);
  const ps = seatPhi(s.i);
  const seat = ringSeat(s.slot, s.i, SEAT_R);

  if (me.leg === "seated") {
    me.x = seat.x;
    me.z = seat.z;
    me.yaw = me.dir = seat.ry;
    me.sit = 1;
    me.speed = 0;
    return;
  }
  if (me.leg === "sit") {
    me.speed = 0;
    turn(seat.ry, dt);
    if (Math.abs(wrap(seat.ry - me.yaw)) < 0.12) {
      me.sit = Math.min(1, me.sit + dt / 0.8);
      if (me.sit === 1) me.leg = "seated";
    }
    const k = STAND * (1 - me.sit);
    me.x = seat.x + Math.sin(seat.ry) * k;
    me.z = seat.z + Math.cos(seat.ry) * k;
    return;
  }

  // the legs, each with the point it heads for in the ring's frame
  if (me.leg === "around" && r < 5.0) me.leg = "inner";
  const g = ps + me.side * GAP;
  if (me.leg === "around" && Math.abs(wrap(g - phi)) < 0.05) me.leg = "through";
  if (me.leg === "through" && r < IN_R + 0.3) me.leg = "inner";
  if (me.leg === "through" && r > OUT_R + 0.9) me.leg = "around";
  if (me.leg === "inner" && Math.abs(wrap(ps - phi)) < 0.06) me.leg = "final";

  let a: number;
  let rr: number;
  if (me.leg === "around") {
    a = phi + clamp(wrap(g - phi), -0.5, 0.5);
    rr = OUT_R;
  } else if (me.leg === "through") {
    a = g;
    rr = IN_R;
  } else if (me.leg === "inner") {
    a = phi + clamp(wrap(ps - phi), -0.5, 0.5);
    rr = IN_R;
  } else {
    a = ps;
    rr = SEAT_R - STAND;
  }
  const [wx, wz] = inRing(s.slot, Math.sin(a) * rr, Math.cos(a) * rr);
  const dx = wx - me.x;
  const dz = wz - me.z;
  const d = Math.hypot(dx, dz);
  if (me.leg === "final" && d < 0.05) {
    me.leg = "sit";
    me.speed = 0;
    return;
  }
  if (d < 1e-4) return;
  me.dir = Math.atan2(dx, dz);
  turn(me.dir, dt);
  accel(Math.min(WALK, d * 4 + 0.4), false, dt);
  const step = Math.min(d, me.speed * dt);
  if (me.leg === "final") {
    // the last step is onto the stump's own ground: nothing to bump
    me.x += (dx / d) * step;
    me.z += (dz / d) * step;
  } else moveBody(me, (dx / d) * step, (dz / d) * step, BODY);
}

/* --- following the table screen --------------------------------------------------------------- */

let focusKey = "";
let seatKey = "";
/** The table where we've seen you without a seat: a seat appearing there is one you just took. */
let seenEmpty = 0;

function syncFocus(): void {
  const ring = stage.mode === "filling" ? stage.rings.find((r) => r.id === stage.table) : undefined;
  const key = ring ? `${ring.id}:${ring.slot}` : "";
  if (key === focusKey) return;
  focusKey = key;
  if (!ring || me.leg !== "none" || me.sit > 0) return;
  const [cx, cz] = slotCentre(ring.slot);
  if (Math.hypot(me.x - cx, me.z - cz) <= FAR) return;
  // brought to the table you opened, on the side facing the tree
  const [x, z] = inRing(ring.slot, 0, 7.5);
  place(x, z, Math.atan2(cx - x, cz - z));
}

function syncSeat(): void {
  const ring = stage.mode === "filling" ? stage.rings.find((r) => r.id === stage.table) : undefined;
  if (ring && stage.me === null) seenEmpty = ring.id;
  const key = ring && stage.me !== null ? `${ring.id}:${ring.slot}:${stage.me}` : "";
  if (key === seatKey) return;
  seatKey = key;
  if (!ring || stage.me === null) {
    if (me.leg !== "none") leave();
    return;
  }
  me.seat = { table: ring.id, slot: ring.slot, i: stage.me };
  if (seenEmpty !== ring.id) {
    // already yours when the page opened: you're sitting there
    const s = ringSeat(ring.slot, stage.me, SEAT_R);
    me.x = s.x;
    me.z = s.z;
    me.yaw = me.dir = s.ry;
    me.sit = 1;
    me.speed = 0;
    me.leg = "seated";
    cam.yaw = s.ry + Math.PI;
    me.cut = true;
    return;
  }
  const [cx, cz] = slotCentre(ring.slot);
  if (Math.hypot(me.x - cx, me.z - cz) > FAR) {
    const [x, z] = inRing(ring.slot, 0, 7.5);
    place(x, z, Math.atan2(cx - x, cz - z));
  }
  const [lx, lz] = toRing(ring.slot, me.x, me.z);
  me.side = wrap(Math.atan2(lx, lz) - seatPhi(stage.me)) >= 0 ? 1 : -1;
  me.leg = Math.hypot(lx, lz) < 5.0 ? "inner" : "around";
}

/* --- what you're standing beside --------------------------------------------------------------- */

const MARK_LIST: Mark[] = ["board", "well", "stall", "hall", "owl"];
const sameNear = (a: Near, b: Near): boolean =>
  a === b ||
  (!!a && !!b && a.kind === b.kind && (a.kind === "mark" ? a.mark === (b as typeof a).mark : a.id === (b as typeof a).id && a.slot === (b as typeof a).slot));

function sense(): void {
  let near: Near = null;
  let best = NEAR_MARK;
  for (const m of MARK_LIST) {
    const [fx, fz] = markFront(m);
    const d = Math.hypot(me.x - fx, me.z - fz);
    if (d < best) {
      best = d;
      near = { kind: "mark", mark: m };
    }
  }
  if (!near) {
    best = NEAR_RING;
    for (const r of stage.rings) {
      const [cx, cz] = slotCentre(r.slot);
      const d = Math.hypot(me.x - cx, me.z - cz);
      if (d < best) {
        best = d;
        near = { kind: "ring", id: r.id, slot: r.slot };
      }
    }
  }
  if (!sameNear(near, stage.near)) patchStage({ near });
}

/* --- the frame -------------------------------------------------------------------------------- */

export function stepWalk(dtRaw: number): void {
  const dt = Math.min(dtRaw, 0.1);
  let live = 0;
  for (const r of stage.rings) live |= 1 << r.slot;
  setLiveSlots(live);

  syncFocus();
  syncSeat();

  const pushing = stage.walking && (() => {
    const [ix, iz] = axes();
    return Math.abs(ix) + Math.abs(iz) > 0.05;
  })();
  if (pushing && me.leg !== "none") leave();
  if (me.leg === "none") free(dt);
  else auto(dt);

  if (me.emote && clock() - me.emoteAt > (me.emote === 1 ? 1.8 : 1.4)) me.emote = 0;
  sense();
}

/** Places the camera. `size` is the canvas's, for the field of view. */
export function stepCamera(camera: PerspectiveCamera, size: { width: number; height: number }, dtRaw: number): void {
  stepFollow(camera, size, dtRaw, me, me.leg === "none", stage.walking, "hollow");
}

/** Whoever the camera follows: you in the Hollow, or you up off your log in the square. */
export interface Followed {
  x: number;
  z: number;
  yaw: number;
  speed: number;
  sit: number;
  /** Moved, not walked: the camera cuts. Cleared once it has. */
  cut: boolean;
}

/** Takes the camera over from wherever another rig left it, without a cut: the orbit starts at the
 *  bearing and distance the camera already has from `who`. */
export function seedFollow(camera: PerspectiveCamera, who: Followed): void {
  const dx = camera.position.x - who.x;
  const dz = camera.position.z - who.z;
  const flat = Math.max(0.5, Math.hypot(dx, dz));
  const py = 0.9 - 0.44 * who.sit + 0.8;
  cam.yaw = Math.atan2(dx, dz);
  ease.dist = clamp(Math.hypot(flat, camera.position.y - py), 2.5, 18);
  ease.pitch = clamp(Math.atan2(camera.position.y - py, flat), -0.12, 1.15);
  ease.side = 0;
  camAt.px = camera.position.x;
  camAt.py = camera.position.y;
  camAt.pz = camera.position.z;
  const ahead = new Vector3();
  camera.getWorldDirection(ahead);
  camAt.ax = camera.position.x + ahead.x * 10;
  camAt.ay = camera.position.y + ahead.y * 10;
  camAt.az = camera.position.z + ahead.z * 10;
  input.lastLook = clock();
  who.cut = false;
}

/** The follow camera itself. `free` is false while something else steers `who` (taking a seat);
 *  `engaged` is false while you only look on, and the camera pulls back and drifts. */
export function stepFollow(
  camera: PerspectiveCamera,
  size: { width: number; height: number },
  dtRaw: number,
  who: Followed,
  free: boolean,
  engaged: boolean,
  world: World,
): void {
  const dt = Math.min(dtRaw, 0.1);
  const fov = fovFor(size.width / Math.max(1, size.height));
  if (Math.abs(camera.fov - fov) > 0.01) {
    camera.fov = fov;
    camera.updateProjectionMatrix();
  }
  const t = clock();
  const walking = engaged;
  const idle = t - input.lastLook > (input.touch ? 0.9 : 2.2);
  if (walking && idle && who.speed > 0.5 && free) {
    // settling back behind you as you walk
    cam.yaw += wrap(who.yaw + Math.PI - cam.yaw) * (1 - Math.exp(-1.6 * dt * Math.min(1, who.speed / WALK)));
  } else if (!walking && !REDUCED && idle) {
    cam.yaw += 0.035 * dt;
  }

  const snap = who.cut || REDUCED;
  const kE = snap ? 1 : 1 - Math.exp(-4 * dt);
  ease.dist += ((walking ? cam.dist : 13) - ease.dist) * kE;
  ease.pitch += ((walking ? cam.pitch : 0.42) - ease.pitch) * kE;
  ease.side += ((walking ? 0.45 : 0) - ease.side) * kE;

  // the point we orbit: your head, a little to the right
  const cy = Math.cos(cam.yaw);
  const sy = Math.sin(cam.yaw);
  const px = who.x + cy * ease.side;
  const py = 0.9 - 0.44 * who.sit + 0.8;
  const pz = who.z - sy * ease.side;

  // pull in rather than pass through anything tall; backed right up against one (your back to the
  // notice board), there's no room behind you at all, so rise over your head instead of into it
  let d = ease.dist;
  let reach = Infinity;
  const cp = Math.cos(ease.pitch);
  for (let s = 0.75; s <= d; s += 0.75) {
    if (solid(px + sy * cp * s, pz + cy * cp * s, 0.55, true, world)) {
      d = Math.max(1.6, s - 0.8);
      reach = Math.max(0.2, cp * s - 0.8);
      break;
    }
  }
  let pitch = Math.max(ease.pitch, 0.5 * (1 - d / Math.max(0.01, ease.dist)));
  if (Math.cos(pitch) * d > reach) pitch = Math.acos(reach / d);
  const wx = px + sy * Math.cos(pitch) * d;
  const wy = Math.max(0.4, py + Math.sin(pitch) * d);
  const wz = pz + cy * Math.cos(pitch) * d;

  const k = snap ? 1 : 1 - Math.exp(-14 * dt);
  camAt.px += (wx - camAt.px) * k;
  camAt.py += (wy - camAt.py) * k;
  camAt.pz += (wz - camAt.pz) * k;
  camAt.ax += (px - camAt.ax) * k;
  camAt.ay += (py - camAt.ay) * k;
  camAt.az += (pz - camAt.az) * k;
  who.cut = false;

  camera.position.set(camAt.px, camAt.py, camAt.pz);
  if (DEV) {
    const o = (window as unknown as { __cam?: { pos: [number, number, number]; at: [number, number, number] } }).__cam;
    if (o) {
      camera.position.set(...o.pos);
      camera.lookAt(...o.at);
      return;
    }
  }
  camera.lookAt(camAt.ax, camAt.ay, camAt.az);
}

const DEV = import.meta.env.MODE === "development";
if (DEV) Object.assign(window, { __walk: { me, cam, input } });

// You at Night, up off your log: the square is yours to walk while the Moons are up.
//
// The keys, the stick and the camera are the Hollow's (hollow/walk.ts); the square has its own walls
// (collide.ts, "square"): the hearth, fifteen logs, the well, the board, the Owl's tree and fifteen
// cottages. The first step stands you up; E at your log sits you back down.
//
// Walking up to someone and pressing E picks them: the same pick as tapping them from your log, and
// the same Seal button seals it. A key never seals, so a stray press can't spend your Moon. Your
// card waits inside your own cottage: E at its door walks you in (game/hut.tsx).
import { MOONS, SEATS } from "@howl/shared/rules.ts";
import { moveBody } from "../hollow/collide.ts";
import { accel, axes, BODY, cam, input, RUN, setWalking, turn, WALK } from "../hollow/walk.ts";
import { around, doorstep, facingIn, RING, STAND } from "../layout.ts";
import { clock, fullOf, patchStage, stage, type NightNear } from "../stage.ts";
import { bodies, PICK_R, type Walker } from "./bodies.ts";

/** How near your door, or your log, E reaches. */
const DOOR_R = 1.8;
const LOG_R = 1.4;
/** Two people standing can't be closer than this. */
const APART = 0.7;
/** How long a word about something you tried stays up. */
const NOTE_SECS = 3.5;

export const you = {
  x: 0,
  z: 0,
  yaw: 0,
  dir: 0,
  speed: 0,
  /** 1 on your log, 0 standing. */
  sit: 1,
  /** Up off your log, or getting up, or sitting back down. */
  up: false,
  /** Going back down onto your log: the last steps are taken for you. */
  sitting: false,
  /** Moved, not walked: the camera cuts. */
  cut: true,
  seat: -1,
  table: 0,
};

const wrap = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a));
const front = (i: number, out: number): [number, number] => around(i, RING - out);

/** The square at Night, full window, with a seat of your own: you can stand up. */
export function canWalk(): boolean {
  return stage.place === "square" && stage.mode === "night" && stage.me !== null && stage.moon <= MOONS && fullOf(stage);
}

/** Back on your log, at once. */
function home(): void {
  const [x, z] = around(you.seat, RING);
  you.x = x;
  you.z = z;
  you.yaw = you.dir = facingIn(you.seat);
  you.speed = 0;
  you.sit = 1;
  you.up = false;
  you.sitting = false;
  you.cut = true;
}

function getUp(dt: number): void {
  you.sit = Math.max(0, you.sit - dt * 2.5);
  [you.x, you.z] = front(you.seat, STAND * (1 - you.sit));
  you.yaw = you.dir = facingIn(you.seat);
  you.speed = 0;
}

/** Back to the spot in front of your log, round to face the fire, and down. */
function sitDown(dt: number): void {
  const want = facingIn(you.seat);
  if (you.sit <= 0) {
    const [fx, fz] = front(you.seat, STAND);
    const dx = fx - you.x;
    const dz = fz - you.z;
    const d = Math.hypot(dx, dz);
    if (d > 0.04) {
      // inside the ring and this close, nothing stands between you and your log
      you.dir = Math.atan2(dx, dz);
      turn(you.dir, dt, you);
      accel(Math.min(WALK, d * 4 + 0.4), false, dt, you);
      const step = Math.min(d, you.speed * dt);
      you.x += (dx / d) * step;
      you.z += (dz / d) * step;
      return;
    }
    you.speed = 0;
    turn(want, dt, you);
    if (Math.abs(wrap(want - you.yaw)) > 0.12) return;
  }
  you.sit = Math.min(1, you.sit + dt / 0.8);
  [you.x, you.z] = front(you.seat, STAND * (1 - you.sit));
  if (you.sit >= 1) home();
}

function free(dt: number, ix: number, iz: number, mag: number): void {
  if (mag > 0.01) {
    const fx = -Math.sin(cam.yaw);
    const fz = -Math.cos(cam.yaw);
    you.dir = Math.atan2(fx * iz - fz * ix, fz * iz + fx * ix);
    turn(you.dir, dt, you);
  }
  const run = input.run || (input.touch && mag > 0.92);
  accel(mag > 0.01 ? Math.min(1, mag) * (run ? RUN : WALK) : 0, run, dt, you);
  if (you.speed > 0.001) moveBody(you, Math.sin(you.dir) * you.speed * dt, Math.cos(you.dir) * you.speed * dt, BODY, "square");
  // nobody walks through anyone else who's up
  for (let j = 0; j < SEATS; j++) {
    const b = bodies[j] as Walker;
    if (j === you.seat || !b.up || b.vis < 0.5) continue;
    const dx = you.x - b.x;
    const dz = you.z - b.z;
    const d = Math.hypot(dx, dz);
    if (d >= APART) continue;
    if (d < 1e-4) you.x += APART;
    else {
      you.x = b.x + (dx / d) * APART;
      you.z = b.z + (dz / d) * APART;
    }
  }
}

/* --- what you're standing beside ---------------------------------------------------------------- */

function sense(): NightNear {
  if (!you.up || you.sitting || you.sit > 0) return null;
  if (stage.pick) {
    let best = PICK_R;
    let seat = -1;
    for (let j = 0; j < SEATS; j++) {
      if (j === you.seat || !stage.seats[j]?.taken) continue;
      const b = bodies[j] as Walker;
      if (b.vis < 0.5) continue;
      const d = Math.hypot(you.x - b.x, you.z - b.z);
      if (d < best) {
        best = d;
        seat = j;
      }
    }
    if (seat >= 0) return { kind: "seat", seat };
  }
  if (stage.card !== "none" && !stage.hut) {
    const d = doorstep(you.seat);
    if (Math.hypot(you.x - d.x, you.z - d.z) < DOOR_R) return { kind: "door" };
  }
  const [fx, fz] = front(you.seat, STAND);
  if (Math.hypot(you.x - fx, you.z - fz) < LOG_R && Math.hypot(you.x, you.z) < RING - 0.3) return { kind: "log" };
  return null;
}

const sameNear = (a: NightNear, b: NightNear): boolean =>
  a === b || (!!a && !!b && a.kind === b.kind && (a.kind !== "seat" || a.seat === (b as typeof a).seat));

/* --- what the overlay calls -------------------------------------------------------------------- */

/** E: whatever you're standing beside. Picking toggles, as a tap does. */
export function nightUse(): void {
  const n = stage.nightNear;
  if (!n) return;
  if (n.kind === "seat") stage.pick?.(n.seat);
  else if (n.kind === "door") enterHut();
  else you.sitting = true;
}

/** Through your own door: you stop, and the card on the table inside is yours to read. */
export function enterHut(): void {
  setWalking(false);
  you.speed = 0;
  patchStage({ hut: true, nightNear: null });
}

/** A word about something you tried that can't happen from where you are. */
export function nightNote(text: string): void {
  noteAt = clock();
  patchStage({ nightNote: text });
}
let noteAt = -1e9;

/* --- the frame ---------------------------------------------------------------------------------- */

function sync(): void {
  const near = sense();
  const p: Parameters<typeof patchStage>[0] = {};
  if (stage.standing !== you.up) p.standing = you.up;
  if (!sameNear(near, stage.nightNear)) p.nightNear = near;
  if (stage.nightNote && clock() - noteAt > NOTE_SECS) p.nightNote = null;
  if (Object.keys(p).length) patchStage(p);
  const b = you.seat >= 0 ? bodies[you.seat] : undefined;
  if (b && stage.me === you.seat) {
    b.x = you.x;
    b.z = you.z;
    b.yaw = you.yaw;
    b.speed = you.speed;
    b.sit = you.sit;
    b.up = you.up;
    b.vis = 1;
    b.leaving = false;
  }
}

export function stepNightWalk(dtRaw: number): void {
  const dt = Math.min(dtRaw, 0.1);
  if (stage.me === null) {
    you.seat = -1;
    you.up = you.sitting = false;
    sync();
    return;
  }
  if (stage.me !== you.seat || stage.table !== you.table) {
    you.seat = stage.me;
    you.table = stage.table;
    home();
  }
  if (!canWalk()) {
    if (you.up) home();
    sync();
    return;
  }
  const [ix, iz] = stage.walking ? axes() : [0, 0];
  const mag = Math.hypot(ix, iz);
  if (mag > 0.05) {
    you.up = true;
    you.sitting = false;
  }
  if (you.up) {
    if (you.sitting) sitDown(dt);
    else if (you.sit > 0) getUp(dt);
    else free(dt, ix, iz, mag);
  }
  sync();
}

if (import.meta.env.MODE === "development") Object.assign(window, { __you: you, __nightNote: nightNote });

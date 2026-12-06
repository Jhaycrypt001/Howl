// Where each figure in the square stands at Night: on its log, or up and walking.
//
// Yours is written here every frame by walk.ts, from your own keys. Everyone else's comes from the
// night room's feed a few times a second, eased between what it said so a figure glides rather
// than jumps. A seat the feed goes quiet on goes back to its log, and so does everyone when the
// Night ends: the figure shrinks away where it stands and grows back on its log. Nothing here is
// fetched: until the feed says otherwise, every figure sits.
import { SEATS } from "@howl/shared/rules.ts";
import { around, facingIn, RING } from "../layout.ts";
import { clock, stage } from "../stage.ts";

/** How close you have to walk to someone to pick them. */
export const PICK_R = 2.6;
/** Seconds without word from the feed before a walking figure goes back to its log. */
const QUIET = 6;

export interface Walker {
  x: number;
  z: number;
  /** Where the figure faces: its +z, as (sin yaw, cos yaw). */
  yaw: number;
  speed: number;
  /** 1 on the log, 0 standing. */
  sit: number;
  /** Up off its log: drawn where it stands, not from its log. */
  up: boolean;
  /** 1 seen, 0 shrunk away between where it stood and its log. */
  vis: number;
  /** The stride. */
  phase: number;
  amp: number;
  /** What the feed last said, and when, on `clock()`. */
  tx: number;
  tz: number;
  tyaw: number;
  tsit: number;
  heard: number;
  leaving: boolean;
}

const wrap = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a));

function atHome(i: number, b: Walker): Walker {
  const [x, z] = around(i, RING);
  b.x = b.tx = x;
  b.z = b.tz = z;
  b.yaw = b.tyaw = facingIn(i);
  b.speed = 0;
  b.sit = b.tsit = 1;
  b.up = false;
  b.leaving = false;
  b.amp = 0;
  b.heard = -1e9;
  return b;
}

export const bodies: Walker[] = Array.from({ length: SEATS }, (_, i) => atHome(i, { vis: 1, phase: i * 1.7 } as Walker));

/** The night room's word on a seat: where it stands, which way it faces, and how far down onto its
 *  log it is (1 sitting). Never for your own seat, which only your keys move. */
export function heard(seat: number, x: number, z: number, yaw: number, sit: number): void {
  const b = bodies[seat];
  if (!b || seat === stage.me || !Number.isFinite(x + z + yaw + sit)) return;
  const t = clock();
  const gap = t - b.heard;
  b.speed = gap > 0.05 && gap < 2 ? Math.min(9, Math.hypot(x - b.tx, z - b.tz) / gap) : 0;
  if (!b.up && sit < 1) {
    b.up = true;
    b.leaving = false;
    // first heard well away from its log (it got up before you came): it appears where it stands
    const [hx, hz] = around(seat, RING);
    if (Math.hypot(x - hx, z - hz) > 1.5) {
      b.x = x;
      b.z = z;
      b.yaw = yaw;
      b.sit = sit;
      b.vis = 0;
    }
  }
  b.tx = x;
  b.tz = z;
  b.tyaw = yaw;
  b.tsit = Math.min(1, Math.max(0, sit));
  b.heard = t;
}

let table = 0;

/** One frame for every figure that isn't yours. Then everyone's stride. */
export function stepBodies(dtRaw: number): void {
  const dt = Math.min(dtRaw, 0.1);
  const t = clock();
  if (stage.table !== table) {
    table = stage.table;
    bodies.forEach((b, i) => atHome(i, b));
  }
  const live = stage.mode === "night";
  const k = 1 - Math.exp(-10 * dt);
  for (let i = 0; i < SEATS; i++) {
    const b = bodies[i] as Walker;
    if (i !== stage.me) {
      if (b.up && (!live || t - b.heard > QUIET)) b.leaving = true;
      if (b.leaving) {
        b.vis = Math.max(0, b.vis - dt * 3);
        if (b.vis === 0) atHome(i, b);
      } else if (b.up) {
        b.x += (b.tx - b.x) * k;
        b.z += (b.tz - b.z) * k;
        b.yaw = wrap(b.yaw + wrap(b.tyaw - b.yaw) * k);
        b.sit += (b.tsit - b.sit) * k;
        if (t - b.heard > 0.6) b.speed *= Math.exp(-6 * dt);
        b.vis = Math.min(1, b.vis + dt * 3);
        // back down on its own log: drawn from the log again
        const [hx, hz] = around(i, RING);
        if (b.tsit >= 1 && b.sit > 0.97 && Math.hypot(b.x - hx, b.z - hz) < 0.2) atHome(i, b);
      } else b.vis = Math.min(1, b.vis + dt * 3);
    }
    b.amp += (Math.min(1.2, b.speed / 4.5) * (1 - b.sit) - b.amp) * (1 - Math.exp(-8 * dt));
    b.phase += dt * (4 + b.speed * 1.3);
  }
}

/** How far seat j's figure stands from seat i's. */
export const apart = (i: number, j: number): number => {
  const a = bodies[i];
  const b = bodies[j];
  return a && b ? Math.hypot(a.x - b.x, a.z - b.z) : Infinity;
};

if (import.meta.env.MODE === "development") Object.assign(window, { __bodies: bodies, __heard: heard });

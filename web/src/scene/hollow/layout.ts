// The Hollow: the clearing where you walk between games. Metres, +y up, the Owl's dead tree at the
// origin.
//
// Six fire rings stand on a circle around the tree, one per open table. The notice board, the well,
// the mask stall and the Hall of Records stand on a wider circle beyond them, and the square's own
// cottages close the clearing in. You come in from the south, past the notice board.
//
// A ring has its own frame: +z points at the tree. Seat i sits at angle π + i·24° around the ring's
// fire, measured in that frame from +z toward +x, so seat 1 is on the far side and the gap between
// seats 8 and 9 faces the tree. That gap is the way in.
import { SEATS } from "@howl/shared/rules.ts";
import { COTTAGE, facingIn, HOME, LOG_TOP, around } from "../layout.ts";
import type { PropsAt } from "../square.tsx";

export const SLOTS = 6;
/** The fire rings' circle. */
export const SLOT_R = 16;
/** Nobody walks further from the tree than this. */
export const BOUND = 29;
export const SEAT_R = 4.2;
export const LANTERN_R = 5.1;
export const STUMP_TOP = LOG_TOP;
/** The square's hearth, scaled down for a camp fire. */
export const HEARTH = 0.55;
/** How close you stand to use a ring, and a landmark. */
export const NEAR_RING = 7.2;
export const NEAR_MARK = 3.4;

export const slotAngle = (k: number): number => Math.PI / 6 + (k * Math.PI) / 3;
export function slotCentre(k: number): [number, number] {
  const a = slotAngle(k);
  return [Math.sin(a) * SLOT_R, Math.cos(a) * SLOT_R];
}
/** The y-rotation of ring k's frame: its +z toward the tree. */
export const ringYaw = (k: number): number => slotAngle(k) + Math.PI;

/** A point in ring k's frame, in the world. */
export function inRing(k: number, lx: number, lz: number): [number, number] {
  const R = ringYaw(k);
  const [cx, cz] = slotCentre(k);
  const c = Math.cos(R);
  const s = Math.sin(R);
  return [cx + lx * c + lz * s, cz - lx * s + lz * c];
}
/** A world point in ring k's frame. */
export function toRing(k: number, x: number, z: number): [number, number] {
  const R = ringYaw(k);
  const [cx, cz] = slotCentre(k);
  const ex = x - cx;
  const ez = z - cz;
  const c = Math.cos(R);
  const s = Math.sin(R);
  return [ex * c - ez * s, ex * s + ez * c];
}

/** Seat i's angle in its ring's frame. */
export const seatPhi = (i: number): number => Math.PI + (i * Math.PI * 2) / SEATS;

/** Seat i of ring k, `r` metres from the ring's fire, and the y-rotation that faces it in. */
export function ringSeat(k: number, i: number, r = SEAT_R): { x: number; z: number; ry: number } {
  const a = ringYaw(k) + seatPhi(i);
  const [cx, cz] = slotCentre(k);
  return { x: cx + Math.sin(a) * r, z: cz + Math.cos(a) * r, ry: a + Math.PI };
}

/** The ring's sign, beside the way in. */
export const SIGN_AT: [number, number] = [1.7, 6.3];

/* --- the landmarks ------------------------------------------------------------------------------ */

const onRim = (deg: number, r = 26): { x: number; z: number; ry: number } => {
  const a = (deg * Math.PI) / 180;
  return { x: Math.sin(a) * r, z: Math.cos(a) * r, ry: a + Math.PI };
};

export type Mark = "board" | "well" | "stall" | "hall" | "owl";
export const MARKS: Record<Mark, { x: number; z: number; ry: number }> = {
  board: onRim(-12),
  well: onRim(60),
  stall: onRim(-60),
  hall: onRim(180),
  owl: { x: 0, z: 0, ry: 0 },
};
/** Where you stand to use each one: a step in front of it, toward the tree. */
export function markFront(m: Mark): [number, number] {
  const p = MARKS[m];
  if (m === "owl") return [0, 1.6];
  const d = m === "hall" ? 3.4 : m === "stall" ? 1.9 : m === "well" ? 1.7 : 1.0;
  return [p.x + Math.sin(p.ry) * d, p.z + Math.cos(p.ry) * d];
}

/** A point `off` to the landmark's right and `fwd` toward the tree, in its own frame. */
function beside(m: Mark, off: number, fwd: number): { x: number; z: number; ry: number } {
  const p = MARKS[m];
  const c = Math.cos(p.ry);
  const s = Math.sin(p.ry);
  return { x: p.x + off * c + fwd * s, z: p.z - off * s + fwd * c, ry: p.ry };
}
/** The landmarks' signposts, facing the tree. The board is its own sign. */
export const SIGNS = { well: beside("well", 2.3, 0.5), stall: beside("stall", -2.4, 0.9), hall: beside("hall", 5.3, 2.2) };

/** Where you come in, facing the tree, off the doorstep of the first cottage. */
export const SPAWN = { x: 0, z: 23, yaw: Math.PI };

/** The trodden paths, as straight runs (x1, z1, x2, z2): from the Owl's tree to every ring's way in
 *  and to the well, the stall and the hall; in from the south; and a spur to the notice board, which
 *  stands too near the last ring for a path of its own from the tree. */
export const PATHS: readonly [number, number, number, number][] = (() => {
  const out: [number, number, number, number][] = [];
  const out1 = (a: number, r: number): [number, number] => [Math.sin(a) * r, Math.cos(a) * r];
  for (let k = 0; k < SLOTS; k++) {
    const [x1, z1] = out1(slotAngle(k), 1.4);
    const [x2, z2] = inRing(k, 0, 6.6);
    out.push([x1, z1, x2, z2]);
  }
  for (const m of ["well", "stall", "hall"] as const) {
    const [x1, z1] = out1(Math.atan2(MARKS[m].x, MARKS[m].z), 1.4);
    const [x2, z2] = markFront(m);
    out.push([x1, z1, x2, z2]);
  }
  out.push([0, 1.4, 0, 31]);
  const [bx, bz] = markFront("board");
  out.push([0, bz - 2.6, bx, bz]);
  return out;
})();

/** How far (x, z) is from the nearest path's middle. */
export function offPath(x: number, z: number): number {
  let best = Infinity;
  for (const [x1, z1, x2, z2] of PATHS) {
    const dx = x2 - x1;
    const dz = z2 - z1;
    const f = Math.max(0, Math.min(1, ((x - x1) * dx + (z - z1) * dz) / (dx * dx + dz * dz)));
    best = Math.min(best, Math.hypot(x - x1 - dx * f, z - z1 - dz * f));
  }
  return best;
}

export const HOLLOW_PROPS: PropsAt = {
  well: { x: MARKS.well.x, z: MARKS.well.z },
  board: MARKS.board,
  tree: { x: 0, z: 0 },
  perch: { x: -0.9, y: 5.15, z: 0.35 },
};

/** The square's cottages, as they stand. */
export const COTTAGES = Array.from({ length: SEATS }, (_, i) => {
  const [x, z] = around(i, HOME);
  return { x, z, ry: facingIn(i), w: COTTAGE.w, d: COTTAGE.d };
});

/** Where grass doesn't grow: under the fires, in front of the landmarks, on the paths. */
export function bare(x: number, z: number): boolean {
  if (offPath(x, z) < 0.9) return true;
  for (let k = 0; k < SLOTS; k++) {
    const [cx, cz] = slotCentre(k);
    if (Math.hypot(x - cx, z - cz) < 6.4) return true;
  }
  for (const m of ["board", "well", "stall", "hall"] as const) {
    const p = MARKS[m];
    if (Math.hypot(x - p.x, z - p.z) < (m === "hall" ? 5.2 : 2.8)) return true;
  }
  return Math.hypot(x, z) < 3.2;
}

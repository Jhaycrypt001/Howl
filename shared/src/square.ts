// The village square at Night, in metres: where everything stands. The bonfire is the origin and +y
// is up.
//
// Shared because the browser draws the square and walks you round it, and the server walks the bots
// round the same square (server/src/night): a cottage the server steers a bot past has to be the
// cottage you see.
//
// Seat i sits on a ring around the fire at angle i·(2π/15), measured from +z toward +x, so seat 1
// (index 0) faces the default camera and the seats run clockwise seen from above. Every seat has
// its cottage straight behind it, its window facing the fire: a seat's lit window is that seat's
// seal, readable from anywhere in the square.
import { SEATS } from "./rules.ts";

export const RING = 9; // the log seats
export const HOME = 34; // the cottages

export const seatAngle = (i: number): number => (i / SEATS) * Math.PI * 2;
/** Point on a circle at seat i's angle. */
export const around = (i: number, r: number): [number, number] => {
  const a = seatAngle(i);
  return [Math.sin(a) * r, Math.cos(a) * r];
};
/** The y-rotation that turns an object's +z toward the fire, from seat i's angle. */
export const facingIn = (i: number): number => seatAngle(i) + Math.PI;

/** A point given in seat i's own frame (+z toward the fire, +x to the seat's left as it faces the
 *  fire), centred `r` metres out from the fire, in world coordinates. */
export function inSeatFrame(i: number, r: number, lx: number, ly: number, lz: number): [number, number, number] {
  const ry = facingIn(i);
  const [cx, cz] = around(i, r);
  const c = Math.cos(ry);
  const s = Math.sin(ry);
  return [cx + lx * c + lz * s, ly, cz - lx * s + lz * c];
}

/** A cottage, in its own frame: door and window on the +z wall, facing the fire. */
export const COTTAGE = {
  w: 4.6,
  h: 2.6,
  d: 3.8,
  ridge: 4.35,
  /** The window, beside the door. */
  window: { x: -1.1, y: 1.45, z: 1.92 },
  /** The top of the chimney, where the smoke comes from. */
  chimney: { x: 1.45, y: 5.25, z: -0.75 },
};

/** The log seats: how high a seated figure's hips are. */
export const LOG_TOP = 0.46;
/** Where a figure's feet are once it's up: far enough in front of its log to clear it. */
export const STAND = 0.66;

/** The Owl's dead tree, between seats 7 and 8 at the edge of the square, and its perch. */
export const OWL_TREE = { x: Math.sin(2.72) * 19, z: Math.cos(2.72) * 19 };
export const OWL_PERCH = { x: OWL_TREE.x - 0.9, y: 5.15, z: OWL_TREE.z + 0.35 };
/** The well, near seat 6, and the notice board, near seat 11. */
export const WELL = { x: Math.sin(2.05) * 20, z: Math.cos(2.05) * 20 };
export const BOARD = { x: Math.sin(4.32) * 19.5, z: Math.cos(4.32) * 19.5, ry: 4.32 + Math.PI };

/** Seeded random, so every browser grows the same forest. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Where each cottage stands, a little askew and a little different in size. The drawing and the
 *  walls you bump into both come from this, so they can't disagree. */
export const COTTAGE_AT: readonly { x: number; z: number; ry: number; s: number; sy: number }[] = (() => {
  const r = rng(41);
  return Array.from({ length: SEATS }, (_, i) => {
    const [x, z] = around(i, HOME);
    const ry = facingIn(i) + (r() - 0.5) * 0.12;
    const s = 0.92 + r() * 0.16;
    return { x, z, ry, s, sy: 0.95 + r() * 0.12 };
  });
})();

/** Your cottage's door, a step out from it: where your card waits during the Night. */
export function doorstep(i: number, out = 1.1): { x: number; z: number; ry: number } {
  const c = COTTAGE_AT[i] as (typeof COTTAGE_AT)[number];
  const lx = 0.75 * c.s;
  const lz = (COTTAGE.d / 2) * c.s + out;
  const co = Math.cos(c.ry);
  const si = Math.sin(c.ry);
  return { x: c.x + lx * co + lz * si, z: c.z - lx * si + lz * co, ry: c.ry };
}

/** How far out you can walk at Night: past the cottages, not into the pines. */
export const SQUARE_BOUND = 40;

/* --- what you can't walk through ------------------------------------------------------------ */

/** A solid on the ground: a circle, or a box turned ry. Low ones (the hearth's stones, the logs) a
 *  camera may look over. */
export type Solid =
  | { kind: "circle"; x: number; z: number; r: number; low: boolean }
  | { kind: "box"; x: number; z: number; w: number; d: number; ry: number; low: boolean };

/** The square's solids: the hearth's stones, the logs, the well, the board, the Owl's tree, and
 *  every cottage as it stands, a little askew. */
export const SQUARE_SOLIDS: readonly Solid[] = [
  { kind: "circle", x: 0, z: 0, r: 1.95, low: true },
  ...Array.from({ length: SEATS }, (_, i): Solid => {
    const [x, z] = around(i, RING);
    return { kind: "box", x, z, w: 1.6, d: 0.56, ry: facingIn(i), low: true };
  }),
  { kind: "circle", x: WELL.x, z: WELL.z, r: 1.32, low: false },
  { kind: "box", x: BOARD.x, z: BOARD.z, w: 2.4, d: 0.36, ry: BOARD.ry, low: false },
  { kind: "circle", x: OWL_TREE.x, z: OWL_TREE.z, r: 0.62, low: false },
  ...COTTAGE_AT.map((c): Solid => ({ kind: "box", x: c.x, z: c.z, w: COTTAGE.w * c.s, d: COTTAGE.d * c.s, ry: c.ry, low: false })),
];

/** Pushes a body of radius r out of every solid it overlaps, then back inside the square. The
 *  browser has its own (web hollow/collide.ts, which also knows the Hollow); this is the server's. */
export function pushOut(b: { x: number; z: number }, r: number, solids: readonly Solid[] = SQUARE_SOLIDS): void {
  for (const s of solids) {
    if (s.kind === "circle") {
      const dx = b.x - s.x;
      const dz = b.z - s.z;
      const min = s.r + r;
      const d = Math.hypot(dx, dz);
      if (d >= min) continue;
      if (d < 1e-6) b.x = s.x + min;
      else {
        b.x = s.x + (dx / d) * min;
        b.z = s.z + (dz / d) * min;
      }
      continue;
    }
    const c = Math.cos(s.ry);
    const sn = Math.sin(s.ry);
    const hw = s.w / 2;
    const hd = s.d / 2;
    const ex = b.x - s.x;
    const ez = b.z - s.z;
    let lx = ex * c - ez * sn;
    let lz = ex * sn + ez * c;
    if (Math.abs(lx) > hw + r || Math.abs(lz) > hd + r) continue;
    const fx = Math.max(-hw, Math.min(hw, lx));
    const fz = Math.max(-hd, Math.min(hd, lz));
    const d = Math.hypot(lx - fx, lz - fz);
    if (d >= r) continue;
    if (d > 1e-6) {
      lx = fx + ((lx - fx) / d) * r;
      lz = fz + ((lz - fz) / d) * r;
    } else {
      // inside: out through the nearest face
      const m = Math.min(hw - lx, hw + lx, hd - lz, hd + lz);
      if (m === hw - lx) lx = hw + r;
      else if (m === hw + lx) lx = -hw - r;
      else if (m === hd - lz) lz = hd + r;
      else lz = -hd - r;
    }
    b.x = s.x + lx * c + lz * sn;
    b.z = s.z - lx * sn + lz * c;
  }
  const d = Math.hypot(b.x, b.z);
  const max = SQUARE_BOUND - r;
  if (d > max) {
    b.x *= max / d;
    b.z *= max / d;
  }
}

// What you can't walk through, in the Hollow and in a village square at Night, and what the camera
// won't pass through. The shapes and the push-out follow Crownfall's realm collider (MIT): circles
// and turned boxes on the ground plane, a body as a circle pushed out of each in turn.
//
// A ring's shapes belong to its slot and count only while a table burns there. The square's are
// always there: the hearth, fifteen logs, the well, the board, the Owl's tree, fifteen cottages.
import { SEATS } from "@howl/shared/rules.ts";
import { SQUARE_BOUND, SQUARE_SOLIDS } from "../layout.ts";
import {
  BOUND,
  COTTAGES,
  HEARTH,
  inRing,
  LANTERN_R,
  MARKS,
  ringSeat,
  ringYaw,
  SEAT_R,
  SIGN_AT,
  SIGNS,
  SLOTS,
  slotCentre,
} from "./layout.ts";

/** Which place's shapes. */
export type World = "hollow" | "square";

interface Circle {
  box: false;
  /** Below head height: the camera may pass over it. */
  low: boolean;
  x: number;
  z: number;
  r: number;
  /** The ring slot this belongs to, or -1 for always. */
  slot: number;
}
interface Box {
  box: true;
  low: boolean;
  x: number;
  z: number;
  hw: number;
  hd: number;
  c: number;
  s: number;
  slot: number;
}
type Shape = Circle | Box;

const SHAPES: Record<World, Shape[]> = { hollow: [], square: [] };
const BOUNDS: Record<World, number> = { hollow: BOUND, square: SQUARE_BOUND };
/** Where `circle` and `box` add to while the shapes are laid out below. */
let shapes = SHAPES.hollow;
const circle = (x: number, z: number, r: number, slot = -1, low = slot >= 0) => shapes.push({ box: false, low, x, z, r, slot });
const box = (x: number, z: number, w: number, d: number, ry: number, slot = -1, low = slot >= 0) =>
  shapes.push({ box: true, low, x, z, hw: w / 2, hd: d / 2, c: Math.cos(ry), s: Math.sin(ry), slot });

// the Owl's tree, the well, the board, the stall, the hall, the cottages
circle(0, 0, 0.62);
circle(MARKS.well.x, MARKS.well.z, 1.38);
box(MARKS.board.x, MARKS.board.z, 2.4, 0.36, MARKS.board.ry);
{
  const s = MARKS.stall;
  box(s.x - Math.sin(s.ry) * 0.3, s.z - Math.cos(s.ry) * 0.3, 3.4, 1.9, s.ry);
}
// the hall faces the tree from due north, so its own z is the world's: walls and porch together
box(MARKS.hall.x, MARKS.hall.z - 0.55, 8.4, 5.7, MARKS.hall.ry);
for (const c of COTTAGES) box(c.x, c.z, c.w, c.d, c.ry);
for (const s of Object.values(SIGNS)) box(s.x, s.z, 1.1, 0.2, s.ry);

// every ring: the hearth, fifteen stumps and their lanterns, the sign
for (let k = 0; k < SLOTS; k++) {
  const [cx, cz] = slotCentre(k);
  circle(cx, cz, 1.55 * HEARTH + 0.45, k);
  for (let i = 0; i < SEATS; i++) {
    const p = ringSeat(k, i, SEAT_R);
    circle(p.x, p.z, 0.3, k);
    const l = ringSeat(k, i, LANTERN_R);
    circle(l.x, l.z, 0.08, k);
  }
  const [sx, sz] = inRing(k, SIGN_AT[0], SIGN_AT[1]);
  box(sx, sz, 1.1, 0.2, ringYaw(k), k);
}

// the square: the hearth's stones, the logs (low enough to look over), the well, the board, the
// Owl's tree, and every cottage as it stands, a little askew
// (one list, shared with the server, which walks the bots round the same square)
shapes = SHAPES.square;
for (const s of SQUARE_SOLIDS) {
  if (s.kind === "circle") circle(s.x, s.z, s.r, -1, s.low);
  else box(s.x, s.z, s.w, s.d, s.ry, -1, s.low);
}
shapes = SHAPES.hollow;

/** Which ring slots have a fire: bit k for slot k. */
let live = 0;
export function setLiveSlots(mask: number): void {
  live = mask;
}
const counts = (s: Shape): boolean => s.slot < 0 || ((live >> s.slot) & 1) === 1;

export interface Body {
  x: number;
  z: number;
}

/** Pushes a body of radius r out of every shape it overlaps, and back inside the clearing. */
function pushOut(b: Body, r: number, world: World): void {
  for (const s of SHAPES[world]) {
    if (!counts(s)) continue;
    if (!s.box) {
      const dx = b.x - s.x;
      const dz = b.z - s.z;
      const min = s.r + r;
      const d2 = dx * dx + dz * dz;
      if (d2 >= min * min) continue;
      const d = Math.sqrt(d2);
      if (d < 1e-6) {
        b.x = s.x + min;
        continue;
      }
      b.x = s.x + (dx / d) * min;
      b.z = s.z + (dz / d) * min;
      continue;
    }
    // into the box's own frame
    const ex = b.x - s.x;
    const ez = b.z - s.z;
    let lx = ex * s.c - ez * s.s;
    let lz = ex * s.s + ez * s.c;
    if (Math.abs(lx) > s.hw + r || Math.abs(lz) > s.hd + r) continue;
    const fx = Math.max(-s.hw, Math.min(s.hw, lx));
    const fz = Math.max(-s.hd, Math.min(s.hd, lz));
    const dx = lx - fx;
    const dz = lz - fz;
    const d2 = dx * dx + dz * dz;
    if (d2 >= r * r) continue;
    if (d2 > 1e-9) {
      const d = Math.sqrt(d2);
      lx = fx + (dx / d) * r;
      lz = fz + (dz / d) * r;
    } else {
      // inside: out through the nearest face
      const px = s.hw - lx;
      const nx = s.hw + lx;
      const pz = s.hd - lz;
      const nz = s.hd + lz;
      const m = Math.min(px, nx, pz, nz);
      if (m === px) lx = s.hw + r;
      else if (m === nx) lx = -s.hw - r;
      else if (m === pz) lz = s.hd + r;
      else lz = -s.hd - r;
    }
    b.x = s.x + lx * s.c + lz * s.s;
    b.z = s.z - lx * s.s + lz * s.c;
  }
  const d = Math.hypot(b.x, b.z);
  const max = BOUNDS[world] - r;
  if (d > max) {
    b.x *= max / d;
    b.z *= max / d;
  }
}

/** Moves a body by (dx, dz), sliding along whatever it meets. */
export function moveBody(b: Body, dx: number, dz: number, r: number, world: World = "hollow"): void {
  // in steps no longer than the body is wide, so nothing thin is stepped over
  const len = Math.hypot(dx, dz);
  const n = Math.max(1, Math.ceil(len / (r * 0.8)));
  for (let i = 0; i < n; i++) {
    b.x += dx / n;
    b.z += dz / n;
    pushOut(b, r, world);
    pushOut(b, r, world);
  }
}

/** Is anything solid within r of this point? The clearing's edge isn't: the camera may look in
 *  from over the cottages' doorsteps. `tall` asks only about what stands above head height (the
 *  rings' stumps, stakes and signs are all below it), which is what the camera has to dodge. */
export function solid(x: number, z: number, r: number, tall = false, world: World = "hollow"): boolean {
  for (const s of SHAPES[world]) {
    if (tall && s.low) continue;
    if (!counts(s)) continue;
    if (!s.box) {
      const min = s.r + r;
      if ((x - s.x) ** 2 + (z - s.z) ** 2 < min * min) return true;
      continue;
    }
    const ex = x - s.x;
    const ez = z - s.z;
    const lx = ex * s.c - ez * s.s;
    const lz = ex * s.s + ez * s.c;
    const dx = lx - Math.max(-s.hw, Math.min(s.hw, lx));
    const dz = lz - Math.max(-s.hd, Math.min(s.hd, lz));
    if (dx * dx + dz * dz < r * r) return true;
  }
  return false;
}

/** The nearest spot to (x, z) where a body of radius r stands clear, searching outward in rings. */
export function nearestFree(x: number, z: number, r: number, world: World = "hollow"): [number, number] {
  const ok = (px: number, pz: number) => Math.hypot(px, pz) <= BOUNDS[world] - r && !solid(px, pz, r, false, world);
  if (ok(x, z)) return [x, z];
  for (let ring = 1; ring <= 14; ring++) {
    const d = ring * 0.6;
    const n = 8 + ring * 4;
    for (let j = 0; j < n; j++) {
      const a = (j / n) * Math.PI * 2;
      const px = x + Math.sin(a) * d;
      const pz = z + Math.cos(a) * d;
      if (ok(px, pz)) return [px, pz];
    }
  }
  return [x, z];
}

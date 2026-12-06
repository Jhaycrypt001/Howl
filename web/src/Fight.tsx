import { useEffect, useRef, useState } from "react";
import { MOONS, MOON_WEIGHTS, SEATS, WOLVES } from "@howl/shared/rules.ts";
import { RIG } from "./rig.gen.ts";
import { WOLF } from "./wolf.gen.ts";

/* The fight.
 *
 * Between the hero and "How a night goes", the wanderer from the hero art fights a werewolf. Each
 * screen of scroll plays one move, and the five moves carry the rules of the game in their captions.
 *
 * None of it is a video or a sprite sheet. scripts/rig-wanderer.mjs cuts the turnaround drawing
 * into parts: a front, a side and a back body, three arms and a capelet. This file poses those
 * parts live:
 *   - Arms swing on a nine-slice spine, so an elbow can bend.
 *   - The robe below the waist is drawn in strips, so it can crouch and flare.
 *   - A turn cross-fades between the drawings while squashing them. That is how a flat drawing
 *     reads as turning.
 * The wolf is one cutout (scripts/cut-wolf.mjs). It lunges and recoils as a whole.
 *
 * The whole fight is a pure function of one number: the playhead T, in seconds, from 0 to 11.6.
 * Every pose, impact, spark and camera shake is computed from T and nothing else. Scrolling back
 * up therefore plays it backwards, and a reload mid-section lands on the right frame.
 *
 * Scroll does not drive T directly, because dragging a punch frame by frame under a thumb looks
 * like a slideshow. Instead it picks a TARGET: the end of the move you have scrolled to. T then
 * chases that target at the moves' own speed, a little faster when it is far behind. Only the
 * ambient things (embers, fog, breathing) run on the wall clock.
 *
 * With reduced motion on, T jumps straight to each move's final pose, and nothing shakes, flashes
 * or trails.
 */

/* --- the words ------------------------------------------------------------------------------ */

const WORDS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine",
  "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen",
  "nineteen", "twenty"];
const word = (n: number) => WORDS[n] ?? String(n);
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const pts = (n: number) => `${n} point${n === 1 ? "" : "s"}`;
const two = (n: number) => String(n).padStart(2, "0");

interface Beat { readonly end: number; readonly move: string; readonly title: string; readonly body: string }

/** Every number in these captions is imported from the rules the contract is tested against. */
const BEATS: readonly Beat[] = [
  {
    end: 1.5, move: "Guard",
    title: `${cap(word(WOLVES))} of the ${word(SEATS)} are wolves.`,
    body: `The chain deals ${WOLVES} wolf cards among ${SEATS} seats. The wolves know each other. `
      + "Everyone else knows only their own card.",
  },
  {
    end: 3.6, move: "Lantern Thrust",
    title: "Strike on the first moon.",
    body: `A hit on a wolf is worth ${pts(MOON_WEIGHTS[0])} on Moon 1. Every vote is sealed, so `
      + "nobody can follow your lead.",
  },
  {
    end: 6.2, move: "Turning Cut",
    title: "The wolves strike back.",
    body: "They are paid for every villager they fool. A hit on Moon 2 is worth "
      + `${pts(MOON_WEIGHTS[1])}.`,
  },
  {
    end: 8.9, move: "Moonfall",
    title: "Last moon. Last chance.",
    body: `A hit on Moon ${MOONS} is worth ${pts(MOON_WEIGHTS[2])}. Then the voting is over for good.`,
  },
  {
    end: 11.6, move: "Dawn Breaker",
    title: "Dawn opens every card at once.",
    body: "Everyone finds out at the same moment whether they were right.",
  },
];
const T_END = 11.6;
/** Where in the pinned scroll each of moves 2-5 is triggered, as a fraction of it. The guard
 *  plays as the section arrives, before it pins. */
const STARTS = [0.1, 0.3, 0.5, 0.7] as const;
/** The closing button appears once the night has split open. */
const T_CTA = 11.0;

/* --- the choreography -------------------------------------------------------------------------
 * One track per pose channel: [time, value, ease into this key]. The ease defaults to "io".
 * Units: x/wx in D (the spacing between the fighters), y in figure heights, angles in radians,
 * face in turns (0 front, 0.25 facing right, 0.5 back, 0.75 facing left). */

type Ease = "lin" | "out" | "in" | "io" | "snap" | "back";
type Key = readonly [number, number, Ease?];
type Track = readonly Key[];

const EASE: Record<Ease, (t: number) => number> = {
  lin: (t) => t,
  out: (t) => 1 - (1 - t) ** 3,
  in: (t) => t ** 3,
  io: (t) => (t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2),
  snap: (t) => 1 - (1 - t) ** 5,
  back: (t) => 1 + 2.70158 * (t - 1) ** 3 + 1.70158 * (t - 1) ** 2,
};

const TR = {
  // --- the wanderer
  face: [[0, 0], [1.5, 0], [1.85, 0.25], [3.95, 0.25], [4.5, 1.25], [6.6, 1.25], [6.9, 1], [8.95, 1],
    [9.2, 1.25]],
  x: [[0, 0], [1.9, 0], [2.2, -0.05], [2.35, 0.42, "snap"], [2.45, 0.42], [3.2, 0.2], [3.7, 0.2],
    [3.92, 0.08, "out"], [4.1, 0.1], [4.55, 0.4], [4.61, 0.4], [5.6, 0.15], [6.2, 0.15],
    [6.31, 0.4, "snap"], [6.45, 0.33, "out"], [6.54, 0.55, "snap"], [6.95, 0.5], [7.24, 0.68, "lin"],
    [7.9, 0.6, "out"], [8.6, 0.2], [9.5, 0.1], [9.85, 0.1], [10.1, 1.22, "snap"], [10.22, 1.22],
    [10.8, 1.16, "out"]],
  y: [[0, 0], [6.95, 0], [7.12, -0.3, "out"], [7.24, 0, "in"]],
  crouch: [[0, 0], [0.4, 0], [1.3, 0.35], [1.9, 0.35], [2.2, 0.5], [2.35, 0.22, "snap"], [2.45, 0.22],
    [3.0, 0.35], [3.7, 0.35], [3.92, 0.85, "snap"], [4.0, 0.85], [4.5, 0.3], [4.61, 0.3], [5.4, 0.35],
    [6.2, 0.35], [6.31, 0.25, "snap"], [6.45, 0.4, "out"], [6.54, 0.22, "snap"], [6.7, 0.35],
    [6.95, 0.7], [7.05, 0, "snap"], [7.24, 0, "lin"], [7.29, 0.9, "snap"], [7.9, 0.35], [9.2, 0.35],
    [9.5, 0.75], [9.85, 0.75], [10.05, 0.2, "snap"], [10.22, 0.2], [10.8, 0.4, "out"]],
  lean: [[0, 0], [1.9, 0], [2.2, -0.06], [2.35, 0.1, "snap"], [2.45, 0.1], [3.0, 0.03], [3.7, 0.03],
    [3.92, -0.12, "snap"], [4.2, 0.05], [4.55, 0.1], [4.61, 0.1], [5.4, 0.03], [6.2, 0.03],
    [6.31, 0.14, "snap"], [6.45, 0.06, "out"], [6.54, 0.16, "snap"], [6.9, 0], [7.05, 0, "lin"],
    [7.24, 0.08, "lin"], [7.29, 0.12, "snap"], [7.9, 0.02], [9.5, -0.08], [9.85, -0.08],
    [10.05, 0.2, "snap"], [10.22, 0.2], [10.8, 0.04, "out"]],
  hem: [[0, 0], [2.2, 0.06], [2.4, 0.25, "out"], [3.2, 0], [4.0, 0.1], [4.3, 0.45], [5.0, 0.05],
    [6.3, 0.15], [6.6, 0.05], [7.12, 0.35, "out"], [7.29, 0.5, "snap"], [8.0, 0], [9.5, 0.1],
    [10.1, 0.6, "snap"], [11.0, 0.05]],
  // Front arms: a raise swings the arm outward and up; a bend lifts the forearm further.
  aL: [[0, 0], [0.3, 0], [1.3, 0.85, "back"], [1.6, 0.85], [1.85, 0.5], [3.95, 0.5], [4.2, 1.35, "out"],
    [4.45, 1.1], [6.6, 0.85], [6.92, 0.85], [7.05, 2.75, "snap"], [7.14, 2.7], [7.24, 1.2, "in"],
    [7.3, 1.0, "out"], [7.9, 0.85]],
  aR: [[0, 0], [0.3, 0], [1.3, 0.55, "back"], [1.6, 0.55], [1.85, 0.4], [3.95, 0.4], [4.2, 1.35, "out"],
    [4.45, 1.1], [6.6, 0.55], [6.92, 0.55], [7.05, 2.75, "snap"], [7.14, 2.7], [7.24, 1.2, "in"],
    [7.3, 1.0, "out"], [7.9, 0.55]],
  bL: [[0, 0], [0.3, 0], [1.3, 0.9, "back"], [3.95, 0.9], [4.2, 0, "out"], [6.6, 0.4], [6.92, 0.9],
    [7.05, 0.1, "snap"], [7.24, 0, "lin"], [7.9, 0.9]],
  bR: [[0, 0], [0.3, 0], [1.3, 1.0, "back"], [3.95, 1.0], [4.2, 0, "out"], [6.6, 0.4], [6.92, 1.0],
    [7.05, 0.1, "snap"], [7.24, 0, "lin"], [7.9, 1.0]],
  // The near arm in profile: positive swings it forward, the way the figure faces.
  aS: [[0, 0.3], [1.5, 0.3], [1.85, 0.7], [2.2, -0.5], [2.33, 1.62, "snap"], [2.45, 1.62], [2.9, 1.0],
    [3.7, 1.0], [3.92, 0.4, "out"], [4.3, 1.4], [4.55, 1.75, "snap"], [4.61, 1.75], [5.2, 1.0],
    [6.2, 1.0], [6.25, 0.2, "out"], [6.31, 1.6, "snap"], [6.45, 0.3, "out"], [6.54, 1.68, "snap"],
    [6.7, 1.1], [8.95, 0.6], [9.2, 0.8], [9.5, -0.9], [9.85, -0.95], [10.05, 2.2, "snap"], [10.22, 2.2],
    [10.9, 0.5]],
  bS: [[0, 0.4], [1.85, 0.9], [2.2, 1.3], [2.33, 0, "snap"], [2.45, 0], [2.9, 0.7], [3.7, 0.7],
    [3.92, 0.3], [4.3, 0], [4.61, 0], [5.2, 0.7], [6.2, 0.7], [6.25, 1.3, "out"], [6.31, 0, "snap"],
    [6.45, 1.3, "out"], [6.54, 0, "snap"], [6.7, 0.6], [9.2, 0.6], [9.5, 0.3], [10.05, 0, "snap"],
    [10.9, 0.5]],
  // Light gathering in the striking hand, and the lantern light on the ground.
  glow: [[0, 0], [1.6, 0], [2.25, 0.9, "in"], [2.37, 1, "lin"], [3.0, 0.25, "out"], [4.2, 0.3],
    [4.5, 0.8, "in"], [5.2, 0.25, "out"], [6.2, 0.3], [6.3, 0.9, "snap"], [6.6, 0.6], [7.05, 1],
    [7.8, 0.3, "out"], [9.2, 0.3], [9.85, 1, "in"], [10.1, 1], [10.9, 0.4, "out"]],
  light: [[0, 0], [1.0, 1, "out"], [7.24, 1], [7.3, 1.35, "snap"], [7.9, 1], [10.08, 1],
    [10.12, 1.4, "snap"], [11.4, 1.1, "out"]],
  // --- the wolf
  wx: [[0, 0], [1.3, -0.05], [2.2, -0.08], [2.45, -0.08], [2.75, 0.35, "snap"], [3.4, 0.15], [3.6, 0.15],
    [3.75, 0.22, "out"], [3.95, -0.3, "snap"], [4.3, -0.15], [4.55, -0.1], [4.61, -0.1],
    [4.95, 0.4, "snap"], [5.8, 0], [6.2, -0.02], [6.32, -0.02], [6.42, 0.12, "snap"], [6.55, 0.12],
    [6.7, 0.3, "snap"], [7.25, 0.3], [7.3, 0.3], [7.6, 0.55, "snap"], [8.6, 0.3], [9.2, 0.3],
    [9.6, 0.42], [9.95, -0.1, "snap"], [10.08, -0.1]],
  wlean: [[0, 0], [1.3, 0.05], [2.2, 0.05], [2.45, 0.05], [2.6, -0.3, "snap"], [3.3, 0.05], [3.6, 0.05],
    [3.75, -0.12, "out"], [3.95, 0.38, "snap"], [4.4, 0], [4.55, 0.05], [4.61, 0.05],
    [4.8, -0.35, "snap"], [5.6, 0.05], [6.32, 0.05], [6.4, -0.15, "snap"], [6.55, -0.12],
    [6.65, -0.3, "snap"], [7.25, -0.1], [7.3, -0.1], [7.45, -0.42, "snap"], [8.4, 0.1], [9.6, -0.1],
    [9.95, 0.45, "snap"], [10.08, 0.45]],
  wcrouch: [[0, 0], [1.3, 0.25], [2.45, 0.25], [2.6, 0.1, "out"], [3.4, 0.35], [3.75, 0.5],
    [3.95, 0.1, "snap"], [4.4, 0.3], [4.95, 0.2], [5.8, 0.35], [7.3, 0.35], [7.4, 0.65, "snap"],
    [8.4, 0.35], [9.6, 0.55], [9.95, 0.1, "snap"], [10.08, 0.1]],
  weye: [[0, 0], [0.5, 0], [0.9, 1, "snap"], [10.3, 1], [11.0, 0.15]],
  // --- the night splitting open
  split: [[0, 0], [10.5, 0], [11.4, 1]],
} satisfies Record<string, Track>;

type Ch = keyof typeof TR;
type Pose = Record<Ch, number>;
const CHANNELS = Object.keys(TR) as Ch[];

function sample(track: Track, t: number): number {
  let prev = track[0] as Key;
  if (t <= prev[0]) return prev[1];
  for (let i = 1; i < track.length; i++) {
    const k = track[i] as Key;
    if (t < k[0]) return prev[1] + (k[1] - prev[1]) * EASE[k[2] ?? "io"]((t - prev[0]) / (k[0] - prev[0]));
    prev = k;
  }
  return prev[1];
}

function poseAt(t: number): Pose {
  const p = {} as Pose;
  for (const c of CHANNELS) p[c] = sample(TR[c], t);
  return p;
}

/** The camera follows the middle of the two fighters, box-filtered over 0.4s so a snap lunge
 *  does not snap the whole world with it. In D, as a pan of the stage. */
function camAt(t: number, follow: number): number {
  let s = 0;
  for (let i = 0; i < 8; i++) {
    const u = t - i * 0.05;
    s += sample(TR.x, u) + sample(TR.wx, u);
  }
  return (s / 16) * follow;
}

type Kind = "hit" | "claw" | "slam" | "final";
interface Ev { readonly t: number; readonly kind: Kind; readonly power: number; readonly seed: number; readonly name?: string }

const EVENTS: readonly Ev[] = [
  { t: 2.37, kind: "hit", power: 1, seed: 11, name: "Lantern Thrust" },
  { t: 3.95, kind: "claw", power: 1, seed: 23 },
  { t: 4.55, kind: "hit", power: 1.15, seed: 37, name: "Turning Cut" },
  { t: 6.32, kind: "hit", power: 0.6, seed: 41 },
  { t: 6.55, kind: "hit", power: 0.8, seed: 53 },
  { t: 7.25, kind: "slam", power: 1.4, seed: 67, name: "Moonfall" },
  { t: 10.08, kind: "final", power: 1.9, seed: 79, name: "Dawn Breaker" },
];
const HIT_COUNT = EVENTS.filter((e) => e.kind !== "claw").length;
/** The dawn breaker's cut, lower left to upper right: the line the night splits along. */
const CUT = (() => { const x = 1, y = -0.5, l = Math.hypot(x, y); return [x / l, y / l] as const; })();

/* --- small maths --------------------------------------------------------------------------- */

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
const smooth = (a: number, b: number, x: number) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A 2D affine matrix in canvas order: (x, y) -> (a x + c y + e, b x + d y + f). */
type M = readonly [number, number, number, number, number, number];
const mul = (A: M, B: M): M => [
  A[0] * B[0] + A[2] * B[1], A[1] * B[0] + A[3] * B[1],
  A[0] * B[2] + A[2] * B[3], A[1] * B[2] + A[3] * B[3],
  A[0] * B[4] + A[2] * B[5] + A[4], A[1] * B[4] + A[3] * B[5] + A[5],
];
const tr = (x: number, y: number): M => [1, 0, 0, 1, x, y];
const sc = (x: number, y: number): M => [x, 0, 0, y, 0, 0];
const rot = (a: number): M => { const c = Math.cos(a), s = Math.sin(a); return [c, s, -s, c, 0, 0]; };
/** Leans everything above the origin sideways: positive tips the top to the right. */
const shear = (k: number): M => [1, 0, -k, 1, 0, 0];
const ap = (m: M, x: number, y: number): [number, number] => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
type Ctx = CanvasRenderingContext2D;
const setT = (g: Ctx, m: M) => g.setTransform(m[0], m[1], m[2], m[3], m[4], m[5]);

/* --- the rig --------------------------------------------------------------------------------- */

interface Part { readonly ax: number; readonly ay: number; readonly w: number; readonly h: number; readonly sx: number; readonly sy: number }
interface View { readonly part: Part; readonly cx: number; readonly foot: number; readonly mir: 1 | -1; readonly kind: "front" | "side" | "back" }
/** Indexed by quarter turns. The side drawing faces left, so facing right is its mirror. */
const VIEWS: readonly View[] = [
  { part: RIG.parts.front, cx: RIG.views.front.cx, foot: RIG.views.front.foot, mir: 1, kind: "front" },
  { part: RIG.parts.side, cx: RIG.views.side.cx, foot: RIG.views.side.foot, mir: -1, kind: "side" },
  { part: RIG.parts.back, cx: RIG.views.back.cx, foot: RIG.views.back.foot, mir: 1, kind: "back" },
  { part: RIG.parts.side, cx: RIG.views.side.cx, foot: RIG.views.side.foot, mir: 1, kind: "side" },
];
/** Sheet row of the rope belt: above it the body moves as one, below it the robe crouches and flares. */
const WAIST = 560;
const STRIP = 6;          // robe strip height, sheet px
const SLICES = 9;         // slices along an arm
const OV = 14;            // each arm slice runs this far into the next, to close the outside of a bend
/** The lantern on the belt, sheet px, front and profile. */
const LANTERN = { front: [268, 450], side: [706, 483] } as const;

interface Arm { readonly part: Part; readonly px: number; readonly py: number; readonly tx: number; readonly ty: number; readonly sgn: 1 | -1 }
const arm = (part: Part, j: { readonly pivot: readonly number[]; readonly tip: readonly number[] }, sgn: 1 | -1): Arm =>
  ({ part, px: j.pivot[0] ?? 0, py: j.pivot[1] ?? 0, tx: j.tip[0] ?? 0, ty: j.tip[1] ?? 0, sgn });
const ARM_L = arm(RIG.parts.armL, RIG.joints.armL, 1);
const ARM_R = arm(RIG.parts.armR, RIG.joints.armR, -1);
const ARM_S = arm(RIG.parts.sideArm, RIG.joints.sideArm, 1);

interface Chain { readonly mats: readonly M[]; readonly rows: readonly number[]; readonly hand: [number, number] }

/** Poses an arm: the sheet-space matrix of each slice (applied inside the body's own matrix), and
 *  where the hand ends up. Every slice turns about the joint the previous slice carried, so the
 *  sleeve stays in one piece however far the elbow bends. */
function chain(a: Arm, raise: number, bend: number): Chain {
  const top = a.part.sy, bot = a.part.sy + a.part.h, span = a.ty - a.py;
  const spineX = (y: number) => a.px + ((a.tx - a.px) * (y - a.py)) / span;
  const rows: number[] = [];
  for (let i = 0; i <= SLICES; i++) rows.push(top + ((bot - top) * i) / SLICES);
  const mats: M[] = [mul(tr(a.px, a.py), mul(rot(a.sgn * raise), tr(-a.px, -a.py)))];
  for (let i = 1; i < SLICES; i++) {
    const y = rows[i] as number, jx = spineX(y);
    const [wx, wy] = ap(mats[i - 1] as M, jx, y);
    const phi = a.sgn * (raise + bend * smooth(0.3, 0.75, (y - a.py) / span));
    mats.push(mul(tr(wx, wy), mul(rot(phi), tr(-jx, -y))));
  }
  const hi = clamp(Math.floor(((a.ty - top) / (bot - top)) * SLICES), 0, SLICES - 1);
  return { mats, rows, hand: ap(mats[hi] as M, a.tx, a.ty) };
}

function drawArm(g: Ctx, img: CanvasImageSource, body: M, a: Arm, ch: Chain) {
  const p = a.part, bot = p.sy + p.h;
  for (let i = 0; i < SLICES; i++) {
    const y0 = ch.rows[i] as number, y1 = Math.min(bot, (ch.rows[i + 1] as number) + OV);
    setT(g, mul(body, ch.mats[i] as M));
    g.drawImage(img, p.ax, p.ay + (y0 - p.sy), p.w, y1 - y0, p.sx, y0, p.w, y1 - y0);
  }
}

/** The body: everything above the belt in one piece, dropped by the crouch; the robe below it in
 *  strips, squashed toward the feet, flared at the hem and dragged behind fast moves. */
function drawTorso(g: Ctx, img: CanvasImageSource, up: M, low: M, v: View, c: number, hem: number, drag: number) {
  const p = v.part, top = p.sy, bot = p.sy + p.h;
  setT(g, up);
  g.drawImage(img, p.ax, p.ay, p.w, WAIST + 3 - top, p.sx, top, p.w, WAIST + 3 - top);
  setT(g, low);
  if (c > 0.998 && hem < 0.004 && Math.abs(drag) < 0.5) {
    g.drawImage(img, p.ax, p.ay + (WAIST - top), p.w, bot - WAIST, p.sx, WAIST, p.w, bot - WAIST);
    return;
  }
  const span = v.foot - WAIST;
  for (let y = WAIST; y < bot; y += STRIP) {
    // Each strip reads two rows into the next so the seams never open; the next strip covers them.
    const y1 = Math.min(bot, y + STRIP + 2);
    const f = clamp((y + STRIP / 2 - WAIST) / span, 0, 1), f2 = f * f, fx = 1 + hem * f2;
    g.drawImage(img, p.ax, p.ay + (y - top), p.w, y1 - y,
      v.cx + (p.sx - v.cx) * fx + drag * f2, v.foot - (v.foot - y) * c, p.w * fx, (y1 - y) * c);
  }
}

/* --- the stage ------------------------------------------------------------------------------- */

interface Stage {
  W: number; H: number; dpr: number; wide: boolean;
  fh: number;   // figure height, px
  D: number;    // spacing between the fighters, px
  cx: number;   // stage centre
  G: number;    // ground line
  hz: number;   // horizon
  k: number;    // sheet px -> screen px
  follow: number; // how much of the fighters' drift the camera follows, 0..1
}

/** How far the wanderer's guard reaches left of the stage centre, in figure heights: half the
 *  spacing (0.95 / 2) to where it stands, plus its outstretched arm (measured: 0.36). */
const GUARD_REACH = 0.475 + 0.37;

/** `copyRight` is where the words end, in px from the stage's left edge. On wide screens the
 *  copy is a column on the left, and the fighters are sized so the guard never reaches it. */
function stageFor(W: number, H: number, copyRight: number): Stage {
  const wide = W >= 1180;
  const phone = W < 700;
  const cx = wide ? W * 0.63 : W * (phone ? 0.5 : 0.52);
  // On a phone the width is the limit: the guard, the Moonfall arcs and the final dash all have
  // to fit across it, so the figures are smaller and the camera keeps the pair centred.
  const fh = wide
    ? Math.min(H * 0.58, 700, W * 0.4, (cx - copyRight - 32) / GUARD_REACH)
    : Math.min(H * 0.5, W / (phone ? 1.55 : 1.3), 560);
  const G = H * (wide ? 0.9 : 0.91);
  return {
    W, H, wide, fh, G, cx,
    dpr: Math.min(window.devicePixelRatio || 1, phone ? 2 : 1.5),
    D: (wide ? 0.95 : 0.8) * fh,
    hz: G - fh * 0.28,
    k: fh / 980,
    follow: phone ? 0.95 : 0.6,
  };
}

/** One figure at one moment: where its feet are, which drawing(s) show and how squashed. */
interface Fig {
  readonly P: Pose; readonly X: number; readonly Y: number;
  readonly sq: number;      // horizontal squash of a turn in progress
  readonly main: number;    // the nearest view (index into VIEWS)
  readonly nb: number;      // the view it is turning toward
  readonly w: number;       // how much of that one shows
  readonly drag: number;    // robe drag, screen direction, sheet px
}

function figure(P: Pose, t: number, st: Stage, cam: number): Fig {
  const q = P.face * 4, n = Math.round(q), d = q - n;
  const vx = (sample(TR.x, t) - sample(TR.x, t - 0.04)) / 0.04;
  return {
    P,
    X: st.cx + (-0.5 + P.x - cam) * st.D,
    Y: st.G + P.y * st.fh,
    sq: 0.66 + 0.34 * Math.cos(Math.PI * d),
    main: ((n % 4) + 4) % 4,
    nb: (((n + (d >= 0 ? 1 : -1)) % 4) + 4) % 4,
    w: 0.5 * smooth(0.25, 0.5, Math.abs(d)),
    drag: -clamp(vx * 12, -50, 50),
  };
}

function viewMats(f: Fig, vi: number, st: Stage) {
  const v = VIEWS[vi] as View;
  const c = 1 - 0.22 * f.P.crouch;
  const low = mul(tr(f.X, f.Y), mul(shear(f.P.lean), mul(sc(st.k * f.sq * v.mir, st.k), tr(-v.cx, -v.foot))));
  return { v, c, low, up: mul(low, tr(0, (v.foot - WAIST) * (1 - c))) };
}

/** How much of a kind of view is showing (the two drawings of a turn share it). */
function vis(f: Fig, kind: View["kind"]) {
  return ((VIEWS[f.main] as View).kind === kind ? 1 - f.w : 0) + ((VIEWS[f.nb] as View).kind === kind ? f.w : 0);
}
function viewOf(f: Fig, kind: View["kind"]) {
  return (VIEWS[f.main] as View).kind === kind ? f.main : f.nb;
}

function drawFigure(g: Ctx, img: CanvasImageSource, base: M, f: Fig, st: Stage) {
  const P = f.P;
  for (const [vi, a] of [[f.main, 1], [f.nb, f.w]] as const) {
    if (a < 0.01) continue;
    const { v, c, low, up } = viewMats(f, vi, st);
    const UP = mul(base, up);
    g.globalAlpha = a;
    // From the front the arms come out from under the capelet, so they go behind the body.
    if (v.kind === "front") {
      drawArm(g, img, UP, ARM_L, chain(ARM_L, P.aL, P.bL));
      drawArm(g, img, UP, ARM_R, chain(ARM_R, P.aR, P.bR));
    }
    drawTorso(g, img, UP, mul(base, low), v, c, P.hem, f.drag * v.mir);
    if (v.kind === "side") {
      drawArm(g, img, UP, ARM_S, chain(ARM_S, P.aS, P.bS));
      const cp = RIG.parts.sideCape;
      setT(g, UP);
      g.drawImage(img, cp.ax, cp.ay, cp.w, cp.h, cp.sx, cp.sy, cp.w, cp.h);
    }
  }
  g.globalAlpha = 1;
}

/** World position of a hand ("S" the profile arm, "L"/"R" the front arms) in a given view. */
function handAt(f: Fig, vi: number, which: "L" | "R" | "S", st: Stage): [number, number] {
  const { up } = viewMats(f, vi, st);
  const P = f.P;
  const ch = which === "S" ? chain(ARM_S, P.aS, P.bS) : which === "L" ? chain(ARM_L, P.aL, P.bL) : chain(ARM_R, P.aR, P.bR);
  return ap(up, ch.hand[0], ch.hand[1]);
}

const WOLF_SCALE = 1.06;
function wolfMat(P: Pose, st: Stage, cam: number, breath: number): M {
  const kw = st.k * WOLF_SCALE;
  return mul(tr(st.cx + (0.5 + P.wx - cam) * st.D, st.G),
    mul(shear(-P.wlean), mul(sc(kw, kw * (1 - 0.14 * P.wcrouch) * breath), tr(-WOLF.cx, -WOLF.foot))));
}

/** Where each impact lands, worked out at the moment it lands (and the camera pan then). */
function eventPoint(e: Ev, st: Stage): { x: number; y: number; cam: number } {
  const P = poseAt(e.t), cam = camAt(e.t, st.follow);
  const f = figure(P, e.t, st, cam);
  let x: number, y: number;
  if (e.kind === "hit") [x, y] = handAt(f, viewOf(f, "side"), "S", st);
  else if (e.kind === "slam") [x, y] = [f.X + 0.16 * st.fh, st.G];
  else if (e.kind === "final") [x, y] = ap(wolfMat(P, st, cam, 1), 735, 430);
  else [x, y] = ap(wolfMat(P, st, cam, 1), 470, 330);
  return { x, y, cam };
}

/* --- sprites ----------------------------------------------------------------------------------- */

function sprite(stops: readonly (readonly [number, string])[]): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  const g = c.getContext("2d");
  if (g) {
    const gr = g.createRadialGradient(64, 64, 0, 64, 64, 64);
    for (const [o, col] of stops) gr.addColorStop(o, col);
    g.fillStyle = gr;
    g.fillRect(0, 0, 128, 128);
  }
  return c;
}

/** Two ranks of pines along the horizon, drawn once per resize. */
function treeline(st: Stage): HTMLCanvasElement {
  const c = document.createElement("canvas");
  const w = st.W + 320, h = Math.ceil(st.fh * 0.62);
  c.width = Math.ceil(w * st.dpr);
  c.height = Math.ceil(h * st.dpr);
  const g = c.getContext("2d");
  if (!g) return c;
  g.scale(st.dpr, st.dpr);
  const rank = (seed: number, color: string, lo: number, hi: number, gap: number) => {
    const r = rng(seed);
    g.fillStyle = color;
    g.beginPath();
    g.moveTo(0, h);
    for (let x = -30; x < w + 30; x += gap * st.fh * (0.35 + r() * 0.9)) {
      const th = (lo + r() * (hi - lo)) * st.fh, tw = th * (0.26 + r() * 0.12);
      const tiers = 5 + Math.floor(r() * 3), step = th / tiers;
      g.lineTo(x - tw / 2, h);
      for (let i = 0; i < tiers; i++) {
        const ww = (tw / 2) * (1 - i / tiers);
        g.lineTo(x - ww, h - step * i - step * 0.1);
        g.lineTo(x - ww * 0.42, h - step * i - step * 0.65);
      }
      g.lineTo(x, h - th);
      for (let i = tiers - 1; i >= 0; i--) {
        const ww = (tw / 2) * (1 - i / tiers);
        g.lineTo(x + ww * 0.42, h - step * i - step * 0.65);
        g.lineTo(x + ww, h - step * i - step * 0.1);
      }
      g.lineTo(x + tw / 2, h);
    }
    g.lineTo(w, h);
    g.closePath();
    g.fill();
  };
  rank(5, "#11141d", 0.12, 0.34, 0.09);
  rank(9, "#0a0c12", 0.2, 0.5, 0.15);
  return c;
}

/* --- particles, worked out once ----------------------------------------------------------------- */

interface Spark { readonly a: number; readonly v: number; readonly life: number; readonly w: number }
const SPARKS: readonly (readonly Spark[])[] = EVENTS.map((e) => {
  const r = rng(e.seed);
  const n = e.kind === "final" ? 56 : e.kind === "slam" ? 40 : e.kind === "claw" ? 0 : 24;
  return Array.from({ length: n }, () => ({ a: r() * 2 - 1, v: 0.35 + r() * 0.95, life: 0.22 + r() * 0.42, w: 0.6 + r() * 1.3 }));
});
const DUST = (() => { const r = rng(91); return Array.from({ length: 14 }, () => ({ s: r() < 0.5 ? -1 : 1, d: 0.2 + r() * 0.9, h: r(), z: 0.6 + r() * 0.8 })); })();
const EMBERS = (() => { const r = rng(7); return Array.from({ length: 30 }, () => ({ x: r() * 2.8 - 1.4, v: 0.05 + r() * 0.08, ph: r(), sw: r() * 6.28, z: 1 + r() * 1.4 })); })();
const FOG = (() => { const r = rng(13); return Array.from({ length: 7 }, (_, i) => ({ front: i >= 5, v: 6 + r() * 10, ph: r(), w: 1.4 + r() * 1.2, y: r() })); })();
const MOTES = (() => { const r = rng(31); return Array.from({ length: 26 }, () => ({ a: r() * 6.28, rr: 0.25 + r() * 0.45, ph: r() })); })();

/* --- the component ----------------------------------------------------------------------------- */

export function Fight() {
  const secRef = useRef<HTMLElement | null>(null);
  const pinRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const hitsRef = useRef<HTMLSpanElement | null>(null);
  const calloutRef = useRef<HTMLParagraphElement | null>(null);
  const [beat, setBeat] = useState(0);
  const [done, setDone] = useState(false);

  useEffect(() => {
    const sec = secRef.current, pin = pinRef.current, cv = canvasRef.current;
    const ctx = cv?.getContext("2d");
    if (!sec || !pin || !cv || !ctx) return;
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    // Offscreen layers: a box the size of one fighter (each figure is drawn, lit and rimmed there
    // before it goes on the stage), the rim it casts, and the whole frame for the closing split.
    const box = document.createElement("canvas");
    const rim = document.createElement("canvas");
    const frame = document.createElement("canvas");
    const bx = box.getContext("2d"), rx = rim.getContext("2d"), fx = frame.getContext("2d");
    if (!bx || !rx || !fx) return;

    const glowS = sprite([[0, "rgba(255,226,160,1)"], [0.3, "rgba(242,180,67,0.45)"], [1, "rgba(242,180,67,0)"]]);
    const eyeS = sprite([[0, "rgba(255,236,190,1)"], [0.22, "rgba(255,122,92,0.8)"], [1, "rgba(255,60,40,0)"]]);
    const fogS = sprite([[0, "rgba(150,166,198,0.55)"], [1, "rgba(150,166,198,0)"]]);
    const dustS = sprite([[0, "rgba(120,108,96,0.7)"], [1, "rgba(120,108,96,0)"]]);

    const copy = pin.querySelector<HTMLElement>(".fight-copy");
    const measure = () => stageFor(pin.clientWidth, pin.clientHeight,
      copy ? copy.getBoundingClientRect().right - pin.getBoundingClientRect().left : 0);
    let st = measure();
    let trees = treeline(st);
    let points = EVENTS.map((e) => eventPoint(e, st));
    let BW = 0, BH = 0;   // box size, css px

    const resize = () => {
      st = measure();
      cv.width = Math.round(st.W * st.dpr);
      cv.height = Math.round(st.H * st.dpr);
      frame.width = cv.width;
      frame.height = cv.height;
      BW = Math.ceil(st.fh * 1.3);
      BH = Math.ceil(st.fh * 1.45);
      box.width = rim.width = Math.ceil(BW * st.dpr);
      box.height = rim.height = Math.ceil(BH * st.dpr);
      trees = treeline(st);
      points = EVENTS.map((e) => eventPoint(e, st));
      pin.style.setProperty("--stage-x", `${Math.round(st.cx)}px`);
      // The move's name goes above the fighters' heads. Below 1180px the words sit on top of the
      // stage and fill that space, so there it goes just under the words, over the fight itself.
      const copyBottom = copy ? copy.getBoundingClientRect().bottom - pin.getBoundingClientRect().top : 0;
      const top = st.wide ? st.G - st.fh * 1.2 : Math.max(st.G - st.fh * 1.24, copyBottom + 40);
      pin.style.setProperty("--stage-top", `${Math.round(top)}px`);
      dirty = true;
    };

    // The two drawings load when the section is near, not with the page.
    let rig: HTMLImageElement | null = null;
    let wolf: HTMLImageElement | null = null;
    const load = (src: string, set: (i: HTMLImageElement) => void) => {
      const i = new Image();
      i.decoding = "async";
      i.src = src;
      i.decode().then(() => { set(i); dirty = true; }, () => { /* left out; the stage still draws */ });
    };

    let T = 0, last = 0, dir = 0, first = true, dirty = true, raf = 0, running = false;
    let beatShown = 0, doneShown = false, hitsShown = -1, calloutShown = "";

    const target = () => {
      const r = sec.getBoundingClientRect();
      if (r.top > window.innerHeight * 0.5) return 0;
      const p = -r.top / Math.max(1, r.height - pin.offsetHeight);
      let b = 0;
      for (const s of STARTS) if (p >= s) b++;
      return BEATS[b]?.end ?? T_END;
    };

    /* --- drawing -------------------------------------------------------------------------- */

    /** Paints one fighter from the box onto the stage: tint, warm light, flash, then rim light. */
    const place = (g: Ctx, cam: M, x: number, y: number, o: {
      dark: number; flash: number; warm?: readonly [number, number, number, number];
      floor?: readonly [number, number]; rims: readonly (readonly [number, number, string, number])[];
    }) => {
      const bw = box.width, bh = box.height, d = st.dpr;
      bx.setTransform(1, 0, 0, 1, 0, 0);
      bx.globalCompositeOperation = "source-atop";
      bx.fillStyle = `rgba(6,8,14,${o.dark})`;
      bx.fillRect(0, 0, bw, bh);
      if (o.warm) {
        const [wx, wy, r, a] = o.warm;
        const gr = bx.createRadialGradient((wx - x) * d, (wy - y) * d, 0, (wx - x) * d, (wy - y) * d, r * d);
        gr.addColorStop(0, `rgba(255,196,110,${a})`);
        gr.addColorStop(1, "rgba(255,170,60,0)");
        bx.fillStyle = gr;
        bx.fillRect(0, 0, bw, bh);
      }
      if (o.floor) {
        const [fy, a] = o.floor;
        const gr = bx.createLinearGradient(0, (fy - y) * d, 0, (fy - y - st.fh * 0.55) * d);
        gr.addColorStop(0, `rgba(255,170,70,${a})`);
        gr.addColorStop(1, "rgba(255,170,70,0)");
        bx.fillStyle = gr;
        bx.fillRect(0, 0, bw, bh);
      }
      if (o.flash > 0) {
        bx.fillStyle = `rgba(255,234,196,${Math.min(0.5, o.flash)})`;
        bx.fillRect(0, 0, bw, bh);
      }
      bx.globalCompositeOperation = "source-over";
      setT(g, cam);
      g.drawImage(box, x, y, bw / d, bh / d);
      for (const [dx, dy, color, a] of o.rims) {
        if (a < 0.01) continue;
        rx.setTransform(1, 0, 0, 1, 0, 0);
        rx.globalCompositeOperation = "copy";
        rx.drawImage(box, 0, 0);
        rx.globalCompositeOperation = "source-in";
        rx.fillStyle = color;
        rx.fillRect(0, 0, bw, bh);
        rx.globalCompositeOperation = "destination-out";
        rx.drawImage(box, dx * d, dy * d);
        g.globalCompositeOperation = "lighter";
        g.globalAlpha = a;
        g.drawImage(rim, x, y, bw / d, bh / d);
        g.globalAlpha = 1;
        g.globalCompositeOperation = "source-over";
      }
    };

    const clearBox = () => {
      bx.setTransform(1, 0, 0, 1, 0, 0);
      bx.globalCompositeOperation = "source-over";
      bx.globalAlpha = 1;
      bx.clearRect(0, 0, box.width, box.height);
    };

    /** The box for a fighter standing at (X, Y), shifted with its lean. */
    const boxFor = (X: number, Y: number, lean: number): [number, number, M] => {
      const x = X - BW / 2 + lean * st.fh * 0.5, y = Y - BH + st.fh * 0.08;
      return [x, y, [st.dpr, 0, 0, st.dpr, -x * st.dpr, -y * st.dpr]];
    };

    const draw = (g: Ctx, amb: number) => {
      const s = st, { W, H, fh, D, G, dpr } = s;
      const P = poseAt(T);
      const cam = camAt(T, st.follow);
      const fancy = !still && s.W >= 1024;
      const gain = dir < 0 ? 0.35 : 1;     // rewinding: the hits replay quieter

      // Camera: a punch-in on every impact, a push-in on the last move, and a decaying shake.
      let zoom = 1 + (still ? 0 : 0.05 * smooth(9.2, 10.0, T) * (1 - 0.5 * smooth(10.3, 11.4, T)));
      let shx = 0, shy = 0, flash = 0, wolfFlash = 0;
      EVENTS.forEach((e, i) => {
        const age = T - e.t;
        if (age < 0 || age > 0.8 || still) return;
        zoom += e.power * 0.028 * Math.exp(-age * 7) * Math.min(1, age * 40) * gain;
        const amp = e.power * fh * 0.011 * (e.kind === "slam" ? 1.6 : e.kind === "final" ? 1.8 : e.kind === "claw" ? 0.5 : 1)
          * Math.exp(-age * 9) * gain;
        shx += amp * Math.sin(T * 97 + i * 3.1);
        shy += amp * Math.cos(T * 83 + i * 1.7);
        if (e.kind !== "claw") flash += e.power * 0.1 * Math.max(0, 1 - age / 0.14) * gain;
        if (e.kind === "hit" || e.kind === "final") wolfFlash += e.power * 0.36 * Math.exp(-age * 16) * gain;
      });
      const fx0 = s.cx, fy0 = G - fh * 0.5;
      const C: M = mul(sc(dpr, dpr), mul(tr(fx0 + shx, fy0 + shy), mul(sc(zoom, zoom), tr(-fx0, -fy0))));
      const screen: M = [dpr, 0, 0, dpr, 0, 0];

      // --- sky, moon
      setT(g, screen);
      g.globalCompositeOperation = "source-over";
      g.globalAlpha = 1;
      const sky = g.createLinearGradient(0, 0, 0, s.hz);
      sky.addColorStop(0, "#05060a");
      sky.addColorStop(0.7, "#0d1019");
      sky.addColorStop(1, "#171c2a");
      g.fillStyle = sky;
      g.fillRect(0, 0, W, H);
      const mx = s.wide ? W * 0.84 : W * 0.8, my = s.wide ? H * 0.2 : s.G - fh * 1.42, mr = Math.min(W, H) * 0.045;
      g.globalCompositeOperation = "lighter";
      g.globalAlpha = 0.32;
      g.drawImage(fogS, mx - mr * 7, my - mr * 7, mr * 14, mr * 14);
      g.globalAlpha = 1;
      g.globalCompositeOperation = "source-over";
      g.fillStyle = "#dfe5f2";
      g.beginPath();
      g.arc(mx, my, mr, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = "rgba(160,176,206,0.35)";
      g.beginPath();
      g.arc(mx - mr * 0.25, my - mr * 0.1, mr * 0.28, 0, Math.PI * 2);
      g.arc(mx + mr * 0.3, my + mr * 0.35, mr * 0.18, 0, Math.PI * 2);
      g.fill();

      // --- the world, under the camera: trees, ground, the lantern's pool of light
      setT(g, C);
      g.drawImage(trees, -160 - cam * D * 0.35, s.hz - trees.height / dpr + 2, trees.width / dpr, trees.height / dpr);
      const ground = g.createLinearGradient(0, s.hz, 0, H);
      ground.addColorStop(0, "#0e1017");
      ground.addColorStop(1, "#050608");
      g.fillStyle = ground;
      g.fillRect(-W * 0.2, s.hz, W * 1.4, H - s.hz + H * 0.2);

      const f = figure(P, T, s, cam);
      const wm = wolfMat(P, s, cam, 1 + (still ? 0 : 0.012 * Math.sin(amb * 2.1)));
      const [wfx] = ap(wm, WOLF.cx, WOLF.foot);
      const close = clamp(1 - (wfx - f.X) / (1.25 * D), 0, 1);
      const light = Math.min(1.4, P.light);

      g.globalCompositeOperation = "lighter";
      g.globalAlpha = 0.34 * light;
      g.drawImage(glowS, f.X - fh * 0.95, G - fh * 0.16, fh * 1.9, fh * 0.32);
      g.globalAlpha = 0.07 * light;
      g.drawImage(glowS, f.X - fh * 0.9, G - fh * 1.2, fh * 1.8, fh * 1.4);
      g.globalAlpha = 1;
      g.globalCompositeOperation = "source-over";
      // contact shadows; a jump lifts the figure off its own
      const lift = clamp(1 + P.y * 2.2, 0.35, 1);
      g.fillStyle = "rgba(0,0,0,0.5)";
      g.beginPath();
      g.ellipse(f.X, G + fh * 0.005, fh * 0.2 * lift, fh * 0.03 * lift, 0, 0, Math.PI * 2);
      g.ellipse(wfx, G + fh * 0.005, fh * 0.22, fh * 0.03, 0, 0, Math.PI * 2);
      g.fill();

      const fog = (front: boolean) => {
        for (const m of FOG) {
          if (m.front !== front) continue;
          const w = m.w * fh, span = W + w * 2;
          const x = ((((still ? 0 : amb * m.v) + m.ph * span) % span) + span) % span - w - cam * D * (front ? 0.5 : 0.25);
          g.globalAlpha = front ? 0.12 : 0.16;
          g.drawImage(fogS, x, G - fh * (front ? 0.02 : 0.12 + m.y * 0.12), w, fh * 0.3);
        }
        g.globalAlpha = 1;
      };
      fog(false);

      // --- the wolf
      if (wolf) {
        clearBox();
        const [bxx, byy, base] = boxFor(wfx, G, -P.wlean - 0.16);
        setT(bx, mul(base, wm));
        bx.drawImage(wolf, WOLF.sx, WOLF.sy);
        const lit = light * (0.18 + 0.5 * close) + 0.35 * P.glow * close;
        place(g, C, bxx, byy, {
          dark: clamp(0.5 - 0.32 * lit, 0.12, 0.6), flash: wolfFlash,
          rims: [[-2.4, 2, "rgb(159,180,224)", 0.42], [2.4, 0, "rgb(255,176,84)", 0.55 * clamp(lit, 0, 1)]],
        });
        // its eye
        const [ex, ey] = ap(wm, WOLF.eye[0], WOLF.eye[1]);
        const er = fh * 0.06 * (0.8 + 0.2 * P.weye);
        setT(g, C);
        g.globalCompositeOperation = "lighter";
        g.globalAlpha = P.weye * (0.85 + (still ? 0 : 0.15 * Math.sin(amb * 5.3)));
        g.drawImage(eyeS, ex - er, ey - er, er * 2, er * 2);
        g.globalAlpha = P.weye * 0.25;
        g.drawImage(eyeS, ex - er * 3, ey - er * 3, er * 6, er * 6);
        g.globalAlpha = 1;
        g.globalCompositeOperation = "source-over";
      }

      if (rig) {
        // --- afterimages of fast moves
        if (fancy) {
          const back = poseAt(T - 0.08);
          const m = Math.abs(P.x - back.x) + Math.abs(P.face - back.face) * 0.6 + Math.abs(P.y - back.y) * 2
            + Math.abs(P.aS - back.aS) * 0.08;
          const strength = clamp((m - 0.05) / 0.25, 0, 1) * gain;
          if (strength > 0.02) {
            [0.12, 0.08, 0.04].forEach((lag, j) => {
              const tg = T - lag, fg = figure(poseAt(tg), tg, s, cam);
              clearBox();
              const [gx, gy, base] = boxFor(fg.X, fg.Y, fg.P.lean);
              drawFigure(bx, rig as HTMLImageElement, base, fg, s);
              bx.setTransform(1, 0, 0, 1, 0, 0);
              bx.globalCompositeOperation = "source-in";
              bx.fillStyle = "rgb(242,170,70)";
              bx.fillRect(0, 0, box.width, box.height);
              bx.globalCompositeOperation = "source-over";
              setT(g, C);
              g.globalCompositeOperation = "lighter";
              g.globalAlpha = strength * [0.1, 0.16, 0.24][j]!;
              g.drawImage(box, gx, gy, box.width / dpr, box.height / dpr);
              g.globalAlpha = 1;
              g.globalCompositeOperation = "source-over";
            });
          }
        }

        // --- the wanderer
        clearBox();
        const [wbx, wby, base] = boxFor(f.X, f.Y, P.lean);
        drawFigure(bx, rig, base, f, s);
        const sideV = vis(f, "side"), frontV = vis(f, "front");
        const hand = sideV >= frontV ? handAt(f, viewOf(f, "side"), "S", s) : handAt(f, 0, "L", s);
        place(g, C, wbx, wby, {
          dark: 0.06 + 0.5 * (1 - Math.min(1, light)), flash: 0,
          warm: [hand[0], hand[1], fh * 0.5, 0.42 * P.glow],
          floor: [G, 0.26 * Math.min(1, light)],
          rims: [[-2.2, 2, "rgb(159,180,224)", 0.5], [2.2, 0, "rgb(255,178,90)", 0.22 * P.glow]],
        });

        setT(g, C);
        g.globalCompositeOperation = "lighter";
        // the lantern on the belt
        for (const [kind, vi] of [["front", 0], ["side", viewOf(f, "side")]] as const) {
          const a = vis(f, kind);
          if (a < 0.02) continue;
          const { up } = viewMats(f, vi, s);
          const [lx, ly] = ap(up, LANTERN[kind][0], LANTERN[kind][1]);
          const r = fh * 0.1 * (0.9 + (still ? 0 : 0.1 * Math.sin(amb * 7.1)));
          g.globalAlpha = a * 0.45 * Math.min(1, light);
          g.drawImage(glowS, lx - r, ly - r, r * 2, r * 2);
        }

        // --- trails of the striking hands
        if (!still) {
          const tracks: (readonly ["S" | "L" | "R", View["kind"]])[] = [["S", "side"], ["L", "front"], ["R", "front"]];
          for (const [which, kind] of tracks) {
            const pts: [number, number, number][] = [];
            for (let k = 0; k <= 12; k++) {
              const tk = T - k / 90, fk = figure(poseAt(tk), tk, s, cam);
              const v = vis(fk, kind);
              const [px, py] = handAt(fk, viewOf(fk, kind), which, s);
              pts.push([px, py, v]);
            }
            g.lineCap = "round";
            for (let k = 0; k < 12; k++) {
              const a = pts[k]!, b = pts[k + 1]!;
              const speed = (Math.hypot(a[0] - b[0], a[1] - b[1]) * 90) / fh;
              const al = clamp((speed - 1.2) / 3, 0, 1) * (1 - k / 13) * Math.min(a[2], b[2]) * gain;
              if (al < 0.02) continue;
              g.strokeStyle = `rgba(242,170,67,${al * 0.75})`;
              g.lineWidth = fh * 0.04 * (1 - k / 13);
              g.beginPath(); g.moveTo(a[0], a[1]); g.lineTo(b[0], b[1]); g.stroke();
              g.strokeStyle = `rgba(255,240,210,${al * 0.8})`;
              g.lineWidth = fh * 0.012 * (1 - k / 13);
              g.beginPath(); g.moveTo(a[0], a[1]); g.lineTo(b[0], b[1]); g.stroke();
            }
          }
        }

        // --- light in the hand(s)
        const glowAt = (x: number, y: number, a: number) => {
          const r = fh * 0.13 * (0.6 + P.glow * 0.6);
          g.globalAlpha = clamp(a, 0, 1);
          g.drawImage(glowS, x - r, y - r, r * 2, r * 2);
        };
        if (sideV > 0.02) glowAt(hand[0], hand[1], P.glow * sideV * 0.9);
        if (frontV > 0.02) {
          const l = handAt(f, 0, "L", s), r = handAt(f, 0, "R", s);
          glowAt(l[0], l[1], P.glow * frontV * 0.7);
          glowAt(r[0], r[1], P.glow * frontV * 0.7);
        }
        // the dawn breaker gathering: motes of light drawn into the hand
        const charge = smooth(9.2, 9.5, T) * (1 - smooth(9.95, 10.05, T));
        if (charge > 0.01) {
          for (const m of MOTES) {
            const u = (((T - 9.2) * 1.6 + m.ph) % 1 + 1) % 1, rr = m.rr * fh * (1 - u) ** 2 + fh * 0.02;
            const x = hand[0] + Math.cos(m.a + u * 2) * rr, y = hand[1] + Math.sin(m.a + u * 2) * rr;
            g.globalAlpha = charge * 4 * u * (1 - u);
            g.fillStyle = "rgb(255,214,140)";
            g.fillRect(x - 1.5, y - 1.5, 3, 3);
          }
        }
        g.globalAlpha = 1;
        g.globalCompositeOperation = "source-over";
      }

      // --- impacts
      setT(g, C);
      g.globalCompositeOperation = "lighter";
      EVENTS.forEach((e, i) => {
        const age = T - e.t;
        if (age < 0 || age > 1.4) return;
        const pt = points[i]!;
        const x = pt.x + (pt.cam - cam) * D, y = pt.y;
        if (e.kind === "claw") {
          // three rakes through the air where the wanderer's head was
          const grow = clamp(age / 0.07, 0, 1), fade = 1 - smooth(0.12, 0.6, age);
          if (fade <= 0) return;
          for (let j = -1; j <= 1; j++) {
            const ox = x + j * fh * 0.045, oy = y + j * fh * 0.03;
            const sx = ox + fh * 0.12, sy = oy - fh * 0.14, ex = ox - fh * 0.14, ey = oy + fh * 0.16;
            const mxp = sx + (ex - sx) * grow, myp = sy + (ey - sy) * grow;
            g.strokeStyle = `rgba(255,122,92,${0.85 * fade * gain})`;
            g.lineWidth = fh * 0.012;
            g.beginPath(); g.moveTo(sx, sy); g.quadraticCurveTo(ox + fh * 0.04, oy, mxp, myp); g.stroke();
            g.strokeStyle = `rgba(255,220,200,${0.7 * fade * gain})`;
            g.lineWidth = fh * 0.004;
            g.beginPath(); g.moveTo(sx, sy); g.quadraticCurveTo(ox + fh * 0.04, oy, mxp, myp); g.stroke();
          }
          return;
        }
        // ring
        const life = e.kind === "slam" ? 0.7 : 0.45;
        if (age < life) {
          const u = age / life, r = fh * (0.05 + (e.kind === "slam" ? 1.5 : 0.5) * EASE.out(u)) * e.power;
          g.strokeStyle = `rgba(255,206,130,${(1 - u) * 0.8 * gain})`;
          g.lineWidth = fh * 0.012 * (1 - u) + 0.5;
          g.beginPath();
          if (e.kind === "slam") g.ellipse(x, y, r, r * 0.16, 0, 0, Math.PI * 2);
          else g.arc(x, y, r, 0, Math.PI * 2);
          g.stroke();
        }
        // a burst of light where it lands
        if (age < 0.2) {
          const r = fh * 0.35 * e.power * (1 - age / 0.2);
          g.globalAlpha = (1 - age / 0.2) * gain;
          g.drawImage(glowS, x - r, y - r, r * 2, r * 2);
          g.globalAlpha = 1;
        }
        // sparks
        for (const sp of SPARKS[i]!) {
          if (age > sp.life) continue;
          const ang = e.kind === "slam" ? -Math.PI / 2 + sp.a * 1.35
            : e.kind === "final" ? Math.atan2(CUT[1], CUT[0]) + (sp.a > 0 ? 0 : Math.PI) + sp.a * 0.7
              : -0.25 + sp.a * 1.2;
          const v = sp.v * fh * 2.4 * e.power;
          const px = x + Math.cos(ang) * v * age, py = y + Math.sin(ang) * v * age + 0.5 * fh * 1.6 * age * age;
          const vx = Math.cos(ang) * v, vy = Math.sin(ang) * v + fh * 1.6 * age;
          const a = (1 - age / sp.life) * gain;
          g.strokeStyle = age < 0.08 ? `rgba(255,244,220,${a})` : `rgba(255,186,90,${a})`;
          g.lineWidth = sp.w * (s.W < 700 ? 1 : 1.4);
          g.beginPath(); g.moveTo(px, py); g.lineTo(px - vx * 0.022, py - vy * 0.022); g.stroke();
        }
        if (e.kind === "slam") {
          g.globalCompositeOperation = "source-over";
          for (const p of DUST) {
            const u = clamp(age / 1.2, 0, 1), o = EASE.out(u);
            const r = fh * (0.06 + 0.16 * o) * p.z;
            g.globalAlpha = 0.5 * (1 - u) * gain;
            g.drawImage(dustS, x + p.s * p.d * fh * 0.9 * o - r, G - fh * 0.12 * o * p.h - r, r * 2, r * 2);
          }
          g.globalAlpha = 1;
          g.globalCompositeOperation = "lighter";
        }
      });

      // --- the dawn breaker's cut, which the night then splits along
      const cutAge = T - 10.08;
      if (cutAge >= 0) {
        const pt = points[EVENTS.length - 1]!;
        const x = pt.x + (pt.cam - cam) * D, y = pt.y;
        const len = fh * (0.4 + 1.8 * EASE.snap(clamp(cutAge / 0.09, 0, 1))) + W * 1.5 * smooth(10.4, 10.9, T);
        const a = clamp(1 - smooth(0.2, 0.42, cutAge) * 0.75, 0, 1) * gain;
        const x0 = x - CUT[0] * len / 2, y0 = y - CUT[1] * len / 2, x1 = x + CUT[0] * len / 2, y1 = y + CUT[1] * len / 2;
        // tapered at both ends, like a slash, so the long line fades out before the corners
        const slash = (rgb: string, peak: number) => {
          const s = g.createLinearGradient(x0, y0, x1, y1);
          s.addColorStop(0, `rgba(${rgb},0)`);
          s.addColorStop(0.3, `rgba(${rgb},${peak * 0.55})`);
          s.addColorStop(0.5, `rgba(${rgb},${peak})`);
          s.addColorStop(0.7, `rgba(${rgb},${peak * 0.55})`);
          s.addColorStop(1, `rgba(${rgb},0)`);
          return s;
        };
        g.lineCap = "round";
        g.strokeStyle = slash("242,170,67", a * 0.6);
        g.lineWidth = fh * 0.035;
        g.beginPath(); g.moveTo(x0, y0); g.lineTo(x1, y1); g.stroke();
        g.strokeStyle = slash("255,246,226", a);
        g.lineWidth = fh * 0.008;
        g.beginPath(); g.moveTo(x0, y0); g.lineTo(x1, y1); g.stroke();
      }

      // --- embers and the near fog
      g.globalCompositeOperation = "lighter";
      g.fillStyle = "rgb(255,184,92)";
      for (const m of EMBERS) {
        const u = (((still ? 0.5 : amb * m.v) + m.ph) % 1 + 1) % 1;
        const x = s.cx + (m.x - 0.4 - cam * 0.8) * D + Math.sin(amb * 0.7 + m.sw) * fh * 0.05;
        g.globalAlpha = Math.sin(Math.PI * u) * 0.75 * clamp(light, 0, 1);
        g.fillRect(x, G - u * fh * 1.4, m.z, m.z);
      }
      g.globalAlpha = 1;
      g.globalCompositeOperation = "source-over";
      fog(true);

      // --- screen: flash and vignette
      setT(g, screen);
      if (flash > 0) {
        g.globalCompositeOperation = "lighter";
        g.fillStyle = `rgba(255,214,150,${Math.min(0.24, flash)})`;
        g.fillRect(0, 0, W, H);
        g.globalCompositeOperation = "source-over";
      }
      const vg = g.createRadialGradient(W * 0.55, H * 0.55, Math.min(W, H) * 0.3, W * 0.55, H * 0.55, Math.max(W, H) * 0.8);
      vg.addColorStop(0, "rgba(0,0,0,0)");
      vg.addColorStop(1, "rgba(0,0,0,0.6)");
      g.fillStyle = vg;
      g.fillRect(0, 0, W, H);
      // the bottom edge hands over to the next section's night
      const tail = g.createLinearGradient(0, H * 0.94, 0, H);
      tail.addColorStop(0, "rgba(12,13,16,0)");
      tail.addColorStop(1, "rgba(12,13,16,1)");
      g.fillStyle = tail;
      g.fillRect(0, H * 0.94, W, H * 0.06);
      return { C, cam };
    };

    /** The last move: the frame, cut in two along the dawn breaker's line, the halves sliding
     *  apart over dawn light. */
    const splitOpen = (amount: number, C: M, cam: number) => {
      const { W, H, D, dpr } = st;
      const pt = points[EVENTS.length - 1]!;
      const [px, py] = ap(C, pt.x + (pt.cam - cam) * D, pt.y);       // device px
      const ux = CUT[0], uy = CUT[1], nx = -uy, ny = ux;
      const e = EASE.out(amount), gap = e * H * 0.06 * dpr, slide = e * W * 0.03 * dpr;
      const w = cv.width, h = cv.height, big = Math.max(w, h) * 3;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalCompositeOperation = "source-over";
      ctx.globalAlpha = 1;
      // Dawn behind the cut. It is a long ellipse of light along the line, brightest where the
      // blade struck and fading toward the screen edges, so the crack reads as torn open from
      // one point and never runs a bright bar through the hits counter in the corner.
      const along = Math.hypot(w, h) * 0.5;
      const lit = (inner: number, stops: readonly (readonly [number, string])[]) => {
        ctx.save();
        // maps the unit circle onto the ellipse: x along the cut, y across it
        ctx.transform(ux * along, uy * along, nx * inner, ny * inner, px, py);
        const g = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
        for (const [at, c] of stops) g.addColorStop(at, c);
        ctx.fillStyle = g;
        ctx.fillRect(-1, -1, 2, 2);
        ctx.restore();
      };
      ctx.fillStyle = "#120c0c";
      ctx.fillRect(0, 0, w, h);
      lit(Math.max(gap, 1) * 2.5, [
        [0, "#ffe9bf"], [0.1, "#f2b443"], [0.3, "#c9662f"], [0.7, "#3a1d14"], [1, "#120c0c"],
      ]);
      for (const side of [-1, 1] as const) {
        const ox = side * (nx * gap / 2 + ux * slide), oy = side * (ny * gap / 2 + uy * slide);
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(px - ux * big + ox, py - uy * big + oy);
        ctx.lineTo(px + ux * big + ox, py + uy * big + oy);
        ctx.lineTo(px + ux * big + nx * big * side + ox, py + uy * big + ny * big * side + oy);
        ctx.lineTo(px - ux * big + nx * big * side + ox, py - uy * big + ny * big * side + oy);
        ctx.closePath();
        ctx.clip();
        // the unmoved frame under the half, so the screen edge it slides away from shows the
        // same sky, not a block of dawn
        ctx.drawImage(frame, 0, 0);
        ctx.drawImage(frame, ox, oy);
        ctx.restore();
      }
      // dawn spilling over both edges of the cut, then the lit edges themselves
      ctx.globalCompositeOperation = "lighter";
      lit(Math.max(gap, 1) * 5, [
        [0, `rgba(242,160,67,${0.3 * e})`], [0.5, `rgba(242,150,60,${0.08 * e})`], [1, "rgba(242,150,60,0)"],
      ]);
      ctx.lineWidth = 2 * dpr;
      const edge = ctx.createLinearGradient(px - ux * along, py - uy * along, px + ux * along, py + uy * along);
      const ea = 0.5 + 0.5 * e;
      edge.addColorStop(0, "rgba(255,214,150,0)");
      edge.addColorStop(0.3, `rgba(255,214,150,${ea * 0.45})`);
      edge.addColorStop(0.5, `rgba(255,214,150,${ea})`);
      edge.addColorStop(0.7, `rgba(255,214,150,${ea * 0.45})`);
      edge.addColorStop(1, "rgba(255,214,150,0)");
      ctx.strokeStyle = edge;
      for (const side of [-1, 1] as const) {
        const ox = side * (nx * gap / 2 + ux * slide), oy = side * (ny * gap / 2 + uy * slide);
        ctx.beginPath();
        ctx.moveTo(px - ux * big + ox, py - uy * big + oy);
        ctx.lineTo(px + ux * big + ox, py + uy * big + oy);
        ctx.stroke();
      }
      ctx.globalCompositeOperation = "source-over";
    };

    const hud = () => {
      let b = BEATS.findIndex((x) => T <= x.end + 1e-3);
      if (b < 0) b = BEATS.length - 1;
      if (b !== beatShown) { beatShown = b; setBeat(b); }
      const end = T >= T_CTA;
      if (end !== doneShown) { doneShown = end; setDone(end); }
      const hits = EVENTS.filter((e) => e.kind !== "claw" && e.t <= T).length;
      if (hits !== hitsShown && hitsRef.current) { hitsShown = hits; hitsRef.current.textContent = two(hits); }
      const live = dir >= 0 && !still ? EVENTS.findLast((e) => e.name && T >= e.t && T - e.t < 0.9) : undefined;
      const name = live?.name ?? "";
      const el = calloutRef.current;
      if (name !== calloutShown && el) {
        calloutShown = name;
        el.classList.remove("on");
        if (name) { el.textContent = name; void el.offsetWidth; el.classList.add("on"); }
      }
    };

    const tick = (now: number) => {
      raf = requestAnimationFrame(tick);
      const dt = last ? Math.min(0.05, (now - last) / 1000) : 0;
      last = now;
      // Test seam, dev builds only: `window.__howlFightT = 2.37` holds the fight at that moment,
      // so a screenshot can land mid-move. Vite strips this branch from production. It tests MODE,
      // not DEV: NODE_ENV=production is set machine-wide here, and that makes DEV false even on
      // the dev server.
      const held = import.meta.env.MODE !== "production" ? (window as { __howlFightT?: unknown }).__howlFightT : undefined;
      const goal = typeof held === "number" ? held : target();
      if (typeof held === "number" && held !== T) first = true;
      const before = T;
      if (first || still) { T = goal; first = false; }
      else if (T < goal) T = Math.min(goal, T + clamp((goal - T) * 2.5, 1, 4) * dt);
      else if (T > goal) T = Math.max(goal, T - clamp((T - goal) * 3, 1.5, 5) * dt);
      dir = T > before ? 1 : T < before ? -1 : dir;
      // Reduced motion: nothing moves on its own, so only draw when something changed.
      if (still && T === before && !dirty) return;
      dirty = false;
      const amb = still ? 0 : now / 1000;
      const amount = sample(TR.split, T);
      if (amount > 0.001) {
        const { C, cam } = draw(fx, amb);
        splitOpen(amount, C, cam);
      } else draw(ctx, amb);
      hud();
    };

    const start = () => {
      if (running || document.hidden) return;
      running = true;
      last = 0;
      raf = requestAnimationFrame(tick);
    };
    const stop = () => { running = false; cancelAnimationFrame(raf); };

    resize();
    const ro = new ResizeObserver(() => resize());
    ro.observe(pin);
    // the words set the fighters' size and the callout's place; web fonts can resize them late
    if (copy) ro.observe(copy);

    let near = false, inView = false;
    const nearIo = new IntersectionObserver(([e]) => {
      if (!e?.isIntersecting || near) return;
      near = true;
      load(RIG.atlas.src, (i) => { rig = i; });
      load(WOLF.src, (i) => { wolf = i; });
      nearIo.disconnect();
    }, { rootMargin: "150% 0px" });
    nearIo.observe(sec);
    const viewIo = new IntersectionObserver(([e]) => {
      inView = !!e?.isIntersecting;
      if (inView) start(); else stop();
    });
    viewIo.observe(sec);
    const onVis = () => { if (document.hidden) stop(); else if (inView) start(); };
    document.addEventListener("visibilitychange", onVis);

    return () => {
      stop();
      ro.disconnect();
      nearIo.disconnect();
      viewIo.disconnect();
      document.removeEventListener("visibilitychange", onVis);
    };
  }, []);

  return (
    <section id="fight" className="fight" ref={secRef} aria-labelledby="fight-title">
      <div className="fight-pin" ref={pinRef}>
        <canvas className="fight-canvas" ref={canvasRef} aria-hidden="true" />
        <p className="fight-callout" ref={calloutRef} aria-hidden="true" />
        <div className="fight-copy">
          <div className="fight-top">
            <p className="eyebrow">One night, five moves</p>
            <a className="fight-skip" href="#game">Skip the fight <span className="arrow" aria-hidden="true">→</span></a>
          </div>
          <h2 id="fight-title" className="fight-sr">How a game of Howl plays out, in five moves</h2>
          <ol className="fight-beats">
            {BEATS.map((b, i) => (
              <li key={b.move} className={`fight-beat${i === beat ? " on" : ""}`} aria-current={i === beat ? "step" : undefined}>
                <p className="fight-move"><span className="num">{two(i + 1)} / {two(BEATS.length)}</span>{b.move}</p>
                <h3>{b.title}</h3>
                <p className="fight-body">{b.body}</p>
              </li>
            ))}
          </ol>
          <a className={`btn btn-play btn-lg fight-cta${done ? " on" : ""}`} href="#game" tabIndex={done ? 0 : -1}>
            How a night goes <span className="arrow" aria-hidden="true">↓</span>
          </a>
        </div>
        <p className="fight-hits" aria-hidden="true">Hits <span ref={hitsRef} className="num">00</span> / {two(HIT_COUNT)}</p>
      </div>
    </section>
  );
}

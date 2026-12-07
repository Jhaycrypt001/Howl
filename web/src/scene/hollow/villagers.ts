// The Hollow's own villagers: eight people who live here, going about their day along the trodden
// paths. They are scenery, not players. They wear no mask and no brass seat stamp, their cloaks are
// undyed linen, their name tag says "villager", and nothing counts them: the "here" numbers come
// from the server's presence feed, which never hears of them.
//
// Where each one is comes from the clock alone (chainNow, which every browser shares with the
// server to within a second or so), so two players standing at the well see the same miller come
// down the same path. Only the turn of the head and a wave at whoever walks up are worked out in
// this browser.
//
// Nothing here reads the stage or the player: the caller passes the time and where you are, so the
// rounds can be walked in Node by smoke:villagers.
//
// Every leg runs along a path from layout.ts: out from the Owl's tree to a ring's way in, a
// landmark, or the south gate, and back. Between two spokes they go round the tree. Those runs are
// clear of every collider by construction (checked in smoke:villagers), so nothing here needs to
// push a body out of anything.
import { inRing, markFront, SLOTS, slotAngle } from "./layout.ts";

export interface Villager {
  key: string;
  name: string;
  /** Undyed cloth, lighter and warmer than any seat's cloak. */
  cloth: number;
  skin: number;
  x: number;
  z: number;
  yaw: number;
  speed: number;
  emote: 0 | 1 | 2;
  emoteAt: number;
}

interface Spec {
  name: string;
  cloth: number;
  skin: number;
  /** Walking pace, m/s: an amble, well under a player's walk. */
  pace: number;
  /** Which side of the path they keep to, metres. */
  lane: number;
  /** Where they like to go; a round is built from these. */
  likes: readonly Stop[];
}

type Stop = "well" | "stall" | "hall" | "board" | "gate" | `ring${number}`;

const PEOPLE: readonly Spec[] = [
  { name: "Hessa, the miller", cloth: 0x9c8c6c, skin: 0xd9a07a, pace: 1.15, lane: 0.35, likes: ["well", "stall", "ring1", "gate", "ring4"] },
  { name: "Old Gerrit, the woodcutter", cloth: 0x7d6c50, skin: 0xb07850, pace: 0.95, lane: -0.4, likes: ["hall", "gate", "ring2", "well", "ring3"] },
  { name: "Wenna, the weaver", cloth: 0xa39274, skin: 0x8d5a3b, pace: 1.2, lane: 0.25, likes: ["stall", "board", "ring0", "hall", "ring5"] },
  { name: "Pell, the shepherd", cloth: 0x8c7b5c, skin: 0xe0b090, pace: 1.3, lane: -0.3, likes: ["gate", "well", "ring1", "ring2", "board"] },
  { name: "Dorrit, the baker", cloth: 0xa08a66, skin: 0x6b4430, pace: 1.05, lane: 0.45, likes: ["well", "hall", "ring3", "stall", "gate"] },
  { name: "Corin, the lamplighter", cloth: 0x94846a, skin: 0xc68e6a, pace: 1.25, lane: -0.2, likes: ["ring0", "ring1", "ring2", "ring3", "ring4", "ring5"] },
  { name: "Agnet, the herb-wife", cloth: 0x8e8068, skin: 0x5a3a28, pace: 1.0, lane: 0.3, likes: ["stall", "well", "board", "ring5", "hall"] },
  { name: "Ulf, the smith", cloth: 0x9a8460, skin: 0xa86e4a, pace: 1.1, lane: -0.45, likes: ["hall", "stall", "ring4", "gate", "ring0"] },
];

/** Everyone who lives here. A phone draws only the first five; there's less to spare there. */
export const VILLAGERS = PEOPLE.length;
export const VILLAGERS_LOW = 5;

/** Round the tree they keep this far out: clear of the trunk (0.62) and of the Owl's own spot. */
const HUB = 2.3;

/* --- the stops ------------------------------------------------------------------------------- */

const angleOf = (x: number, z: number): number => Math.atan2(x, z);

/** How far to the side of where a player stands to use a landmark they keep to, in the landmark's
 *  own frame (as layout.ts's `beside`), away from its signpost, so they never stand on the spot
 *  you'd walk up to. */
const ASIDE = { well: -1.4, stall: 1.4, hall: -1.6 } as const;

/** Where a stop is: the point they stand on, and which spoke (angle from the tree) leads there. */
function stopAt(s: Stop): { x: number; z: number; a: number; face: number } {
  // the gate: just inside the clearing, a few steps past where you come in
  if (s === "gate") return { x: 0.9, z: 20.4, a: 0, face: 0 };
  if (s === "board") {
    // the board stands too near a ring for a spoke of its own: up the south path, then the spur
    const [x, z] = markFront("board");
    return { x, z, a: 0, face: angleOf(x - 0, z - 21.8) };
  }
  if (s.startsWith("ring")) {
    // a step to the side of a ring's way in, looking at the fire (the sign is on the other side)
    const k = Number(s.slice(4)) % SLOTS;
    const [x, z] = inRing(k, -1.3, 7.6);
    return { x, z, a: slotAngle(k), face: slotAngle(k) };
  }
  const m = s as keyof typeof ASIDE;
  const [fx, fz] = markFront(m);
  const a = angleOf(fx, fz);
  // the landmark faces the tree (ry = a + π), so its own "right" is (-cos a, sin a) in the world
  return { x: fx - Math.cos(a) * ASIDE[m], z: fz + Math.sin(a) * ASIDE[m], a, face: a };
}

/* --- a round, as timed straight legs ------------------------------------------------------------ */

interface Leg {
  x0: number;
  z0: number;
  x1: number;
  z1: number;
  /** When the leg starts and how long it takes, seconds into the round. */
  t0: number;
  dur: number;
  /** Standing still at the end of the leg's run: faces this way. */
  face: number | null;
}
interface Round {
  legs: Leg[];
  period: number;
  /** Where in the round this villager was at chainNow() = 0. */
  offset: number;
}

/** A small seeded random, so a round is the same in every browser. */
function rand(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function buildRound(p: Spec, idx: number): Round {
  const r = rand(0x4f1 + idx * 7919);
  // a dozen stops from their favourites, never the same twice running
  const stops: Stop[] = [];
  for (let i = 0; i < 12; i++) {
    let s = p.likes[Math.floor(r() * p.likes.length)] as Stop;
    if (s === stops[stops.length - 1]) s = p.likes[(p.likes.indexOf(s) + 1) % p.likes.length] as Stop;
    stops.push(s);
  }
  if (stops[0] === stops[stops.length - 1]) stops.pop();

  const legs: Leg[] = [];
  let t = 0;
  const lane = p.lane;
  // a point `rad` out along spoke `a`, kept `lane` to one side of it
  const spoke = (a: number, rad: number): [number, number] => [Math.sin(a) * rad + Math.cos(a) * lane, Math.cos(a) * rad - Math.sin(a) * lane];
  const walk = (x0: number, z0: number, x1: number, z1: number, face: number | null = null, wait = 0) => {
    const d = Math.hypot(x1 - x0, z1 - z0);
    if (d > 1e-3) {
      legs.push({ x0, z0, x1, z1, t0: t, dur: d / p.pace, face: null });
      t += d / p.pace;
    }
    if (wait > 0) {
      legs.push({ x0: x1, z0: z1, x1, z1, t0: t, dur: wait, face });
      t += wait;
    }
  };
  const hubR = HUB + Math.abs(lane);
  for (let i = 0; i < stops.length; i++) {
    const from = stopAt(stops[i] as Stop);
    const to = stopAt(stops[(i + 1) % stops.length] as Stop);
    // the way back from where they stood: off the spur first, if they were at the board
    // (at the board they stood right at the spur's end, not to one side of it)
    let [x, z] = stops[i] === "board" ? [from.x, from.z] : [from.x + Math.cos(from.a) * lane, from.z - Math.sin(from.a) * lane];
    if (stops[i] === "board") {
      const [sx, sz] = spoke(0, 21.8);
      walk(x, z, sx, sz);
      [x, z] = [sx, sz];
    }
    const [hx, hz] = spoke(from.a, hubR);
    walk(x, z, hx, hz);
    // round the tree from one spoke to the next, the short way, in 15° steps
    let da = to.a - from.a;
    while (da > Math.PI) da -= Math.PI * 2;
    while (da < -Math.PI) da += Math.PI * 2;
    const steps = Math.max(1, Math.ceil(Math.abs(da) / (Math.PI / 12)));
    let [px, pz] = [hx, hz];
    for (let s = 1; s <= steps; s++) {
      const a = from.a + (da * s) / steps;
      const [nx, nz] = spoke(a, hubR);
      walk(px, pz, nx, nz);
      [px, pz] = [nx, nz];
    }
    // out along the next spoke, and a while standing there
    const wait = 5 + r() * 10;
    if (stops[(i + 1) % stops.length] === "board") {
      const [sx, sz] = spoke(0, 21.8);
      walk(px, pz, sx, sz);
      walk(sx, sz, to.x, to.z, to.face, wait);
    } else {
      const [tx, tz] = [to.x + Math.cos(to.a) * lane, to.z - Math.sin(to.a) * lane];
      walk(px, pz, tx, tz, to.face, wait);
    }
  }
  return { legs, period: t, offset: r() * t };
}

/* --- this frame -------------------------------------------------------------------------------- */

const rounds = PEOPLE.map(buildRound);
export const villagers: Villager[] = PEOPLE.map((p, i) => ({
  key: `v${i}`,
  name: `${p.name} · villager`,
  cloth: p.cloth,
  skin: p.skin,
  x: 0,
  z: 0,
  yaw: 0,
  speed: 0,
  emote: 0,
  emoteAt: -1e9,
}));
const lastWave = new Float64Array(VILLAGERS).fill(-1e9);

/** Where a round puts someone at `t` seconds into it. */
export function placeOn(round: Round, t: number): { x: number; z: number; moving: boolean; face: number | null; dx: number; dz: number } {
  const tt = ((t % round.period) + round.period) % round.period;
  // binary search for the leg
  const L = round.legs;
  let lo = 0;
  let hi = L.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if ((L[mid] as Leg).t0 <= tt) lo = mid;
    else hi = mid - 1;
  }
  const g = L[lo] as Leg;
  const f = Math.min(1, Math.max(0, (tt - g.t0) / g.dur));
  return { x: g.x0 + (g.x1 - g.x0) * f, z: g.z0 + (g.z1 - g.z0) * f, moving: g.face === null, face: g.face, dx: g.x1 - g.x0, dz: g.z1 - g.z0 };
}

/** For the smoke: every round's legs. */
export const roundsForTest = (): readonly { name: string; legs: readonly Leg[]; period: number }[] =>
  rounds.map((r, i) => ({ name: (PEOPLE[i] as Spec).name, legs: r.legs, period: r.period }));

const wrap = (a: number): number => {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
};

/** Moves the first `count` along their rounds. Called once a frame, before the figures are drawn.
 *  `now` is the shared clock (chainNow), `t` the frame clock the emotes are timed on, and
 *  (youX, youZ) where you stand. */
export function stepVillagers(dt: number, now: number, t: number, youX: number, youZ: number, count = VILLAGERS): void {
  for (let i = 0; i < count; i++) {
    const v = villagers[i] as Villager;
    const r = rounds[i] as Round;
    const p = placeOn(r, now + r.offset);
    const pace = (PEOPLE[i] as Spec).pace;
    v.x = p.x;
    v.z = p.z;
    v.speed += ((p.moving ? pace : 0) - v.speed) * (1 - Math.exp(-6 * dt));

    // which way to look: where they're going, what they came to see, or you, if you're close
    const near = Math.hypot(youX - v.x, youZ - v.z);
    let want = p.moving ? Math.atan2(p.dx, p.dz) : (p.face ?? v.yaw);
    if (near < 3.2) {
      const toYou = Math.atan2(youX - v.x, youZ - v.z);
      if (!p.moving || Math.abs(wrap(toYou - want)) < 1.2) want = toYou;
      // a wave for someone who walks up, once in a while
      if (near < 2.6 && t - (lastWave[i] as number) > 40) {
        lastWave[i] = t;
        v.emote = 1;
        v.emoteAt = t;
      }
    }
    v.yaw += wrap(want - v.yaw) * (1 - Math.exp(-5 * dt));
    v.yaw = wrap(v.yaw);
  }
}

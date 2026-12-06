// The fifteen at the fire: hooded, masked, seated on their logs.
//
// Every figure is built from the same few shapes, drawn instanced: a cloak, a hood, a mask from the
// seat's cell in the mask atlas, hands, boots, a brass belt stamp. A figure is its seat: it appears
// when the seat is taken, leans in when its seat speaks, reaches for the fire when its seat seals,
// and turns to look at whoever is talking. All of that is public.
//
// The wolf is in here too, and nobody can see it until the reveal hands over the two seats: the
// ears, the snout and the eyes are geometry made in code, at scale zero for every seat, so nothing
// fetched or drawn differs between a wolf's seat and anyone else's. The one exception is local:
// if this browser decrypted a wolf card, the partner's eyes glow faintly behind their mask, here
// and nowhere else.
import { useFrame, useThree, type ThreeEvent } from "@react-three/fiber";
import { useLayoutEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { SEATS } from "@howl/shared/rules.ts";
import { around, facingIn, RING } from "./layout.ts";
import { albedo, hollow, patch, tinted, type Textures } from "./mats.ts";
import { bodies, PICK_R, type Walker } from "./night/bodies.ts";
import { nightNote } from "./night/walk.ts";
import { clock, cue, patchStage, placeOf, REDUCED, stage } from "./stage.ts";

/* --- timing ----------------------------------------------------------------------------------- */

/** Seconds between the first wolf's unmasking and the second's. */
export const WOLF_GAP = 5.5;
/** When the reveal pulls back and the coins go out. */
export const REVEAL_DONE = WOLF_GAP * 2;

const clamp01 = (x: number): number => (x < 0 ? 0 : x > 1 ? 1 : x);
const ramp = (x: number, a: number, b: number): number => {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};
const outBack = (x: number): number => {
  const c = 1.9;
  const u = x - 1;
  return 1 + (c + 1) * u * u * u + c * u * u;
};
const toward = (cur: number, want: number, rate: number, dt: number): number => cur + (want - cur) * (1 - Math.exp(-rate * dt));

/** Seconds into the reveal on this screen, or null outside it. Huge when it played long ago. */
export function revealTime(): number | null {
  if (stage.mode !== "reveal" || !stage.reveal) return null;
  return clock() - cue.reveal;
}

/* --- poses: what each figure is doing, eased frame by frame ------------------------------------ */

export interface Pose {
  shown: number;
  sit: number;
  lean: number;
  yaw: number;
  look: number;
  breath: number;
  grow: number;
  wolf: number;
  eyes: number;
  mask: number;
  shake: number;
  hand: number;
  talk: number;
}
const restPose = (): Pose => ({ shown: 0, sit: 1, lean: 0.06, yaw: 0, look: 0.15, breath: 0, grow: 1, wolf: 0, eyes: 0, mask: 0, shake: 0, hand: 0, talk: 0 });
export const poses: Pose[] = Array.from({ length: SEATS }, restPose);

/** Each seat's log, fixed: +z toward the fire. */
const seatM: THREE.Matrix4[] = Array.from({ length: SEATS }, (_, i) => {
  const [x, z] = around(i, RING);
  return new THREE.Matrix4().compose(new THREE.Vector3(x, 0, z), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), facingIn(i)), new THREE.Vector3(1, 1, 1));
});
/** Each figure, as drawn this frame. */
export const rootM: THREE.Matrix4[] = Array.from({ length: SEATS }, () => new THREE.Matrix4());
/** Each head's frame: +z out through the mask. */
export const headM: THREE.Matrix4[] = Array.from({ length: SEATS }, () => new THREE.Matrix4());

export function headWorld(i: number, out: THREE.Vector3): THREE.Vector3 {
  const m = headM[i];
  return m ? out.setFromMatrixPosition(m) : out.set(0, 1.2, 0);
}
/** The right hand, where a seal leaves from. */
export const handAt: THREE.Vector3[] = Array.from({ length: SEATS }, () => new THREE.Vector3());

/** Which way seat i must turn its head to face seat j, wherever each stands: + is to its left. */
function yawToward(i: number, j: number): number {
  const bi = bodies[i] as Walker;
  const bj = bodies[j] as Walker;
  const dx = bj.x - bi.x;
  const dz = bj.z - bi.z;
  const a = bi.yaw;
  const c = Math.cos(a);
  const s = Math.sin(a);
  return Math.atan2(c * dx - s * dz, s * dx + c * dz);
}
const NECK = 1.15;

/** Sets every pose for this frame. Called once per frame, before anything reads `poses`. */
function updatePoses(dt: number): void {
  const t = clock();
  const rv = stage.mode === "reveal" ? stage.reveal : null;
  const rt = rv ? t - cue.reveal : -1;
  const focusWolf = rv && rt >= 0 && rt < REVEAL_DONE ? rv.wolves[rt < WOLF_GAP ? 0 : 1] : null;

  // who's talking, and who just sealed: everyone else turns to look
  let speaker = -1;
  let spokeAt = -1e9;
  let sealer = -1;
  let sealAt = -1e9;
  for (let j = 0; j < SEATS; j++) {
    const sp = cue.speak[j] ?? -1e9;
    if (sp > spokeAt && t - sp < 4) {
      spokeAt = sp;
      speaker = j;
    }
    const se = cue.seal[j] ?? -1e9;
    if (se > sealAt && t - se < 1.6) {
      sealAt = se;
      sealer = j;
    }
  }

  for (let i = 0; i < SEATS; i++) {
    const p = poses[i] as Pose;
    const s = stage.seats[i];
    const present = !!s?.taken && stage.mode !== "lobby";
    const tj = t - (cue.join[i] ?? -1e9);
    const joining = present && tj >= 0 && tj < 1.8;

    // arriving: up out of nothing, standing, then down onto the log
    if (joining) p.shown = outBack(clamp01(tj / 0.5));
    else p.shown = toward(p.shown, present ? 1 : 0, 5, dt);
    let sit = joining ? ramp(tj, 0.7, 1.5) : 1;

    // the idle: a slow look around, mostly at the fire
    let lean = 0.06 + Math.sin(t * 0.21 + i) * 0.03;
    let yaw = Math.sin(t * 0.13 + i * 1.7) * 0.22 + Math.sin(t * 0.051 + i * 0.6) * 0.12;
    let look = 0.16 + Math.sin(t * 0.17 + i * 2.1) * 0.05;

    // speaking: lean in, a hand up
    const ts = t - (cue.speak[i] ?? -1e9);
    let talk = ts >= 0 && ts < 2.6 ? ramp(ts, 0, 0.25) * (1 - ramp(ts, 2.0, 2.6)) : 0;
    lean += talk * 0.16;
    look += talk * Math.sin(t * 9 + i) * 0.04;

    // sealing: reach for the fire and press
    const tsl = t - (cue.seal[i] ?? -1e9);
    const hand = tsl >= 0 && tsl < 1.5 ? ramp(tsl, 0, 0.35) * (1 - ramp(tsl, 0.95, 1.5)) : 0;
    lean += hand * 0.26;

    // and everyone looks at whoever's doing something
    const watch = focusWolf !== null ? focusWolf : speaker >= 0 ? speaker : sealer;
    if (watch >= 0 && watch !== i) {
      yaw = Math.max(-NECK, Math.min(NECK, yawToward(i, watch)));
      look = 0.05;
    }

    let grow = 1;
    let wolf = 0;
    let eyes = stage.card === "wolf" && stage.partner === i ? 0.4 : 0;
    let mask = 0;
    let shake = 0;
    if (rv) {
      const k = rv.wolves.indexOf(i);
      if (k >= 0) {
        const tk = rt - k * WOLF_GAP;
        shake = REDUCED ? 0 : tk >= 0.6 && tk < 1.0 ? ramp(tk, 0.6, 0.95) : 0;
        mask = clamp01(tk - 1.0);
        wolf = tk < 1.6 ? 0 : outBack(clamp01((tk - 1.6) / 0.6));
        eyes = Math.max(eyes, ramp(tk, 1.6, 2.0));
        const up = ramp(tk, 2.0, 3.0);
        sit = Math.min(sit, 1 - up);
        grow = 1 + 0.3 * up;
        const howl = ramp(tk, 3.0, 3.4) * (1 - ramp(tk, 4.6, 5.2));
        if (tk >= 0) {
          yaw = toward(p.yaw, 0, 4, dt);
          look = -0.8 * howl + 0.1 * (1 - howl);
          lean = 0.02 - 0.14 * howl;
        }
      } else if (rt >= REVEAL_DONE + 0.5 && rt < REVEAL_DONE + 3.5 && rv.winners.includes(i)) {
        talk = Math.max(talk, ramp(rt, REVEAL_DONE + 0.5, REVEAL_DONE + 0.9) * (1 - ramp(rt, REVEAL_DONE + 3, REVEAL_DONE + 3.5)));
      }
    }

    // up and walking: eyes mostly ahead, and the walk says how far down onto the log it is
    const b = bodies[i] as Walker;
    if (b.up) yaw *= 1 - Math.min(0.85, b.speed / 2.5);
    p.sit = b.up ? b.sit : rv && rv.wolves.includes(i) ? sit : toward(p.sit, sit, joining ? 30 : 4, dt);
    p.lean = toward(p.lean, lean, 5, dt);
    p.yaw = toward(p.yaw, yaw, 3.2, dt);
    p.look = toward(p.look, look, 4, dt);
    p.breath = Math.sin(t * 1.5 + i * 1.3);
    p.grow = grow;
    p.wolf = wolf;
    p.eyes = toward(p.eyes, eyes, 8, dt);
    p.mask = mask;
    p.shake = shake;
    p.hand = hand;
    p.talk = toward(p.talk, talk, 8, dt);
  }
}

/* --- geometry ----------------------------------------------------------------------------------- */

/** The cloak's profile, standing: height, half-width, half-depth. */
const PROFILE: readonly (readonly [number, number, number])[] = [
  [0, 0.4, 0.36],
  [0.35, 0.36, 0.3],
  [0.8, 0.3, 0.22],
  [1.1, 0.3, 0.19],
  [1.32, 0.32, 0.18],
  [1.44, 0.24, 0.15],
  [1.5, 0.08, 0.07],
];

export function cloakGeometry(): THREE.BufferGeometry {
  const SEG = 28;
  const at = (i: number) => PROFILE[Math.max(0, Math.min(PROFILE.length - 1, i))] as readonly [number, number, number];
  const rows: [number, number, number][] = [];
  for (let k = 0; k < PROFILE.length - 1; k++) {
    for (let s = 0; s < 4; s++) {
      const u = s / 4;
      const p0 = at(k - 1);
      const p1 = at(k);
      const p2 = at(k + 1);
      const p3 = at(k + 2);
      const cr = (c: 0 | 1 | 2) =>
        0.5 * (2 * p1[c] + (-p0[c] + p2[c]) * u + (2 * p0[c] - 5 * p1[c] + 4 * p2[c] - p3[c]) * u * u + (-p0[c] + 3 * p1[c] - 3 * p2[c] + p3[c]) * u * u * u);
      rows.push([cr(0), cr(1), cr(2)]);
    }
  }
  rows.push([...at(PROFILE.length - 1)]);
  const pos: number[] = [];
  const uv: number[] = [];
  rows.forEach(([y, w, d]) => {
    const fold = 0.07 * Math.pow(Math.max(0, 1 - y / 1.5), 1.5);
    for (let j = 0; j <= SEG; j++) {
      // the seam is at the back
      const a = Math.PI + (j / SEG) * Math.PI * 2;
      const f = fold * (0.6 * Math.sin(a * 7 + 0.5) + 0.4 * Math.sin(a * 13 + 1.9));
      pos.push(Math.sin(a) * (w + f), y, Math.cos(a) * (d + f * 0.8));
      uv.push((j / SEG) * 3, (y / 1.5) * 2);
    }
  });
  const idx: number[] = [];
  for (let r = 0; r < rows.length - 1; r++) {
    for (let j = 0; j < SEG; j++) {
      const a = r * (SEG + 1) + j;
      const b = a + SEG + 1;
      // wound so the outside faces out: wound the other way, the whole cloak counted as its own
      // inside and hollow() dimmed it to a silhouette
      idx.push(a, a + 1, b, a + 1, b + 1, b);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  tinted(g, 0xffffff, 0.5);
  return g;
}

/** The hood, in the head's frame: a pointed cowl with an oval opening for the face, and the dark
 *  inside of it. */
export function hoodGeometry(): THREE.BufferGeometry {
  const sph = new THREE.SphereGeometry(1, 22, 16, 0, Math.PI * 2, 0, Math.PI * 0.84);
  const p = sph.getAttribute("position") as THREE.BufferAttribute;
  const orig = Float32Array.from(p.array as Float32Array);
  for (let i = 0; i < p.count; i++) {
    let x = p.getX(i);
    let y = p.getY(i);
    let z = p.getZ(i);
    if (y > 0.4) {
      const k = (y - 0.4) / 0.6;
      z -= k * k * 0.65;
      y += k * k * 0.32;
    }
    if (y < -0.3) {
      const f = 1 + (-0.3 - y) * 0.9;
      x *= f;
      z *= f;
    }
    p.setXYZ(i, x * 0.19, y * 0.21 + 0.02, z * 0.22 - 0.02);
  }
  sph.computeVertexNormals();
  const n = sph.getAttribute("normal") as THREE.BufferAttribute;
  const u = sph.getAttribute("uv") as THREE.BufferAttribute;
  const index = sph.getIndex() as THREE.BufferAttribute;
  const P: number[] = [];
  const N: number[] = [];
  const U: number[] = [];
  for (let t = 0; t < index.count; t += 3) {
    const a = index.getX(t);
    const b = index.getX(t + 1);
    const c = index.getX(t + 2);
    // the face window, judged on the round sphere
    const cx = ((orig[a * 3] as number) + (orig[b * 3] as number) + (orig[c * 3] as number)) / 3;
    const cy = ((orig[a * 3 + 1] as number) + (orig[b * 3 + 1] as number) + (orig[c * 3 + 1] as number)) / 3;
    const cz = ((orig[a * 3 + 2] as number) + (orig[b * 3 + 2] as number) + (orig[c * 3 + 2] as number)) / 3;
    const l = Math.hypot(cx, cy, cz) || 1;
    if (cz / l > 0.5 && cy / l > -0.66 && cy / l < 0.5 && Math.abs(cx / l) < 0.78) continue;
    for (const v of [a, b, c]) {
      P.push(p.getX(v), p.getY(v), p.getZ(v));
      N.push(n.getX(v), n.getY(v), n.getZ(v));
      U.push(u.getX(v) * 2, u.getY(v));
    }
  }
  const hood = new THREE.BufferGeometry();
  hood.setAttribute("position", new THREE.Float32BufferAttribute(P, 3));
  hood.setAttribute("normal", new THREE.Float32BufferAttribute(N, 3));
  hood.setAttribute("uv", new THREE.Float32BufferAttribute(U, 2));
  tinted(hood, 0xffffff, 0.3);
  const inner = new THREE.SphereGeometry(0.125, 12, 8).toNonIndexed();
  inner.translate(0, 0, -0.01);
  tinted(inner, 0x0a0807, 0);
  return mergeGeometries([hood, inner]);
}

/** A mask: a plate curved to a face, in the head's frame. */
export function maskGeometry(): THREE.BufferGeometry {
  const g = new THREE.PlaneGeometry(0.27, 0.3, 8, 8);
  const p = g.getAttribute("position") as THREE.BufferAttribute;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i);
    const y = p.getY(i);
    p.setZ(i, -((x / 0.135) ** 2) * 0.045 - ((y / 0.15) ** 2) * 0.018);
  }
  g.computeVertexNormals();
  g.translate(0, -0.005, 0.17);
  return g;
}

/** The wolf under the mask: a muzzle out of the hood's opening, ears up through the cowl. Made
 *  here, for every seat alike, so there is nothing to download that only a wolf's screen needs. */
function wolfGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const add = (g: THREE.BufferGeometry, hex: number, shade = 0.2) => parts.push(tinted(g.index ? g.toNonIndexed() : g, hex, shade));
  const face = new THREE.SphereGeometry(0.125, 12, 9);
  face.scale(1, 0.95, 0.9);
  face.translate(0, 0.005, 0.045);
  add(face, 0x4a4038, 0.4);
  const snout = new THREE.CylinderGeometry(0.035, 0.07, 0.24, 8, 1);
  snout.rotateX(Math.PI / 2);
  snout.translate(0, -0.04, 0.24);
  add(snout, 0x564a40, 0.5);
  const jaw = new THREE.CylinderGeometry(0.025, 0.05, 0.18, 7, 1);
  jaw.rotateX(Math.PI / 2 + 0.12);
  jaw.translate(0, -0.085, 0.2);
  add(jaw, 0x3a322b, 0.2);
  const nose = new THREE.SphereGeometry(0.026, 8, 6);
  nose.translate(0, -0.03, 0.36);
  add(nose, 0x090707, 0);
  for (const s of [-1, 1]) {
    const ear = new THREE.ConeGeometry(0.055, 0.17, 4, 1);
    ear.rotateZ(-s * 0.32);
    ear.translate(s * 0.095, 0.24, 0.0);
    add(ear, 0x3e352e, 0.35);
  }
  return mergeGeometries(parts);
}

/** The ground darkened under each figure and stretched away from the fire. */
export const SHADOW_V = /* glsl */ `
varying vec2 vUv;
attribute float aShadow;
varying float vShadow;
void main() {
  vUv = uv; vShadow = aShadow;
  gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0);
}`;
export const SHADOW_F = /* glsl */ `
uniform float uFire;
varying vec2 vUv; varying float vShadow;
void main() {
  // u across, v along: 0 at the figure, 1 at the streak's end
  float across = abs(vUv.x - 0.5) * 2.0;
  float along = vUv.y;
  float streak = (1.0 - smoothstep(0.15, 1.0, along)) * (1.0 - smoothstep(0.35 + along * 0.4, 1.0, across)) * smoothstep(0.0, 0.18, along);
  vec2 c = vec2((vUv.x - 0.5) * 2.0, (along - 0.18) * 3.4);
  float blob = 1.0 - smoothstep(0.2, 1.0, length(c));
  float a = max(streak * 0.55 * uFire, blob * 0.6) * vShadow;
  gl_FragColor = vec4(0.0, 0.0, 0.0, a);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

/* --- the component ------------------------------------------------------------------------------ */

/** Muted cloth, one per seat. Nothing about a seat's colour means anything. */
export const CLOTH = [0x5b6a56, 0x6b5546, 0x4e5664, 0x7a4f45, 0x66644f, 0x535a6a, 0x7e6646, 0x554c4c, 0x675870, 0x587066, 0x7c6e58, 0x48565a, 0x775c4c, 0x5c5446, 0x686868];
const SALMON = new THREE.Color(0xff7a5c);

/** The cloth every figure wears, in the square and in the Hollow: one set of programs for both. */
export function clothMaterials(tex: Textures) {
  const cloth = tex.burlap;
  const cloakM = hollow(
    patch(new THREE.MeshStandardMaterial({ map: cloth, color: albedo("burlap"), vertexColors: true, roughness: 0.95 }), "sit", (s) => {
      s.vertexShader = s.vertexShader
        .replace(
          "#include <common>",
          /* glsl */ `#include <common>
          attribute vec4 aPose;
          // seated: the legs fold forward under the cloak and the body drops onto the log
          vec3 howlSit(vec3 p, vec4 pose) {
            vec3 q = p;
            float chest = smoothstep(0.85, 1.2, p.y) * (1.0 - smoothstep(1.3, 1.48, p.y));
            q.xz *= 1.0 + pose.w * 0.022 * chest;
            q.y += pose.w * 0.006 * smoothstep(1.1, 1.45, p.y);
            float len = max(length(p.xz), 1e-4);
            float front = smoothstep(-0.2, 0.6, p.z / len);
            float u = clamp(p.y / 0.9, 0.0, 1.0);
            float yFront = u > 0.55 ? mix(0.48, 0.46, (u - 0.55) / 0.45) : u / 0.55 * 0.48;
            float yBack = u * 0.46;
            vec3 s = q;
            if (p.y < 0.9) {
              s.y = mix(yBack, yFront, front);
              s.z += front * 0.46 * (1.0 - smoothstep(0.55, 1.0, u));
              s.xz *= 1.0 + (1.0 - u) * 0.12 * (1.0 - front);
            } else {
              s.y -= 0.44;
            }
            q = mix(q, s, pose.x);
            float hip = mix(0.9, 0.46, pose.x);
            float a = pose.y * smoothstep(0.85, 1.05, p.y);
            float dy = q.y - hip;
            float c = cos(a), sn = sin(a);
            q = vec3(q.x, hip + dy * c - q.z * sn, q.z * c + dy * sn);
            float tw = pose.z * 0.45 * smoothstep(1.0, 1.45, p.y);
            float ct = cos(tw), st = sin(tw);
            q.xz = vec2(q.x * ct + q.z * st, -q.x * st + q.z * ct);
            return q;
          }
          vec3 howlSitN(vec3 p, vec3 n, vec4 pose) {
            float len = max(length(p.xz), 1e-4);
            float front = smoothstep(-0.2, 0.6, p.z / len);
            float u = clamp(p.y / 0.9, 0.0, 1.0);
            float lap = front * smoothstep(0.5, 0.7, u) * (1.0 - smoothstep(0.92, 1.0, u)) * step(p.y, 0.9);
            vec3 m = normalize(mix(n, vec3(n.x * 0.3, 1.0, n.z * 0.3), lap * pose.x));
            float a = pose.y * smoothstep(0.85, 1.05, p.y);
            float c = cos(a), s = sin(a);
            m = vec3(m.x, m.y * c - m.z * s, m.z * c + m.y * s);
            float tw = pose.z * 0.45 * smoothstep(1.0, 1.45, p.y);
            float ct = cos(tw), st = sin(tw);
            m.xz = vec2(m.x * ct + m.z * st, -m.x * st + m.z * ct);
            return m;
          }`,
        )
        .replace("#include <beginnormal_vertex>", "#include <beginnormal_vertex>\nobjectNormal = howlSitN(position, objectNormal, aPose);")
        .replace("#include <begin_vertex>", "#include <begin_vertex>\ntransformed = howlSit(position, aPose);");
    }),
    0.12,
  );
  const hoodM = hollow(new THREE.MeshStandardMaterial({ map: cloth, color: albedo("burlap"), vertexColors: true, roughness: 0.95 }), 0.05);
  const maskM = patch(new THREE.MeshStandardMaterial({ map: tex.masks, alphaTest: 0.45, roughness: 0.55, side: THREE.DoubleSide }), "cell", (s) => {
    s.vertexShader = s.vertexShader
      .replace("#include <common>", "#include <common>\nattribute vec2 aCell;")
      .replace("#include <uv_vertex>", "#include <uv_vertex>\n#ifdef USE_MAP\nvMapUv = vMapUv * vec2(0.2, 1.0 / 3.0) + aCell;\n#endif");
  });
  const limbM = new THREE.MeshStandardMaterial({ roughness: 0.7, metalness: 0.15 });
  return { cloakM, hoodM, maskM, limbM };
}

export function Figures({ tex }: { tex: Textures }) {
  const cloak = useRef<THREE.InstancedMesh>(null);
  const hood = useRef<THREE.InstancedMesh>(null);
  const mask = useRef<THREE.InstancedMesh>(null);
  const eyes = useRef<THREE.InstancedMesh>(null);
  const wolf = useRef<THREE.InstancedMesh>(null);
  const limbs = useRef<THREE.InstancedMesh>(null);
  const shadows = useRef<THREE.InstancedMesh>(null);
  const marks = useRef<THREE.InstancedMesh>(null);
  const hit = useRef<THREE.InstancedMesh>(null);
  const gl = useThree((s) => s.gl);

  const pose = useMemo(() => new THREE.InstancedBufferAttribute(new Float32Array(SEATS * 4), 4), []);
  const shadowAmt = useMemo(() => new THREE.InstancedBufferAttribute(new Float32Array(SEATS), 1), []);
  const geos = useMemo(() => {
    const c = cloakGeometry();
    c.setAttribute("aPose", pose);
    const cells = new Float32Array(SEATS * 2);
    for (let i = 0; i < SEATS; i++) cells.set([(i % 5) / 5, (2 - Math.floor(i / 5)) / 3], i * 2);
    const m = maskGeometry();
    m.setAttribute("aCell", new THREE.InstancedBufferAttribute(cells, 2));
    const sh = new THREE.PlaneGeometry(1.5, 3.2);
    sh.rotateX(-Math.PI / 2);
    // from just in front of the log, out behind it, away from the fire
    sh.translate(0, 0.025, -1.6 + 0.55);
    sh.setAttribute("aShadow", shadowAmt);
    const hitG = new THREE.CylinderGeometry(0.5, 0.5, 1.9, 8);
    hitG.translate(0, 0.95, 0.15);
    const ring = new THREE.RingGeometry(1.0, 1.1, 48);
    ring.rotateX(-Math.PI / 2);
    ring.translate(0, 0.035, 0);
    return {
      cloak: c,
      hood: hoodGeometry(),
      mask: m,
      eye: new THREE.SphereGeometry(1, 8, 6),
      wolf: wolfGeometry(),
      limb: new THREE.IcosahedronGeometry(1, 1),
      shadow: sh,
      hit: hitG,
      ring,
    };
  }, [pose, shadowAmt]);

  const mats = useMemo(() => {
    const { cloakM, hoodM, maskM, limbM } = clothMaterials(tex);
    const eyeM = new THREE.MeshBasicMaterial({ color: new THREE.Color(3.2, 3.2, 3.2) });
    const wolfM = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, flatShading: true });
    const shadowM = new THREE.ShaderMaterial({
      vertexShader: SHADOW_V,
      fragmentShader: SHADOW_F,
      transparent: true,
      depthWrite: false,
      uniforms: { uFire: { value: 1 } },
    });
    const ringM = new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false });
    const hitM = new THREE.MeshBasicMaterial();
    return { cloakM, hoodM, maskM, eyeM, wolfM, limbM, shadowM, ringM, hitM };
  }, [tex]);

  // per-seat colours, once
  useLayoutEffect(() => {
    const c = new THREE.Color();
    for (let i = 0; i < SEATS; i++) {
      c.setHex(CLOTH[i] as number);
      cloak.current?.setColorAt(i, c);
      hood.current?.setColorAt(i, c);
      wolf.current?.setColorAt(i, c.setRGB(1, 1, 1));
      eyes.current?.setColorAt(i * 2, c.setRGB(0, 0, 0));
      eyes.current?.setColorAt(i * 2 + 1, c);
      // two gloves, two boots, a brass stamp
      const glove = new THREE.Color(0x4a3a2e).multiplyScalar(0.85 + ((i * 37) % 10) / 40);
      limbs.current?.setColorAt(i * 5, glove);
      limbs.current?.setColorAt(i * 5 + 1, glove);
      limbs.current?.setColorAt(i * 5 + 2, c.setHex(0x2a211b));
      limbs.current?.setColorAt(i * 5 + 3, c);
      limbs.current?.setColorAt(i * 5 + 4, c.setHex(0xc0913e));
    }
    marks.current?.setColorAt(0, c.setHex(0xf0a640));
    marks.current?.setColorAt(1, c.setHex(0x5a4a34));
    for (const m of [cloak, hood, wolf, eyes, limbs, marks]) {
      const im = m.current;
      if (im?.instanceColor) im.instanceColor.needsUpdate = true;
    }
  }, [geos, mats]);

  // scratch
  const k = useMemo(
    () => ({
      m: new THREE.Matrix4(),
      n: new THREE.Matrix4(),
      v: new THREE.Vector3(),
      q: new THREE.Quaternion(),
      e: new THREE.Euler(0, 0, 0, "YXZ"),
      s: new THREE.Vector3(),
      p0: new THREE.Vector3(),
      p1: new THREE.Vector3(),
      q0: new THREE.Quaternion(),
      q1: new THREE.Quaternion(),
      s0: new THREE.Vector3(),
      s1: new THREE.Vector3(),
      zero: new THREE.Matrix4().makeScale(0, 0, 0),
      up: new THREE.Vector3(0, 1, 0),
      c: new THREE.Color(),
      maskDown: Array.from({ length: SEATS }, (_, i) =>
        seatM[i]!.clone()
          .multiply(new THREE.Matrix4().makeTranslation(0.24, 0.03, 1.15))
          .multiply(new THREE.Matrix4().makeRotationY(0.7))
          .multiply(new THREE.Matrix4().makeRotationX(-Math.PI / 2))
          .multiply(new THREE.Matrix4().makeTranslation(0, 0.005, -0.17)),
      ),
    }),
    [],
  );

  useFrame((_, rawDt) => {
    const dt = Math.min(rawDt, 0.1);
    updatePoses(dt);
    const im = {
      cloak: cloak.current,
      hood: hood.current,
      mask: mask.current,
      eyes: eyes.current,
      wolf: wolf.current,
      limbs: limbs.current,
      shadows: shadows.current,
      marks: marks.current,
      hit: hit.current,
    };
    if (!im.cloak || !im.hood || !im.mask || !im.eyes || !im.wolf || !im.limbs || !im.shadows || !im.marks || !im.hit) return;
    const t = clock();
    const { m, n, v, q, e, s } = k;
    const arr = pose.array as Float32Array;
    const limbIM = im.limbs;

    for (let i = 0; i < SEATS; i++) {
      const p = poses[i] as Pose;
      const root = rootM[i] as THREE.Matrix4;
      const head = headM[i] as THREE.Matrix4;
      const b = bodies[i] as Walker;
      const size = p.shown * p.grow * b.vis;
      const visible = size > 0.01;
      const sw = Math.sin(b.phase);
      const cw = Math.cos(b.phase);
      if (b.up) {
        // up and walking the square, with a bob in its step
        root.compose(v.set(b.x, Math.abs(sw) * 0.04 * b.amp, b.z), q.setFromAxisAngle(k.up, b.yaw), s.setScalar(size));
      } else {
        // standing, a figure steps forward off its log
        root.copy(seatM[i] as THREE.Matrix4).multiply(m.makeTranslation(0, 0, 0.38 * (1 - p.sit))).multiply(n.makeScale(size, size, size));
      }

      arr.set([p.sit, p.lean, p.yaw, p.breath], i * 4);
      if (!visible) {
        for (const x of [im.cloak, im.hood, im.mask, im.wolf, im.hit]) x.setMatrixAt(i, k.zero);
        im.eyes.setMatrixAt(i * 2, k.zero);
        im.eyes.setMatrixAt(i * 2 + 1, k.zero);
        for (let j = 0; j < 5; j++) im.limbs.setMatrixAt(i * 5 + j, k.zero);
        im.shadows.setMatrixAt(i, k.zero);
        head.copy(root);
        continue;
      }
      im.cloak.setMatrixAt(i, root);
      im.hit.setMatrixAt(i, p.shown > 0.5 ? root : k.zero);

      // the head: up on the hips, leaning with the body, turned and tipped on its own
      const hip = 0.9 - 0.44 * p.sit;
      const ca = Math.cos(p.lean);
      const sa = Math.sin(p.lean);
      v.set(0, hip + 0.74 * ca - 0.02 * sa, 0.02 * ca + 0.74 * sa);
      e.set(p.lean + p.look, p.yaw, 0);
      if (p.shake > 0) {
        e.x += Math.sin(t * 71) * 0.03 * p.shake;
        e.z += Math.sin(t * 53 + 1) * 0.03 * p.shake;
      }
      q.setFromEuler(e);
      head.copy(root).multiply(m.compose(v, q, s.set(1, 1, 1)));
      im.hood.setMatrixAt(i, head);

      // the mask: on the face, or falling, or on the ground
      if (p.mask <= 0) im.mask.setMatrixAt(i, head);
      else {
        const down = k.maskDown[i] as THREE.Matrix4;
        if (p.mask >= 1) im.mask.setMatrixAt(i, down);
        else {
          head.decompose(k.p0, k.q0, k.s0);
          down.decompose(k.p1, k.q1, k.s1);
          const f = p.mask;
          v.lerpVectors(k.p0, k.p1, f);
          v.y = k.p0.y + (k.p1.y - k.p0.y) * f * f;
          q.slerpQuaternions(k.q0, k.q1, f);
          // tumbling as it goes
          q.premultiply(k.q1.setFromAxisAngle(s.set(1, 0, 0.4).normalize(), Math.sin(f * Math.PI) * 1.6));
          s.lerpVectors(k.s0, k.s1, f);
          im.mask.setMatrixAt(i, m.compose(v, q, s));
        }
      }

      // the wolf, at scale zero until the reveal says otherwise
      im.wolf.setMatrixAt(i, p.wolf > 0.001 ? m.copy(head).multiply(n.makeScale(p.wolf, p.wolf, p.wolf)) : k.zero);
      for (const side of [0, 1]) {
        const j = i * 2 + side;
        if (p.eyes < 0.01) {
          im.eyes.setMatrixAt(j, k.zero);
          continue;
        }
        // on the mask while it's on, in the wolf's face after
        const ez = p.wolf > 0.5 ? 0.158 : 0.172;
        m.copy(head).multiply(n.compose(v.set(side ? 0.048 : -0.048, p.wolf > 0.5 ? 0.03 : 0.025, ez), q.identity(), s.setScalar(0.016)));
        im.eyes.setMatrixAt(j, m);
        im.eyes.setColorAt(j, k.c.copy(SALMON).multiplyScalar(p.eyes));
      }

      // hands on the knees, one to the fire when sealing, one up when talking
      const sit = p.sit;
      const lerp3 = (a: [number, number, number], b: [number, number, number], f: number): [number, number, number] => [
        a[0] + (b[0] - a[0]) * f,
        a[1] + (b[1] - a[1]) * f,
        a[2] + (b[2] - a[2]) * f,
      ];
      const right = lerp3(lerp3([-0.27, 0.84, 0.06 - sw * 0.16 * b.amp], [-0.13, 0.55, 0.4], sit), [-0.1, 0.8 - 0.08 * Math.max(0, p.hand - 0.8) * 5, 0.86], p.hand);
      const wave = Math.sin(t * 6 + i) * 0.04;
      const left = lerp3(lerp3([0.27, 0.84, 0.06 + sw * 0.16 * b.amp], [0.13, 0.55, 0.4], sit), [0.19, 1.25 - 0.4 * sit + wave, 0.42], p.talk);
      const limbAt = (j: number, x: number, y: number, z: number, sx: number, sy: number, sz: number) => {
        m.copy(root).multiply(n.compose(v.set(x, y, z), q.identity(), s.set(sx, sy, sz)));
        limbIM.setMatrixAt(i * 5 + j, m);
      };
      limbAt(0, right[0], right[1], right[2], 0.055, 0.045, 0.07);
      limbAt(1, left[0], left[1], left[2], 0.055, 0.045, 0.07);
      v.set(right[0], right[1], right[2]).applyMatrix4(root);
      (handAt[i] as THREE.Vector3).copy(v);
      const bootZ = 0.2 + 0.62 * sit;
      limbAt(2, -0.12, 0.055 + Math.max(0, cw) * 0.08 * b.amp, bootZ + sw * 0.22 * b.amp, 0.075, 0.06, 0.13);
      limbAt(3, 0.12, 0.055 + Math.max(0, -cw) * 0.08 * b.amp, bootZ - sw * 0.22 * b.amp, 0.075, 0.06, 0.13);
      // the brass stamp at the belt, which leans with the body
      const by = 1.0 - 0.44 * sit - hip;
      m.copy(root).multiply(n.compose(v.set(0, hip + by * ca - 0.215 * sa, 0.215 * ca + by * sa), q.setFromAxisAngle(s.set(1, 0, 0), p.lean), s.set(0.045, 0.045, 0.014)));
      im.limbs.setMatrixAt(i * 5 + 4, m);

      // the shadow: from the log, or from wherever it stands, away from the fire
      const shadowLen = n.makeScale(1, 1, 0.9 + 0.5 * p.grow * p.shown);
      if (b.up) im.shadows.setMatrixAt(i, m.compose(v.set(b.x, 0, b.z), q.setFromAxisAngle(k.up, Math.atan2(-b.x, -b.z)), s.set(1, 1, 1)).multiply(shadowLen));
      else im.shadows.setMatrixAt(i, m.copy(seatM[i] as THREE.Matrix4).multiply(shadowLen));
      shadowAmt.array[i] = p.shown * b.vis;
    }
    pose.needsUpdate = true;
    shadowAmt.needsUpdate = true;

    // the ring at your pick, and a fainter one wherever you could pick
    const ringAt = (j: number, seat: number | null, scale: number) => {
      if (seat === null || !stage.seats[seat]?.taken) {
        im.marks!.setMatrixAt(j, k.zero);
        return;
      }
      const b = bodies[seat] as Walker;
      im.marks!.setMatrixAt(j, m.compose(v.set(b.x, 0, b.z), q.identity(), s.setScalar(scale)));
    };
    ringAt(0, stage.pick || stage.sealing ? stage.target : null, 1 + Math.sin(t * 3) * 0.035);
    ringAt(1, stage.pick && stage.hover !== stage.target && stage.hover !== stage.me ? stage.hover : null, 1);

    for (const x of Object.values(im)) {
      if (!x) continue;
      x.instanceMatrix.needsUpdate = true;
      x.computeBoundingSphere();
    }
    if (im.eyes.instanceColor) im.eyes.instanceColor.needsUpdate = true;
  });

  // hover for the name, tap or click to accuse
  const seatOf = (e: ThreeEvent<PointerEvent | MouseEvent>): number | null => {
    const id = e.instanceId;
    return id !== undefined && id >= 0 && id < SEATS && stage.seats[id]?.taken ? id : null;
  };
  const cursor = (seat: number | null) => {
    gl.domElement.style.cursor = seat !== null && stage.pick && seat !== stage.me ? "pointer" : "";
  };

  return (
    <>
      <instancedMesh ref={cloak} args={[geos.cloak, mats.cloakM, SEATS]} frustumCulled={false} />
      <instancedMesh ref={hood} args={[geos.hood, mats.hoodM, SEATS]} frustumCulled={false} />
      <instancedMesh ref={mask} args={[geos.mask, mats.maskM, SEATS]} frustumCulled={false} />
      <instancedMesh ref={eyes} args={[geos.eye, mats.eyeM, SEATS * 2]} frustumCulled={false} />
      <instancedMesh ref={wolf} args={[geos.wolf, mats.wolfM, SEATS]} frustumCulled={false} />
      <instancedMesh ref={limbs} args={[geos.limb, mats.limbM, SEATS * 5]} frustumCulled={false} />
      <instancedMesh ref={shadows} args={[geos.shadow, mats.shadowM, SEATS]} frustumCulled={false} renderOrder={-1} />
      <instancedMesh ref={marks} args={[geos.ring, mats.ringM, 2]} frustumCulled={false} />
      <instancedMesh
        ref={hit}
        args={[geos.hit, mats.hitM, SEATS]}
        visible={false}
        // Raycasting ignores `visible`: in the Hollow these hidden seats still sit in the scene, so
        // they step aside and let the Hollow's own figures take the pointer.
        onPointerMove={(e) => {
          if (placeOf(stage.mode) !== "square") return;
          e.stopPropagation();
          const seat = seatOf(e);
          cursor(seat);
          if (stage.hover !== seat) patchStage({ hover: seat });
        }}
        onPointerOut={() => {
          if (placeOf(stage.mode) !== "square") return;
          cursor(null);
          if (stage.hover !== null) patchStage({ hover: null });
        }}
        onClick={(e) => {
          if (placeOf(stage.mode) !== "square") return;
          e.stopPropagation();
          const seat = seatOf(e);
          if (seat === null) return;
          if (stage.hover !== seat) patchStage({ hover: seat });
          if (!stage.pick || seat === stage.me) return;
          // up and walking, you accuse someone by walking up to them
          const me = stage.me;
          if (stage.standing && me !== null && Math.hypot((bodies[me] as Walker).x - (bodies[seat] as Walker).x, (bodies[me] as Walker).z - (bodies[seat] as Walker).z) > PICK_R) {
            nightNote(`Walk up to ${String(seat + 1).padStart(2, "0")} to accuse them.`);
            return;
          }
          stage.pick(seat);
        }}
      />
    </>
  );
}

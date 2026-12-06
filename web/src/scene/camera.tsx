// Where you watch from.
//
// The tables: a slow orbit over the square. A table filling: lower, closer, still turning. The Night,
// at your own seat: over your shoulder, looking across the fire at everyone you have to read. The
// Night as a spectator: a slow drift above the ring. When a Moon rises the camera lifts to it for a
// breath. The reveal: in front of each wolf as the mask falls, then back to see the whole square.
//
// With reduced motion every move is a cut and nothing drifts.
import { useFrame, useThree } from "@react-three/fiber";
import { useMemo, useRef } from "react";
import * as THREE from "three";
import { headWorld, REVEAL_DONE, revealTime, WOLF_GAP } from "./figures.tsx";
import { around, seatAngle } from "./layout.ts";
import { clock, cue, LOW, REDUCED, stage } from "./stage.ts";
import { now } from "./world.tsx";

const clamp01 = (x: number): number => (x < 0 ? 0 : x > 1 ? 1 : x);
const ramp = (x: number, a: number, b: number): number => {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};
const DEG = Math.PI / 180;

/** Development only: a fixed view the performance probe can set, `window.__cam = { pos, at }`. */
const DEV = import.meta.env.MODE === "development";
type DevCam = { pos: [number, number, number]; at: [number, number, number] } | undefined;

/** A vertical field of view that keeps the ring in frame in a wide band or a tall phone. */
export function fovFor(aspect: number): number {
  const base = 45 * DEG;
  const h = 2 * Math.atan(Math.tan(base / 2) * aspect);
  const hMin = 64 * DEG;
  const hMax = 86 * DEG;
  if (h < hMin) return (2 * Math.atan(Math.tan(hMin / 2) / aspect)) / DEG;
  if (h > hMax) return (2 * Math.atan(Math.tan(hMax / 2) / aspect)) / DEG;
  return 45;
}

/** The next time the square's rig takes over, it eases from where the camera is instead of cutting:
 *  you sat back down on your log after walking the square. */
let eased = false;
export function easeBack(): void {
  eased = true;
}

/** `on` is false while you walk the Hollow, which has its own rig: coming back settles straight
 *  onto the square's view. It stands aside too while you're up and walking the square at Night. */
export function CameraRig({ on }: { on: boolean }) {
  const camera = useThree((s) => s.camera) as THREE.PerspectiveCamera;
  const want = useMemo(() => ({ pos: new THREE.Vector3(0, 12, 30), at: new THREE.Vector3(0, 2, 0) }), []);
  const cur = useMemo(() => ({ pos: new THREE.Vector3(0, 12, 30), at: new THREE.Vector3(0, 2, 0) }), []);
  const head = useMemo(() => new THREE.Vector3(), []);
  const moonAt = useMemo(() => new THREE.Vector3(), []);
  const par = useMemo(() => new THREE.Vector2(), []);
  const right = useMemo(() => new THREE.Vector3(), []);
  const ahead = useMemo(() => new THREE.Vector3(), []);
  const seen = useRef({ table: Number.NaN, mode: "", first: true });

  useFrame((state, dtRaw) => {
    if (!on || stage.standing) {
      seen.current.first = true;
      return;
    }
    const dt = Math.min(dtRaw, 0.1);
    const t = clock();
    const drift = REDUCED ? 0 : t;
    let rate = 1.6;

    // The field of view follows the hole's shape.
    const fov = fovFor(state.size.width / Math.max(1, state.size.height));
    if (Math.abs(camera.fov - fov) > 0.01) {
      camera.fov = fov;
      camera.updateProjectionMatrix();
    }

    const mode = stage.mode;
    const me = stage.me;
    if (mode === "lobby") {
      const a = 0.6 + drift * 0.018;
      want.pos.set(Math.sin(a) * 30, 11.5, Math.cos(a) * 30);
      want.at.set(0, 2.2, 0);
    } else if (mode === "filling") {
      const a = 0.2 + drift * 0.03;
      want.pos.set(Math.sin(a) * 22, 8.5, Math.cos(a) * 22);
      want.at.set(0, 1.2, 0);
    } else if (mode === "night") {
      if (me !== null) {
        // over your shoulder, a touch to the right, across the fire
        const a = seatAngle(me) + 0.075;
        want.pos.set(Math.sin(a) * 13.6, 3.25, Math.cos(a) * 13.6);
        const [ox, oz] = around(me, -4.5);
        want.at.set(ox, 1.35, oz);
      } else {
        const a = 0.35 + drift * 0.015;
        want.pos.set(Math.sin(a) * 17, 6.5, Math.cos(a) * 17);
        want.at.set(0, 1.0, 0);
      }
      // A Moon rising: look up to it for a breath, then back to the fire.
      const tm = t - cue.moon;
      if (!REDUCED && tm >= 0 && tm < 4) {
        const w = ramp(tm, 0, 0.9) * (1 - ramp(tm, 2.6, 4));
        moonAt.copy(want.pos).addScaledVector(now.dir, 40);
        want.at.lerp(moonAt, w * 0.8);
        rate = 1.1;
      }
    } else {
      // the reveal
      const rt = revealTime();
      const wolves = stage.reveal?.wolves;
      if (rt !== null && wolves && rt >= 0 && rt < REVEAL_DONE) {
        const k = rt < WOLF_GAP ? 0 : 1;
        const w = wolves[k] as number;
        headWorld(w, head);
        // in front of the wolf, a little low, the fire at our back
        const a = seatAngle(w);
        const inX = -Math.sin(a);
        const inZ = -Math.cos(a);
        const sideX = Math.cos(a);
        const sideZ = -Math.sin(a);
        want.pos.set(head.x + inX * 3.6 + sideX * 0.9, head.y + 0.15, head.z + inZ * 3.6 + sideZ * 0.9);
        want.at.copy(head);
        rate = rt - k * WOLF_GAP < 0.5 ? 2.6 : 2.2;
      } else {
        const a = 0.9 + drift * 0.02;
        want.pos.set(Math.sin(a) * 20, 10, Math.cos(a) * 20);
        want.at.set(0, 1.1, 0);
        rate = 1.2;
      }
    }

    // A new table or a new screen settles straight onto its view: nothing replays a flight.
    const s = seen.current;
    if (s.first && eased && !REDUCED && s.table === stage.table) {
      // from where the walk left the camera
      cur.pos.copy(camera.position);
      camera.getWorldDirection(ahead);
      cur.at.copy(camera.position).addScaledVector(ahead, 10);
      s.first = false;
    }
    eased = false;
    const snap = REDUCED || s.first || s.table !== stage.table || (s.mode !== mode && (s.mode === "lobby" || mode === "lobby"));
    s.table = stage.table;
    s.mode = mode;
    s.first = false;
    if (snap) {
      cur.pos.copy(want.pos);
      cur.at.copy(want.at);
    } else {
      const k = 1 - Math.exp(-rate * dt);
      cur.pos.lerp(want.pos, k);
      cur.at.lerp(want.at, k);
    }

    if (DEV) {
      const d = (window as unknown as { __cam?: DevCam }).__cam;
      if (d) {
        cur.pos.set(...d.pos);
        cur.at.set(...d.at);
      }
    }

    // A little parallax from the pointer, so the square feels like a place and not a picture.
    if (!LOW && !REDUCED) par.lerp(state.pointer, 1 - Math.exp(-3 * dt));
    camera.position.copy(cur.pos);
    right.set(cur.at.z - cur.pos.z, 0, cur.pos.x - cur.at.x).normalize();
    camera.position.addScaledVector(right, -par.x * 0.45);
    camera.position.y += par.y * 0.25;
    camera.lookAt(cur.at);
  });
  return null;
}

/** Seconds since this Moon rose on this screen, for the title card. Null when it didn't rise here. */
export function moonriseAge(): number | null {
  if (stage.mode !== "night") return null;
  const tm = clock() - cue.moon;
  return tm >= 0 && tm < 4.2 ? tm : null;
}

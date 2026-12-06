// The Night's map, in the corner: the square from above, turned so that up is the way the camera
// looks, with you in the middle and everyone else where they stand.
//
// Drawn from the same layout the square is built from (layout.ts), so a cottage on the map is the
// cottage you'd bump into. What's off the edge and worth finding is pinned to the rim: the fire,
// your door while your card waits there, and the seat you've picked. A spectator, with no seat to
// stand at, gets the whole square with the fire in the middle.
//
// The frame loop draws it (NightRig calls drawMap), a few times a second less often than the scene,
// into a 2D canvas: nothing here touches the 3D scene, and it costs nothing when it isn't shown.
import { MOONS, SEATS } from "@howl/shared/rules.ts";
import { useEffect, useRef } from "react";
import * as THREE from "three";
import { around, BOARD, COTTAGE, COTTAGE_AT, doorstep, facingIn, OWL_TREE, RING, SQUARE_BOUND, WELL } from "../layout.ts";
import { clock, stage } from "../stage.ts";
import { bodies } from "./bodies.ts";
import { you } from "./walk.ts";

/** Metres from your feet to the map's rim. */
const VIEW = 24;
/** Seconds between redraws. */
const EVERY = 1 / 20;

type Pt = [number, number];

/** A rectangle w by d, turned ry, as its four corners in the world. */
function quad(x: number, z: number, w: number, d: number, ry: number): Pt[] {
  const c = Math.cos(ry);
  const s = Math.sin(ry);
  return [
    [-1, -1],
    [1, -1],
    [1, 1],
    [-1, 1],
  ].map(([a, b]) => {
    const lx = ((a as number) * w) / 2;
    const lz = ((b as number) * d) / 2;
    return [x + lx * c + lz * s, z - lx * s + lz * c] as Pt;
  });
}

const COTTAGES = COTTAGE_AT.map((c) => quad(c.x, c.z, COTTAGE.w * c.s, COTTAGE.d * c.s, c.ry));
/** Each cottage's window, where its seal shows. */
const WINDOWS = COTTAGE_AT.map((c): Pt => {
  const lx = COTTAGE.window.x * c.s;
  const lz = COTTAGE.window.z * c.s;
  return [c.x + lx * Math.cos(c.ry) + lz * Math.sin(c.ry), c.z - lx * Math.sin(c.ry) + lz * Math.cos(c.ry)];
});
const LOGS = Array.from({ length: SEATS }, (_, i) => {
  const [x, z] = around(i, RING);
  return quad(x, z, 1.6, 0.56, facingIn(i));
});
const NOTICE = quad(BOARD.x, BOARD.z, 2.4, 0.36, BOARD.ry);

/* --- the canvas the overlay mounts ---------------------------------------------------------------- */

let ctx: CanvasRenderingContext2D | null = null;
let px = 0;
let dpr = 1;
let last = -1e9;
const ink = { amber: "#f2b443", cream: "#efe8d8", dim: "#9a948a", wolf: "#ff7a5c", moon: "#9fb4e0" };

export function NightMap() {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const css = getComputedStyle(el);
    for (const k of Object.keys(ink) as (keyof typeof ink)[]) {
      const v = css.getPropertyValue(`--${k === "dim" ? "cream-dim" : k}`).trim();
      if (v) ink[k] = v;
    }
    const fit = () => {
      dpr = Math.min(2, window.devicePixelRatio || 1);
      px = el.clientWidth;
      el.width = Math.round(px * dpr);
      el.height = Math.round(px * dpr);
      last = -1e9;
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    ctx = el.getContext("2d");
    return () => {
      ro.disconnect();
      ctx = null;
    };
  }, []);
  return <canvas ref={ref} className="nt-map" aria-hidden="true" />;
}

/* --- the drawing ---------------------------------------------------------------------------------- */

const look = new THREE.Vector3();

export function drawMap(camera: THREE.Camera): void {
  const g = ctx;
  if (!g || px < 8) return;
  const t = clock();
  if (t - last < EVERY) return;
  last = t;

  // up on the map is the way the camera looks; right is the camera's right
  camera.getWorldDirection(look);
  const fl = Math.hypot(look.x, look.z) || 1;
  const fx = look.x / fl;
  const fz = look.z / fl;
  const mine = stage.me !== null && you.seat === stage.me;
  const cx = mine ? you.x : 0;
  const cz = mine ? you.z : 0;
  const R = px / 2;
  const k = (R - 3) / (mine ? VIEW : SQUARE_BOUND + 2);
  const at = (x: number, z: number): Pt => {
    const dx = x - cx;
    const dz = z - cz;
    return [R + (dz * fx - dx * fz) * k, R - (dx * fx + dz * fz) * k];
  };
  const poly = (pts: Pt[]) => {
    g.beginPath();
    pts.forEach(([x, z], n) => {
      const [u, v] = at(x, z);
      if (n) g.lineTo(u, v);
      else g.moveTo(u, v);
    });
    g.closePath();
  };
  /** Kept inside the rim, for something worth finding that's off the map. */
  const pinned = (x: number, z: number, inset: number): Pt => {
    const [u, v] = at(x, z);
    const d = Math.hypot(u - R, v - R);
    const max = R - inset;
    return d <= max ? [u, v] : [R + ((u - R) / d) * max, R + ((v - R) / d) * max];
  };

  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, px, px);
  g.save();
  g.beginPath();
  g.arc(R, R, R - 1, 0, Math.PI * 2);
  g.clip();

  // the pines, then the square's level ground
  g.fillStyle = "rgba(6, 9, 14, 0.86)";
  g.fillRect(0, 0, px, px);
  const [ox, oz] = at(0, 0);
  g.fillStyle = "rgba(38, 30, 22, 0.78)";
  g.beginPath();
  g.arc(ox, oz, SQUARE_BOUND * k, 0, Math.PI * 2);
  g.fill();

  // the fire's light, then everything that stands in the square
  const glow = g.createRadialGradient(ox, oz, 0, ox, oz, 10 * k);
  glow.addColorStop(0, "rgba(242, 180, 67, 0.42)");
  glow.addColorStop(1, "rgba(242, 180, 67, 0)");
  g.fillStyle = glow;
  g.beginPath();
  g.arc(ox, oz, 10 * k, 0, Math.PI * 2);
  g.fill();

  g.fillStyle = "rgba(239, 232, 216, 0.26)";
  for (const l of LOGS) {
    poly(l);
    g.fill();
  }
  g.globalAlpha = 0.5;
  g.fillStyle = ink.dim;
  poly(NOTICE);
  g.fill();
  const well = at(WELL.x, WELL.z);
  g.beginPath();
  g.arc(well[0], well[1], 1.32 * k, 0, Math.PI * 2);
  g.fill();
  const tree = at(OWL_TREE.x, OWL_TREE.z);
  g.beginPath();
  g.arc(tree[0], tree[1], Math.max(1.5, 0.8 * k), 0, Math.PI * 2);
  g.fill();
  g.globalAlpha = 1;

  const moonBit = stage.moon >= 1 && stage.moon <= MOONS ? 1 << (stage.moon - 1) : 0;
  for (let i = 0; i < SEATS; i++) {
    poly(COTTAGES[i] as Pt[]);
    g.fillStyle = "rgba(239, 232, 216, 0.14)";
    g.fill();
    g.lineWidth = i === stage.me ? 1.5 : 1;
    g.strokeStyle = i === stage.me ? ink.amber : "rgba(239, 232, 216, 0.3)";
    g.stroke();
    // a lit window is that seat's seal for the Moon that's up
    if (moonBit && (stage.seats[i]?.sealed ?? 0) & moonBit) {
      const [u, v] = at(...(WINDOWS[i] as Pt));
      g.fillStyle = ink.amber;
      g.fillRect(u - 1.5, v - 1.5, 3, 3);
    }
  }
  g.beginPath();
  g.arc(ox, oz, Math.max(2.5, 1.2 * k), 0, Math.PI * 2);
  g.fillStyle = ink.amber;
  g.fill();

  // everyone else, where they stand
  for (let i = 0; i < SEATS; i++) {
    if (i === stage.me || !stage.seats[i]?.taken) continue;
    const b = bodies[i];
    if (!b || b.vis < 0.3) continue;
    const [u, v] = at(b.x, b.z);
    g.globalAlpha = b.vis;
    g.beginPath();
    g.arc(u, v, 2.6, 0, Math.PI * 2);
    g.fillStyle = i === stage.partner ? ink.wolf : ink.cream;
    g.fill();
    g.globalAlpha = 1;
  }

  g.restore();

  // what's worth finding, kept on the map even when it's off the edge
  if (Math.hypot(ox - R, oz - R) > R - 6) {
    const [u, v] = pinned(0, 0, 6);
    g.beginPath();
    g.arc(u, v, 3, 0, Math.PI * 2);
    g.fillStyle = ink.amber;
    g.fill();
  }
  if (mine && stage.card === "sealed" && stage.me !== null) {
    // your card, waiting at your door: a diamond
    const d = doorstep(stage.me);
    const [u, v] = pinned(d.x, d.z, 7);
    g.save();
    g.translate(u, v);
    g.rotate(Math.PI / 4);
    g.fillStyle = ink.amber;
    g.fillRect(-3.2, -3.2, 6.4, 6.4);
    g.strokeStyle = "rgba(6, 9, 14, 0.9)";
    g.lineWidth = 1;
    g.strokeRect(-3.2, -3.2, 6.4, 6.4);
    g.restore();
  }
  if (stage.target !== null) {
    const b = bodies[stage.target];
    if (b) {
      const [u, v] = pinned(b.x, b.z, 7);
      g.beginPath();
      g.arc(u, v, 5, 0, Math.PI * 2);
      g.strokeStyle = ink.amber;
      g.lineWidth = 1.5;
      g.stroke();
    }
  }

  // you: an arrow the way you face
  if (mine) {
    const sx = Math.cos(you.yaw) * fx - Math.sin(you.yaw) * fz;
    const sy = -(Math.sin(you.yaw) * fx + Math.cos(you.yaw) * fz);
    const a = Math.atan2(sy, sx);
    g.save();
    g.translate(R, R);
    g.rotate(a);
    g.beginPath();
    g.moveTo(7, 0);
    g.lineTo(-4.5, 4.5);
    g.lineTo(-2, 0);
    g.lineTo(-4.5, -4.5);
    g.closePath();
    g.fillStyle = ink.amber;
    g.fill();
    g.strokeStyle = "rgba(6, 9, 14, 0.9)";
    g.lineWidth = 1;
    g.stroke();
    g.restore();
  }

  // the rim
  g.beginPath();
  g.arc(R, R, R - 0.5, 0, Math.PI * 2);
  g.strokeStyle = "rgba(239, 232, 216, 0.22)";
  g.lineWidth = 1;
  g.stroke();
}

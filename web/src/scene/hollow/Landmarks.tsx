// The Hollow's fixed places: the trodden paths, the mask stall, the Hall of Records, and the square's
// well, notice board and dead tree standing where the Hollow wants them.
//
// The stall and the hall are one mesh in the same material as the square's props, so they cost one
// draw and no new shader. The hall is the elder's hut: its door stands open on a lamp-lit room, and
// its doorway and two windows glow, one more draw in a plain unlit material.
import { useMemo } from "react";
import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { albedo, tinted, type Textures } from "../mats.ts";
import { Board, Owl, Props } from "../square.tsx";
import { HOLLOW_PROPS, MARKS, PATHS } from "./layout.ts";

const flat = (g: THREE.BufferGeometry): THREE.BufferGeometry => (g.index ? g.toNonIndexed() : g);

/* --- the paths ------------------------------------------------------------------------------------ */

/** Each path a ribbon five vertices wide: bare at its edges, trodden in the middle, fading at the
 *  ends, wandering a little from the straight. Alpha rides in the colour, so three blends it. */
function pathGeometry(): THREE.BufferGeometry {
  const pos: number[] = [];
  const col: number[] = [];
  const uv: number[] = [];
  const nor: number[] = [];
  const idx: number[] = [];
  const earth = new THREE.Color(0x7c6852);
  const ACROSS = [-1, -0.45, 0, 0.45, 1] as const;
  const ALPHA = [0, 0.7, 0.85, 0.7, 0] as const;
  for (const [x1, z1, x2, z2] of PATHS) {
    const len = Math.hypot(x2 - x1, z2 - z1);
    const dx = (x2 - x1) / len;
    const dz = (z2 - z1) / len;
    const n = Math.max(2, Math.ceil(len / 0.8));
    const base = pos.length / 3;
    for (let i = 0; i <= n; i++) {
      const f = i / n;
      const along = f * len;
      const end = Math.min(1, along / 1.4, (len - along) / 1.4);
      const cx = x1 + dx * along;
      const cz = z1 + dz * along;
      const wander = Math.sin(cx * 0.9 + cz * 0.6) * 0.18;
      const half = 0.78 * (1 + Math.sin(cx * 1.7 - cz * 1.1) * 0.14);
      for (let j = 0; j < ACROSS.length; j++) {
        const s = (ACROSS[j] as number) * half + wander;
        const x = cx + dz * s;
        const z = cz - dx * s;
        pos.push(x, 0, z);
        nor.push(0, 1, 0);
        uv.push(x / 6.5, z / 6.5);
        const shade = 0.9 + Math.sin(x * 2.3 + z * 1.9) * 0.08;
        col.push(earth.r * shade, earth.g * shade, earth.b * shade, (ALPHA[j] as number) * end);
      }
    }
    // (a, c, b) and (b, c, d) face up: across is +x-ish of the forward direction
    for (let i = 0; i < n; i++)
      for (let j = 0; j < ACROSS.length - 1; j++) {
        const a = base + i * ACROSS.length + j;
        const b = a + 1;
        const c = a + ACROSS.length;
        const d = c + 1;
        idx.push(a, c, b, b, c, d);
      }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  g.setAttribute("color", new THREE.Float32BufferAttribute(col, 4));
  g.setIndex(idx);
  return g;
}

/* --- the stall and the hall ----------------------------------------------------------------------- */

type At = { x: number; z: number; ry: number };

function buildingsGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const put = (g: THREE.BufferGeometry, hex: number, shade: number, at: At) => {
    tinted(g, hex, shade);
    g.rotateY(at.ry);
    g.translate(at.x, 0, at.z);
    parts.push(flat(g));
  };
  const box = (w: number, h: number, d: number) => new THREE.BoxGeometry(w, h, d);

  // the mask stall: a back board the masks hang on, a counter, four posts, a sloping roof
  const S = MARKS.stall;
  put(box(3.0, 1.6, 0.1).translate(0, 1.7, -0.6), 0x5a4634, 0.15, S);
  for (const x of [-1.55, 1.55]) {
    put(box(0.14, 3.1, 0.14).translate(x, 1.55, -0.6), 0x4e3d2e, 0.4, S);
    put(box(0.14, 2.8, 0.14).translate(x, 1.4, 0.55), 0x4e3d2e, 0.4, S);
  }
  put(box(3.1, 0.9, 0.5).translate(0, 0.45, 0.35), 0x6a5038, 0.35, S);
  put(box(3.3, 0.06, 0.62).translate(0, 0.93, 0.35), 0x7a6448, 0.1, S);
  put(box(3.6, 0.07, 1.8).rotateX(0.22).translate(0, 2.95, 0), 0x6b5a3a, 0.15, S);

  // the Hall of Records: walls, a gable, a pitched roof, an open door, a lean-to porch
  const H = MARKS.hall;
  put(box(8, 2.8, 4.2).translate(0, 1.4, -1.2), 0x5c4a38, 0.35, H);
  // a three-sided cylinder on its side is the gable's triangle, run the hall's length
  const gable = new THREE.CylinderGeometry(1, 1, 8, 3, 1);
  gable.rotateZ(Math.PI / 2).rotateX(-Math.PI / 2).scale(1, 0.933, 2.425).translate(0, 3.267, -1.2);
  put(gable, 0x5c4a38, 0.1, H);
  for (const side of [1, -1]) put(box(8.6, 0.14, 2.85).rotateX(side * 0.528).translate(0, 3.57, -1.2 + side * 1.2), 0x4a3f33, 0.2, H);
  // the door frame, and the door swung back flat against the wall
  for (const x of [-0.8, 0.8]) put(box(0.12, 2.3, 0.12).translate(x, 1.15, 0.93), 0x4e3d2e, 0.4, H);
  put(box(1.72, 0.14, 0.12).translate(0, 2.3, 0.93), 0x4e3d2e, 0.4, H);
  put(box(1.42, 2.1, 0.06).translate(-1.6, 1.05, 1.0), 0x3a2c20, 0.3, H);
  // the windows' frames: a sill and a cross over each glowing pane
  for (const x of [-2.7, 2.7]) {
    put(box(0.98, 0.08, 0.14).translate(x, 1.12, 0.95), 0x4e3d2e, 0.4, H);
    put(box(0.06, 0.72, 0.06).translate(x, 1.52, 0.96), 0x2e2218, 0.2, H);
    put(box(0.86, 0.06, 0.06).translate(x, 1.52, 0.96), 0x2e2218, 0.2, H);
  }
  for (const x of [-3.4, -1.3, 1.3, 3.4]) put(new THREE.CylinderGeometry(0.12, 0.15, 2.65, 6).translate(x, 1.325, 2.05), 0x4e3d2e, 0.4, H);
  put(box(8.4, 0.1, 1.25).rotateX(0.25).translate(0, 2.7, 1.85), 0x4a3f33, 0.2, H);

  return mergeGeometries(parts);
}

/** The hall's lit doorway and windows: the lamp inside, seen from the clearing. */
function glowGeometry(): THREE.BufferGeometry {
  const H = MARKS.hall;
  const panes = [
    new THREE.PlaneGeometry(1.48, 2.24).translate(0, 1.12, 0.92),
    ...[-2.7, 2.7].map((x) => new THREE.PlaneGeometry(0.84, 0.7).translate(x, 1.52, 0.925)),
  ];
  const g = mergeGeometries(panes);
  g.rotateY(H.ry);
  g.translate(H.x, 0, H.z);
  return g;
}

export function Landmarks({ tex }: { tex: Textures }) {
  const paths = useMemo(pathGeometry, []);
  const pathM = useMemo(
    () =>
      new THREE.MeshStandardMaterial({
        map: tex.ground,
        color: albedo("ground"),
        vertexColors: true,
        transparent: true,
        depthWrite: false,
        roughness: 1,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
      }),
    [tex],
  );
  const geo = useMemo(buildingsGeometry, []);
  const glow = useMemo(glowGeometry, []);
  const glowM = useMemo(() => new THREE.MeshBasicMaterial({ color: new THREE.Color(1, 0.6, 0.24) }), []);
  // the square's props material, so the program is the one already compiled
  const mat = useMemo(
    () => new THREE.MeshStandardMaterial({ map: tex.bark, color: albedo("bark"), vertexColors: true, roughness: 1, side: THREE.DoubleSide }),
    [tex],
  );
  return (
    <>
      <mesh geometry={paths} material={pathM} position-y={0.02} renderOrder={-2} />
      <mesh geometry={geo} material={mat} />
      <mesh geometry={glow} material={glowM} />
      <Props tex={tex} at={HOLLOW_PROPS} />
      <Board at={MARKS.board} inHollow />
      <Owl tex={tex} perch={HOLLOW_PROPS.perch} />
    </>
  );
}

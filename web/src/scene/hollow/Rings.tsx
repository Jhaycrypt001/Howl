// The fire rings: one per open table, at most six, each a camp fire with fifteen stumps round it,
// a lantern behind every stump that's taken, and a signpost by the way in with the table's name and
// how full it is. The landmarks' signposts are drawn here too, from the same atlas.
//
// Every piece is one instanced mesh across all six places: a place with no table puts its
// instances at scale zero, so a fire coming or going changes numbers, never the draw calls.
//
// Exactly one point light burns in the Hollow, at the fire nearest you. Lights are part of every lit
// shader's key: a second one would recompile the scene, and six would cost every frame.
import { useFrame } from "@react-three/fiber";
import { useLayoutEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { SEATS } from "@howl/shared/rules.ts";
import { FLAME_F, FLAME_V, flicker, GLOW_F, hearthGeometry, hearthMaterial } from "../fire.tsx";
import { rng } from "../layout.ts";
import { albedo, tinted, wind, type Textures } from "../mats.ts";
import { stage, useStage, type RingLook } from "../stage.ts";
import { HEARTH, inRing, LANTERN_R, ringSeat, ringYaw, SEAT_R, SIGN_AT, SIGNS, SLOTS, slotCentre, STUMP_TOP } from "./layout.ts";
import { me } from "./walk.ts";

/** Is seat i of this ring taken? The table you're looking at knows exactly which seats; any other
 *  ring knows only how many, and shows them from the first seat round. */
export function seatHeld(r: RingLook, i: number): boolean {
  if (r.id === stage.table && stage.mode === "filling") return !!stage.seats[i]?.taken;
  return i < r.taken;
}

const ZERO = new THREE.Matrix4().makeScale(0, 0, 0);
const liveKey = (rings: readonly RingLook[]): number => rings.reduce((m, r) => m | (1 << r.slot), 0);

/* --- hearths, stumps, stakes ------------------------------------------------------------------- */

function stumpGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const add = (g: THREE.BufferGeometry, hex: number, shade: number) => parts.push(tinted(g.index ? g.toNonIndexed() : g, hex, shade));
  // a sawn stump to sit on, facing the fire along +z
  const s = new THREE.CylinderGeometry(0.29, 0.34, STUMP_TOP, 9, 1);
  s.translate(0, STUMP_TOP / 2, 0);
  add(s, 0x6a5440, 0.45);
  // the lantern's stake behind it
  const back = -(LANTERN_R - SEAT_R);
  const stake = new THREE.BoxGeometry(0.06, 1.12, 0.06);
  stake.translate(0, 0.56, back);
  add(stake, 0x4a3a2c, 0.3);
  const tray = new THREE.BoxGeometry(0.15, 0.02, 0.15);
  tray.translate(0, 1.115, back);
  add(tray, 0x2c241e, 0);
  const cap = new THREE.ConeGeometry(0.11, 0.1, 4, 1);
  cap.rotateY(Math.PI / 4);
  cap.translate(0, 1.33, back);
  add(cap, 0x2c241e, 0);
  const g = mergeGeometries(parts);
  g.computeVertexNormals();
  return g;
}

function Hearths({ tex, live }: { tex: Textures; live: number }) {
  const geo = useMemo(hearthGeometry, []);
  const mat = useMemo(() => hearthMaterial(tex), [tex]);
  const mesh = useRef<THREE.InstancedMesh>(null);
  useLayoutEffect(() => {
    const m = mesh.current;
    if (!m) return;
    const o = new THREE.Object3D();
    for (let k = 0; k < SLOTS; k++) {
      if (!((live >> k) & 1)) {
        m.setMatrixAt(k, ZERO);
        continue;
      }
      const [x, z] = slotCentre(k);
      o.position.set(x, 0, z);
      o.rotation.set(0, ringYaw(k) + k, 0);
      o.scale.setScalar(HEARTH);
      o.updateMatrix();
      m.setMatrixAt(k, o.matrix);
    }
    m.instanceMatrix.needsUpdate = true;
    m.computeBoundingSphere();
  }, [geo, mat, live]);
  return <instancedMesh ref={mesh} args={[geo, mat, SLOTS]} frustumCulled={false} />;
}

function Stumps({ tex, live }: { tex: Textures; live: number }) {
  const geo = useMemo(stumpGeometry, []);
  // the square's logs' material, so the two share one program
  const mat = useMemo(() => {
    const t = tex.bark.clone();
    t.repeat.set(1, 0.6);
    t.needsUpdate = true;
    return new THREE.MeshStandardMaterial({ map: t, color: albedo("bark"), vertexColors: true, roughness: 1 });
  }, [tex]);
  const mesh = useRef<THREE.InstancedMesh>(null);
  useLayoutEffect(() => {
    const m = mesh.current;
    if (!m) return;
    const o = new THREE.Object3D();
    for (let k = 0; k < SLOTS; k++) {
      for (let i = 0; i < SEATS; i++) {
        const j = k * SEATS + i;
        if (!((live >> k) & 1)) {
          m.setMatrixAt(j, ZERO);
          continue;
        }
        const p = ringSeat(k, i, SEAT_R);
        o.position.set(p.x, 0, p.z);
        o.rotation.set(0, p.ry, 0);
        o.scale.set(1, 1, 1);
        o.updateMatrix();
        m.setMatrixAt(j, o.matrix);
      }
    }
    m.instanceMatrix.needsUpdate = true;
    m.computeBoundingSphere();
  }, [geo, mat, live]);
  return <instancedMesh ref={mesh} args={[geo, mat, SLOTS * SEATS]} frustumCulled={false} />;
}

/* --- the lanterns: lit for a taken seat --------------------------------------------------------- */

const LIT = new THREE.Color(2.4, 1.5, 0.6);
const DARK = new THREE.Color(0.06, 0.05, 0.04);

function Lanterns({ live }: { live: number }) {
  const geo = useMemo(() => new THREE.CylinderGeometry(0.075, 0.075, 0.15, 8), []);
  const mat = useMemo(() => new THREE.MeshBasicMaterial(), []);
  const mesh = useRef<THREE.InstancedMesh>(null);
  // which are lit can change any second (someone sits at the table you're looking at)
  const lit = useRef(new Uint8Array(SLOTS * SEATS));
  useLayoutEffect(() => {
    const m = mesh.current;
    if (!m) return;
    lit.current.fill(0);
    const v = new THREE.Vector3();
    const q = new THREE.Quaternion();
    const s = new THREE.Vector3(1, 1, 1);
    const mm = new THREE.Matrix4();
    for (let k = 0; k < SLOTS; k++) {
      for (let i = 0; i < SEATS; i++) {
        const j = k * SEATS + i;
        if (!((live >> k) & 1)) {
          m.setMatrixAt(j, ZERO);
          m.setColorAt(j, DARK);
          continue;
        }
        const p = ringSeat(k, i, LANTERN_R);
        m.setMatrixAt(j, mm.compose(v.set(p.x, 1.2, p.z), q, s));
        m.setColorAt(j, DARK);
      }
    }
    m.instanceMatrix.needsUpdate = true;
    if (m.instanceColor) m.instanceColor.needsUpdate = true;
    m.computeBoundingSphere();
  }, [geo, mat, live]);
  useFrame(() => {
    const m = mesh.current;
    if (!m) return;
    let dirty = false;
    const on = lit.current;
    let seen = 0;
    for (const r of stage.rings) {
      seen |= 1 << r.slot;
      for (let i = 0; i < SEATS; i++) {
        const j = r.slot * SEATS + i;
        const want = seatHeld(r, i) ? 1 : 0;
        if (on[j] === want) continue;
        on[j] = want;
        m.setColorAt(j, want ? LIT : DARK);
        dirty = true;
      }
    }
    for (let k = 0; k < SLOTS; k++) {
      if ((seen >> k) & 1) continue;
      for (let i = 0; i < SEATS; i++) {
        const j = k * SEATS + i;
        if (on[j] === 0) continue;
        on[j] = 0;
        m.setColorAt(j, DARK);
        dirty = true;
      }
    }
    if (dirty && m.instanceColor) m.instanceColor.needsUpdate = true;
  });
  return <instancedMesh ref={mesh} args={[geo, mat, SLOTS * SEATS]} frustumCulled={false} />;
}

/* --- flames and the glow under them ------------------------------------------------------------- */

const PER = 8;

function Flames({ live }: { live: number }) {
  const base = useMemo(() => {
    const r = rng(41);
    const a = new Float32Array(SLOTS * PER * 2);
    for (let k = 0; k < SLOTS; k++)
      for (let i = 0; i < PER; i++) a.set([i < 3 ? (1.55 - i * 0.15) * 0.5 : (0.6 + r() * 0.7) * 0.45, r()], (k * PER + i) * 2);
    return a;
  }, []);
  const attr = useMemo(() => new THREE.InstancedBufferAttribute(new Float32Array(SLOTS * PER * 2), 2), []);
  const geo = useMemo(() => {
    const g = new THREE.PlaneGeometry(1, 1);
    g.setAttribute("aFlame", attr);
    return g;
  }, [attr]);
  const mat = useMemo(
    () =>
      new THREE.ShaderMaterial({
        vertexShader: FLAME_V,
        fragmentShader: FLAME_F,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        uniforms: { uTime: wind.time, uPower: { value: 1 }, uEmber: { value: 0 } },
      }),
    [],
  );
  const mesh = useRef<THREE.InstancedMesh>(null);
  useLayoutEffect(() => {
    const m = mesh.current;
    if (!m) return;
    const r = rng(43);
    const o = new THREE.Object3D();
    const arr = attr.array as Float32Array;
    for (let k = 0; k < SLOTS; k++) {
      const [cx, cz] = slotCentre(k);
      const on = (live >> k) & 1;
      for (let i = 0; i < PER; i++) {
        const j = k * PER + i;
        const a = r() * Math.PI * 2;
        const d = i < 3 ? r() * 0.14 : 0.14 + r() * 0.33;
        o.position.set(cx + Math.sin(a) * d, 0.14 + r() * 0.08, cz + Math.cos(a) * d);
        o.updateMatrix();
        m.setMatrixAt(j, o.matrix);
        arr[j * 2] = on ? (base[j * 2] as number) : 0;
        arr[j * 2 + 1] = base[j * 2 + 1] as number;
      }
    }
    attr.needsUpdate = true;
    m.instanceMatrix.needsUpdate = true;
  }, [geo, mat, live, attr, base]);
  return <instancedMesh ref={mesh} args={[geo, mat, SLOTS * PER]} frustumCulled={false} renderOrder={5} />;
}

const GLOW_IV = "varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0); }";

function Glows({ live }: { live: number }) {
  const geo = useMemo(() => {
    const g = new THREE.PlaneGeometry(1, 1);
    g.rotateX(-Math.PI / 2);
    return g;
  }, []);
  const mat = useMemo(
    () =>
      new THREE.ShaderMaterial({
        vertexShader: GLOW_IV,
        fragmentShader: GLOW_F,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        uniforms: { uPower: { value: 1 } },
      }),
    [],
  );
  const mesh = useRef<THREE.InstancedMesh>(null);
  useLayoutEffect(() => {
    const m = mesh.current;
    if (!m) return;
    const o = new THREE.Object3D();
    for (let k = 0; k < SLOTS; k++) {
      if (!((live >> k) & 1)) {
        m.setMatrixAt(k, ZERO);
        continue;
      }
      const [x, z] = slotCentre(k);
      o.position.set(x, 0.03, z);
      o.scale.set(9, 1, 9);
      o.updateMatrix();
      m.setMatrixAt(k, o.matrix);
    }
    m.instanceMatrix.needsUpdate = true;
  }, [geo, mat, live]);
  useFrame(() => {
    mat.uniforms.uPower!.value = flicker(wind.time.value);
  });
  return <instancedMesh ref={mesh} args={[geo, mat, SLOTS]} frustumCulled={false} renderOrder={2} />;
}

/** The one light: at the fire nearest you, fading out before it moves to another. */
function NearLight() {
  const light = useRef<THREE.PointLight>(null);
  const at = useRef({ slot: -1, fade: 0 });
  useFrame((_, dtRaw) => {
    const l = light.current;
    if (!l) return;
    const dt = Math.min(dtRaw, 0.1);
    let best = -1;
    let bd = Infinity;
    for (const r of stage.rings) {
      const [x, z] = slotCentre(r.slot);
      const d = Math.hypot(me.x - x, me.z - z);
      if (d < bd) {
        bd = d;
        best = r.slot;
      }
    }
    const a = at.current;
    if (best !== a.slot) {
      a.fade = Math.max(0, a.fade - dt * 3);
      if (a.fade === 0 || a.slot < 0) {
        a.slot = best;
        if (best >= 0) {
          const [x, z] = slotCentre(best);
          l.position.set(x, 1.2, z);
        }
      }
    } else if (best >= 0) a.fade = Math.min(1, a.fade + dt * 2);
    l.intensity = a.slot >= 0 ? 18 * flicker(wind.time.value) * a.fade : 0;
  });
  return <pointLight ref={light} color={0xff9448} intensity={0} decay={1.2} distance={0} position={[0, 1.2, 0]} />;
}

/* --- signposts -------------------------------------------------------------------------------- */

const COLS = 4;
const ROWS = 3;
const CW = 256;
const CH = 128;
/** Cells 0..5 are the six places' signs, then the well, the stall, the hall; 11 is plain wood. */
const CELL_WELL = 6;
const CELL_STALL = 7;
const CELL_HALL = 8;
const CELL_WOOD = 11;
const cellUv = (c: number): [number, number] => [(c % COLS) / COLS, (ROWS - 1 - Math.floor(c / COLS)) / ROWS];

function fitFont(g: CanvasRenderingContext2D, text: string, weight: number, px: number, family: string, max: number): void {
  let size = px;
  do {
    g.font = `${weight} ${size}px ${family}`;
    if (g.measureText(text).width <= max) return;
    size -= 2;
  } while (size > 12);
}

const OUTFIT = "\"Outfit Variable\", ui-sans-serif, system-ui, sans-serif";
const DMSANS = "\"DM Sans Variable\", ui-sans-serif, system-ui, sans-serif";

function drawCell(g: CanvasRenderingContext2D, c: number, lines: readonly [string, string?, string?]): void {
  const x0 = (c % COLS) * CW;
  const y0 = Math.floor(c / COLS) * CH;
  // a weathered plank
  g.fillStyle = "#3b2c20";
  g.fillRect(x0, y0, CW, CH);
  g.fillStyle = "rgba(255, 220, 170, 0.05)";
  for (let i = 0; i < 9; i++) g.fillRect(x0, y0 + 8 + i * 13 + ((i * 7) % 5), CW, 2);
  g.fillStyle = "rgba(0, 0, 0, 0.35)";
  g.fillRect(x0, y0, CW, 4);
  g.fillRect(x0, y0 + CH - 4, CW, 4);
  g.textAlign = "center";
  g.textBaseline = "middle";
  const [title, sub, fine] = lines;
  const cx = x0 + CW / 2;
  fitFont(g, title, 600, 30, OUTFIT, CW - 24);
  g.fillStyle = "#efe3c8";
  g.fillText(title, cx, y0 + (sub ? (fine ? 32 : 44) : 64));
  if (sub) {
    fitFont(g, sub, 600, 26, DMSANS, CW - 24);
    g.fillStyle = "#e0b872";
    g.fillText(sub, cx, y0 + (fine ? 68 : 84));
  }
  if (fine) {
    fitFont(g, fine, 400, 20, DMSANS, CW - 24);
    g.fillStyle = "#c9bca2";
    g.fillText(fine, cx, y0 + 100);
  }
}

function drawSigns(c: HTMLCanvasElement, rings: readonly RingLook[]): void {
  const g = c.getContext("2d");
  if (!g) return;
  for (let k = 0; k < SLOTS; k++) {
    const r = rings.find((x) => x.slot === k);
    if (!r) {
      drawCell(g, k, [""]);
      continue;
    }
    drawCell(g, k, [r.name || `Table #${r.id}`, `${r.taken} / ${SEATS}`, r.mine ? "Your table" : r.private ? "Private table" : `Table #${r.id}`]);
  }
  drawCell(g, CELL_WELL, ["THE WELL", "Test coins", "Mint and wrap"]);
  drawCell(g, CELL_STALL, ["MASK STALL", "Pick your face"]);
  drawCell(g, CELL_HALL, ["THE ELDER'S HUT", "Hall of Records", "Leaderboard · Proof"]);
  const x0 = (CELL_WOOD % COLS) * CW;
  const y0 = Math.floor(CELL_WOOD / COLS) * CH;
  g.fillStyle = "#6a5038";
  g.fillRect(x0, y0, CW, CH);
}

function signGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const add = (g: THREE.BufferGeometry, hex: number, shade: number, face: number) => {
    tinted(g, hex, shade);
    const n = (g.getAttribute("position") as THREE.BufferAttribute).count;
    g.setAttribute("aFace", new THREE.BufferAttribute(new Float32Array(n).fill(face), 1));
    parts.push(g);
  };
  for (const s of [-1, 1]) {
    const post = new THREE.BoxGeometry(0.09, 1.45, 0.09);
    post.translate(s * 0.48, 0.725, -0.03);
    add(post, 0x6a5440, 0.4, 0);
  }
  const board = new THREE.BoxGeometry(1.1, 0.58, 0.05);
  board.translate(0, 1.2, 0);
  add(board, 0x5a4634, 0.1, 0);
  const face = new THREE.PlaneGeometry(1.04, 0.52);
  face.translate(0, 1.2, 0.026);
  add(face, 0xffffff, 0, 1);
  return mergeGeometries(parts);
}

function Signs({ live }: { live: number }) {
  const s = useStage();
  const canvas = useMemo(() => {
    const c = document.createElement("canvas");
    c.width = CW * COLS;
    c.height = CH * ROWS;
    return c;
  }, []);
  const atlas = useMemo(() => {
    const t = new THREE.CanvasTexture(canvas);
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = 4;
    return t;
  }, [canvas]);
  const cells = useMemo(() => {
    const a = new Float32Array(9 * 2);
    for (let i = 0; i < 9; i++) a.set(cellUv(i), i * 2);
    return new THREE.InstancedBufferAttribute(a, 2);
  }, []);
  const geo = useMemo(() => {
    const g = signGeometry();
    g.setAttribute("aCell", cells);
    return g;
  }, [cells]);
  const mat = useMemo(() => {
    const m = new THREE.MeshStandardMaterial({
      map: atlas,
      vertexColors: true,
      roughness: 0.9,
      emissive: 0xffe0b0,
      emissiveMap: atlas,
      emissiveIntensity: 0.16,
    });
    const [wu, wv] = cellUv(CELL_WOOD);
    const remap = `mix(vec2(${(wu + 0.5 / COLS).toFixed(4)}, ${(wv + 0.5 / ROWS).toFixed(4)}), uv * vec2(${(1 / COLS).toFixed(4)}, ${(1 / ROWS).toFixed(4)}) + aCell, aFace)`;
    m.onBeforeCompile = (sh) => {
      sh.vertexShader = sh.vertexShader
        .replace("#include <common>", "#include <common>\nattribute vec2 aCell;\nattribute float aFace;")
        .replace(
          "#include <uv_vertex>",
          `#include <uv_vertex>\n#ifdef USE_MAP\nvMapUv = ${remap};\n#endif\n#ifdef USE_EMISSIVEMAP\nvEmissiveMapUv = ${remap};\n#endif`,
        );
    };
    m.customProgramCacheKey = () => "howl-sign";
    return m;
  }, [atlas]);
  useLayoutEffect(() => {
    drawSigns(canvas, s.rings);
    atlas.needsUpdate = true;
    let gone = false;
    void document.fonts?.ready.then(() => {
      if (gone) return;
      drawSigns(canvas, stage.rings);
      atlas.needsUpdate = true;
    });
    return () => {
      gone = true;
    };
  }, [canvas, atlas, s.rings]);
  const mesh = useRef<THREE.InstancedMesh>(null);
  useLayoutEffect(() => {
    const m = mesh.current;
    if (!m) return;
    const o = new THREE.Object3D();
    for (let k = 0; k < SLOTS; k++) {
      if (!((live >> k) & 1)) {
        m.setMatrixAt(k, ZERO);
        continue;
      }
      const [x, z] = inRing(k, SIGN_AT[0], SIGN_AT[1]);
      o.position.set(x, 0, z);
      o.rotation.set(0, ringYaw(k), 0);
      o.updateMatrix();
      m.setMatrixAt(k, o.matrix);
    }
    [SIGNS.well, SIGNS.stall, SIGNS.hall].forEach((p, j) => {
      o.position.set(p.x, 0, p.z);
      o.rotation.set(0, p.ry, 0);
      o.updateMatrix();
      m.setMatrixAt(SLOTS + j, o.matrix);
    });
    m.instanceMatrix.needsUpdate = true;
    m.computeBoundingSphere();
  }, [geo, mat, live]);
  return <instancedMesh ref={mesh} args={[geo, mat, 9]} frustumCulled={false} />;
}

/* --- all of it -------------------------------------------------------------------------------- */

export function Rings({ tex }: { tex: Textures }) {
  const s = useStage();
  const live = liveKey(s.rings);
  return (
    <>
      <Hearths tex={tex} live={live} />
      <Stumps tex={tex} live={live} />
      <Lanterns live={live} />
      <Flames live={live} />
      <Glows live={live} />
      <Signs live={live} />
      <NearLight />
    </>
  );
}

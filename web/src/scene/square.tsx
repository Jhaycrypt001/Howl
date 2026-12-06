// The square: fifteen cottages, fifteen log seats, the well, the notice board, and the Owl's tree.
//
// A cottage belongs to the seat in front of it. Its chimney smokes while the seat is taken, and its
// window is the seat's seal for the Moon that's up: dark until that seat seals, then lit. Who has
// sealed is public on chain, so the windows show nothing the village panel doesn't.
import { useFrame, useThree } from "@react-three/fiber";
import { useLayoutEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { MOONS, SEATS } from "@howl/shared/rules.ts";
import { around, BOARD, COTTAGE, COTTAGE_AT, facingIn, OWL_PERCH, OWL_TREE, RING, rng, WELL } from "./layout.ts";
import { albedo, tinted, wind, type Textures } from "./mats.ts";
import { clock, cue, stage, useStage } from "./stage.ts";

const sealedIn = (mask: number, moon: number): boolean => moon >= 1 && moon <= MOONS && ((mask >> (moon - 1)) & 1) === 1;
const flat = (g: THREE.BufferGeometry): THREE.BufferGeometry => (g.index ? g.toNonIndexed() : g);

/* --- cottages --------------------------------------------------------------------------------- */

function cottageGeometry(): THREE.BufferGeometry {
  const { w, h, d, ridge } = COTTAGE;
  const rise = ridge - h;
  const walls = new THREE.BoxGeometry(w, h, d);
  walls.translate(0, h / 2, 0);
  tinted(walls, 0x9a8a78, 0.3);

  const gable = new THREE.ExtrudeGeometry(
    new THREE.Shape([new THREE.Vector2(-d / 2, 0), new THREE.Vector2(d / 2, 0), new THREE.Vector2(0, rise)]),
    { depth: w, bevelEnabled: false },
  );
  gable.rotateY(-Math.PI / 2);
  gable.translate(w / 2, h, 0);
  tinted(gable, 0x8a7a68, 0.1);

  const door = new THREE.BoxGeometry(0.95, 1.85, 0.1);
  door.translate(0.75, 0.925, d / 2 + 0.03);
  tinted(door, 0x3a2a1e, 0.2);
  const sill = new THREE.BoxGeometry(1.0, 0.08, 0.16);
  sill.translate(COTTAGE.window.x, COTTAGE.window.y - 0.5, d / 2 + 0.06);
  tinted(sill, 0x4a3a2c, 0);

  const chimney = new THREE.BoxGeometry(0.62, 2.9, 0.62);
  chimney.translate(COTTAGE.chimney.x, COTTAGE.chimney.y - 1.45, COTTAGE.chimney.z);
  tinted(chimney, 0x6e6a64, 0.45);

  // the thatch: two slabs meeting at the ridge, overhanging the walls
  const over = 0.5;
  const run = d / 2 + over;
  const drop = (rise * over) / (d / 2);
  const len = Math.hypot(run, rise + drop);
  const tilt = Math.atan2(rise + drop, run);
  const slab = (side: 1 | -1) => {
    const s = new THREE.BoxGeometry(w + 0.7, 0.28, len);
    s.rotateX(side * tilt);
    s.translate(0, ridge - (rise + drop) / 2 + 0.1, (-side * run) / 2);
    tinted(s, 0xb39a6a, 0.35);
    return flat(s);
  };
  const roof = mergeGeometries([slab(1), slab(-1)]);

  const body = mergeGeometries([flat(walls), flat(gable), flat(door), flat(sill), flat(chimney)]);
  return mergeGeometries([body, roof], true);
}

/** Where each cottage stands, a little askew and a little different in size: computed once, so the
 *  windows sit in exactly the walls they belong to. */
const COTTAGES: THREE.Matrix4[] = (() => {
  const o = new THREE.Object3D();
  return COTTAGE_AT.map((c) => {
    o.position.set(c.x, 0, c.z);
    o.rotation.set(0, c.ry, 0);
    o.scale.set(c.s, c.sy, c.s);
    o.updateMatrix();
    return o.matrix.clone();
  });
})();

export function Cottages({ tex }: { tex: Textures }) {
  const geo = useMemo(cottageGeometry, []);
  const mats = useMemo(() => {
    const planks = tex.planks.clone();
    planks.repeat.set(1.5, 1);
    planks.needsUpdate = true;
    const thatch = tex.thatch.clone();
    thatch.repeat.set(2, 1.2);
    thatch.needsUpdate = true;
    return [
      new THREE.MeshStandardMaterial({ map: planks, color: albedo("planks"), vertexColors: true, roughness: 0.95 }),
      new THREE.MeshStandardMaterial({ map: thatch, color: albedo("thatch"), vertexColors: true, roughness: 1 }),
    ];
  }, [tex]);
  const mesh = useRef<THREE.InstancedMesh>(null);
  useLayoutEffect(() => {
    const m = mesh.current;
    if (!m) return;
    const r = rng(42);
    const tint = new THREE.Color();
    for (let i = 0; i < SEATS; i++) {
      m.setMatrixAt(i, COTTAGES[i] as THREE.Matrix4);
      const v = 0.8 + r() * 0.3;
      tint.setRGB(v, v * (0.95 + r() * 0.05), v * (0.9 + r() * 0.08));
      m.setColorAt(i, tint);
    }
    m.instanceMatrix.needsUpdate = true;
    if (m.instanceColor) m.instanceColor.needsUpdate = true;
    m.computeBoundingSphere();
  }, [geo, mats]); // again if the mesh is ever rebuilt
  return <instancedMesh ref={mesh} args={[geo, mats, SEATS]} />;
}

/* --- windows ---------------------------------------------------------------------------------- */

const WIN_V = /* glsl */ `
attribute float aLit;
attribute float aWolf;
varying vec2 vUv; varying float vLit; varying float vWolf;
#include <fog_pars_vertex>
void main() {
  vUv = uv; vLit = aLit; vWolf = aWolf;
  vec4 mvPosition = modelViewMatrix * instanceMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}`;
const WIN_F = /* glsl */ `
uniform float uTime;
varying vec2 vUv; varying float vLit; varying float vWolf;
#include <fog_pars_fragment>
void main() {
  vec2 q = vUv;
  // four panes and a frame
  float frame = step(0.92, abs(q.x - 0.5) * 2.0) + step(0.92, abs(q.y - 0.5) * 2.0);
  float mull = step(abs(q.x - 0.5), 0.035) + step(abs(q.y - 0.52), 0.03);
  float wood = clamp(frame + mull, 0.0, 1.0);
  float glow = vLit * (0.9 + 0.1 * sin(uTime * 3.1 + q.x * 2.0));
  float inner = smoothstep(0.9, 0.0, length(q - vec2(0.5, 0.35)));
  vec3 lamp = mix(vec3(1.0, 0.62, 0.2), vec3(1.0, 0.8, 0.45), inner);
  lamp = mix(lamp, vec3(0.9, 0.12, 0.06), vWolf);
  vec3 dark = vec3(0.03, 0.04, 0.06) + vec3(0.05, 0.07, 0.1) * q.y;
  vec3 c = mix(dark, lamp * (1.2 + inner * 1.6), glow);
  c = mix(c, vec3(0.06, 0.045, 0.035), wood);
  gl_FragColor = vec4(c, 1.0);
  #include <fog_fragment>
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

/** How lit each window should be, from what the panels pushed in. */
function windowLight(i: number): { lit: number; wolf: number } {
  const s = stage.seats[i];
  if (!s) return { lit: 0, wolf: 0 };
  switch (stage.mode) {
    case "lobby":
      return { lit: i % 3 === 0 ? 0.3 : 0, wolf: 0 };
    case "filling":
      return { lit: s.taken ? 0.35 : 0, wolf: 0 };
    case "night":
      if (stage.moon === 0) return { lit: 0.3, wolf: 0 };
      if (stage.moon > MOONS) return { lit: 0.22, wolf: 0 };
      return { lit: sealedIn(s.sealed, stage.moon) || (i === stage.me && clock() - (cue.seal[i] ?? -1e9) < 120) ? 1 : 0.06, wolf: 0 };
    case "reveal": {
      const wolf = !!stage.reveal?.wolves.includes(i);
      return { lit: wolf ? 1 : 0.3, wolf: wolf ? 1 : 0 };
    }
  }
}

export function Windows() {
  const lit = useMemo(() => new THREE.InstancedBufferAttribute(new Float32Array(SEATS), 1), []);
  const wolf = useMemo(() => new THREE.InstancedBufferAttribute(new Float32Array(SEATS), 1), []);
  const geo = useMemo(() => {
    const g = new THREE.PlaneGeometry(0.9, 1.0);
    g.setAttribute("aLit", lit);
    g.setAttribute("aWolf", wolf);
    return g;
  }, [lit, wolf]);
  const mat = useMemo(
    () =>
      new THREE.ShaderMaterial({
        vertexShader: WIN_V,
        fragmentShader: WIN_F,
        fog: true,
        uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.fog, { uTime: { value: 0 } }]),
      }),
    [],
  );
  const mesh = useRef<THREE.InstancedMesh>(null);
  useLayoutEffect(() => {
    const m = mesh.current;
    if (!m) return;
    const local = new THREE.Matrix4().makeTranslation(COTTAGE.window.x, COTTAGE.window.y, COTTAGE.d / 2 + 0.02);
    const w = new THREE.Matrix4();
    for (let i = 0; i < SEATS; i++) m.setMatrixAt(i, w.multiplyMatrices(COTTAGES[i] as THREE.Matrix4, local));
    m.instanceMatrix.needsUpdate = true;
    m.computeBoundingSphere();
  }, [geo, mat]);
  useFrame((_, dt) => {
    mat.uniforms.uTime!.value = wind.time.value;
    let dirty = false;
    for (let i = 0; i < SEATS; i++) {
      const want = windowLight(i);
      // a fresh seal lights its window fast; anything else eases
      const k = clock() - (cue.seal[i] ?? -1e9) < 2 ? Math.min(1, dt * 6) : Math.min(1, dt * 1.5);
      const a = lit.array[i] as number;
      const b = wolf.array[i] as number;
      if (Math.abs(want.lit - a) > 0.002) {
        lit.array[i] = a + (want.lit - a) * k;
        dirty = true;
      }
      if (Math.abs(want.wolf - b) > 0.002) {
        wolf.array[i] = b + (want.wolf - b) * k;
        dirty = true;
      }
    }
    if (dirty) {
      lit.needsUpdate = true;
      wolf.needsUpdate = true;
    }
  });
  return <instancedMesh ref={mesh} args={[geo, mat, SEATS]} />;
}

/* --- log seats and their numbers -------------------------------------------------------------- */

function Logs({ tex }: { tex: Textures }) {
  const geo = useMemo(() => {
    const g = new THREE.CylinderGeometry(0.25, 0.27, 1.55, 10, 1);
    g.rotateZ(Math.PI / 2);
    g.translate(0, 0.22, 0);
    tinted(g, 0x6a5440, 0.5);
    return g;
  }, []);
  const mat = useMemo(() => {
    const t = tex.bark.clone();
    t.repeat.set(2, 1);
    t.needsUpdate = true;
    return new THREE.MeshStandardMaterial({ map: t, color: albedo("bark"), vertexColors: true, roughness: 1 });
  }, [tex]);
  const mesh = useRef<THREE.InstancedMesh>(null);
  useLayoutEffect(() => {
    const m = mesh.current;
    if (!m) return;
    const o = new THREE.Object3D();
    const r = rng(43);
    for (let i = 0; i < SEATS; i++) {
      const [x, z] = around(i, RING);
      o.position.set(x, 0, z);
      o.rotation.set((r() - 0.5) * 0.05, facingIn(i) + (r() - 0.5) * 0.1, 0);
      o.updateMatrix();
      m.setMatrixAt(i, o.matrix);
    }
    m.instanceMatrix.needsUpdate = true;
    m.computeBoundingSphere();
  }, [geo, mat]);
  return <instancedMesh ref={mesh} args={[geo, mat, SEATS]} />;
}

/** The fifteen numbers, cut into a strip of wood in front of each seat: a canvas, drawn once. */
function numberAtlas(): THREE.CanvasTexture {
  const cell = 128;
  const c = document.createElement("canvas");
  c.width = cell * 5;
  c.height = cell * 3;
  const g = c.getContext("2d");
  if (g) {
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.font = `700 ${cell * 0.56}px "Outfit Variable", ui-sans-serif, system-ui, sans-serif`;
    for (let i = 0; i < SEATS; i++) {
      const x = (i % 5) * cell + cell / 2;
      const y = Math.floor(i / 5) * cell + cell / 2;
      const n = String(i + 1).padStart(2, "0");
      // a cut: the dark groove, with the lit lower lip of the wood under it
      g.fillStyle = "rgba(255, 226, 170, 0.55)";
      g.fillText(n, x + 2, y + 3);
      g.fillStyle = "rgba(24, 14, 8, 0.95)";
      g.fillText(n, x, y);
    }
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

function Plaques({ tex }: { tex: Textures }) {
  const cellAttr = useMemo(() => {
    const a = new Float32Array(SEATS * 2);
    for (let i = 0; i < SEATS; i++) a.set([(i % 5) / 5, (2 - Math.floor(i / 5)) / 3], i * 2);
    return new THREE.InstancedBufferAttribute(a, 2);
  }, []);
  const geo = useMemo(() => {
    const g = new THREE.BoxGeometry(0.7, 0.05, 0.36);
    g.setAttribute("aCell", cellAttr);
    return g;
  }, [cellAttr]);
  const mat = useMemo(() => {
    const atlas = numberAtlas();
    const wood = tex.planks.clone();
    wood.repeat.set(0.4, 0.25);
    wood.needsUpdate = true;
    const m = new THREE.MeshStandardMaterial({ map: wood, color: albedo("planks", 0xb59a7c), roughness: 0.9 });
    m.onBeforeCompile = (s) => {
      s.uniforms.uNums = { value: atlas };
      s.vertexShader = s.vertexShader
        .replace("#include <common>", "#include <common>\nattribute vec2 aCell;\nvarying vec2 vNum;\nvarying float vTop;")
        .replace(
          "#include <uv_vertex>",
          "#include <uv_vertex>\nvNum = uv * vec2(0.2, 1.0 / 3.0) + aCell;\nvTop = step(0.5, normal.y);",
        );
      s.fragmentShader = s.fragmentShader
        .replace("#include <common>", "#include <common>\nuniform sampler2D uNums;\nvarying vec2 vNum;\nvarying float vTop;")
        .replace(
          "#include <map_fragment>",
          "#include <map_fragment>\n{ vec4 n = texture2D(uNums, vNum); diffuseColor.rgb = mix(diffuseColor.rgb, n.rgb, n.a * vTop); }",
        );
    };
    m.customProgramCacheKey = () => "plaque";
    return m;
  }, [tex]);
  const mesh = useRef<THREE.InstancedMesh>(null);
  useLayoutEffect(() => {
    const m = mesh.current;
    if (!m) return;
    const o = new THREE.Object3D();
    for (let i = 0; i < SEATS; i++) {
      const [x, z] = around(i, RING - 1.25);
      o.position.set(x, 0.07, z);
      // facing the fire with its far edge raised, so it reads from across the square
      o.rotation.order = "YXZ";
      o.rotation.set(0.32, facingIn(i), 0);
      o.updateMatrix();
      m.setMatrixAt(i, o.matrix);
    }
    m.instanceMatrix.needsUpdate = true;
    m.computeBoundingSphere();
  }, [geo, mat]);
  return <instancedMesh ref={mesh} args={[geo, mat, SEATS]} />;
}

/* --- the well, the board's frame, the dead tree: one mesh ------------------------------------- */

/** Where the well, the board and the Owl's tree stand: the square's places, or the Hollow's. */
export interface PropsAt {
  well: { x: number; z: number };
  board: { x: number; z: number; ry: number };
  tree: { x: number; z: number };
  perch: { x: number; y: number; z: number };
}
const SQUARE_PROPS: PropsAt = { well: WELL, board: BOARD, tree: OWL_TREE, perch: OWL_PERCH };

function propsGeometry(at: PropsAt): THREE.BufferGeometry {
  const { well: WELL, board: BOARD, tree: OWL_TREE, perch: OWL_PERCH } = at;
  const parts: THREE.BufferGeometry[] = [];
  const put = (g: THREE.BufferGeometry, hex: number, shade: number, x: number, z: number, ry = 0) => {
    tinted(g, hex, shade);
    g.rotateY(ry);
    g.translate(x, 0, z);
    parts.push(flat(g));
  };
  // the well
  const wall = new THREE.CylinderGeometry(1.15, 1.25, 0.95, 16, 1, true);
  wall.translate(0, 0.475, 0);
  put(wall, 0x77726b, 0.5, WELL.x, WELL.z);
  const rim = new THREE.TorusGeometry(1.18, 0.12, 6, 18);
  rim.rotateX(Math.PI / 2);
  rim.translate(0, 0.95, 0);
  put(rim, 0x85807a, 0.2, WELL.x, WELL.z);
  const water = new THREE.CircleGeometry(1.1, 16);
  water.rotateX(-Math.PI / 2);
  water.translate(0, 0.35, 0);
  put(water, 0x05070a, 0, WELL.x, WELL.z);
  for (const s of [-1, 1]) {
    const post = new THREE.BoxGeometry(0.16, 2.4, 0.16);
    post.translate(s * 1.05, 1.2, 0);
    put(post, 0x4e3d2e, 0.4, WELL.x, WELL.z, 0.6);
  }
  const beam = new THREE.CylinderGeometry(0.08, 0.08, 2.4, 6);
  beam.rotateZ(Math.PI / 2);
  beam.translate(0, 2.15, 0);
  put(beam, 0x5a4634, 0.1, WELL.x, WELL.z, 0.6);
  const cap = new THREE.ConeGeometry(1.65, 0.8, 4, 1, true);
  cap.rotateY(Math.PI / 4);
  cap.translate(0, 2.75, 0);
  put(cap, 0x7a6448, 0.4, WELL.x, WELL.z, 0.6);
  const bucket = new THREE.CylinderGeometry(0.2, 0.16, 0.3, 8);
  bucket.translate(0.35, 1.25, 0);
  put(bucket, 0x5c4a38, 0.3, WELL.x, WELL.z, 0.6);

  // the notice board's frame
  for (const s of [-1, 1]) {
    const post = new THREE.BoxGeometry(0.16, 2.6, 0.16);
    post.translate(s * 1.0, 1.3, -0.06);
    put(post, 0x4e3d2e, 0.4, BOARD.x, BOARD.z, BOARD.ry);
  }
  const back = new THREE.BoxGeometry(2.2, 1.45, 0.08);
  back.translate(0, 1.65, -0.08);
  put(back, 0x3e3024, 0.1, BOARD.x, BOARD.z, BOARD.ry);
  const hood = new THREE.BoxGeometry(2.5, 0.08, 0.5);
  hood.rotateX(0.35);
  hood.translate(0, 2.5, 0.05);
  put(hood, 0x5a4634, 0.1, BOARD.x, BOARD.z, BOARD.ry);

  // the Owl's dead tree: a trunk, crooked limbs, one of them the perch
  const r = rng(53);
  const trunk = new THREE.CylinderGeometry(0.22, 0.48, 6.4, 8, 6);
  const tp = trunk.getAttribute("position") as THREE.BufferAttribute;
  for (let i = 0; i < tp.count; i++) {
    const y = tp.getY(i);
    tp.setX(i, tp.getX(i) + Math.sin(y * 0.9) * 0.18);
    tp.setZ(i, tp.getZ(i) + Math.cos(y * 0.7) * 0.12);
  }
  trunk.translate(0, 3.2, 0);
  put(trunk, 0x5b5047, 0.5, OWL_TREE.x, OWL_TREE.z);
  const limb = (len: number, y: number, ry: number, tilt: number, rad: number) => {
    const g = new THREE.CylinderGeometry(rad * 0.35, rad, len, 6);
    g.translate(0, len / 2, 0);
    g.rotateZ(tilt);
    g.rotateY(ry);
    g.translate(0, y, 0);
    put(g, 0x5b5047, 0.3, OWL_TREE.x, OWL_TREE.z);
  };
  // the perch: reaching toward the square, level enough to sit on
  // (a limb tipped by +z rotation, then turned by ry, points along (-cos ry, sin ry) in x, z)
  const toPerch = Math.atan2(OWL_PERCH.z - OWL_TREE.z, -(OWL_PERCH.x - OWL_TREE.x));
  limb(1.6, 4.9, toPerch, Math.PI / 2 - 0.12, 0.13);
  for (let i = 0; i < 6; i++) limb(1.2 + r() * 1.8, 3.2 + r() * 2.8, r() * Math.PI * 2, 0.5 + r() * 0.7, 0.1 + r() * 0.06);
  return mergeGeometries(parts);
}

export function Props({ tex, at = SQUARE_PROPS }: { tex: Textures; at?: PropsAt }) {
  const geo = useMemo(() => propsGeometry(at), [at]);
  const mat = useMemo(() => new THREE.MeshStandardMaterial({ map: tex.bark, color: albedo("bark"), vertexColors: true, roughness: 1, side: THREE.DoubleSide }), [tex]);
  return <mesh geometry={geo} material={mat} />;
}

/* --- the notice board's face ------------------------------------------------------------------ */

const ROMAN = ["", "I", "II", "III"];

function drawBoard(c: HTMLCanvasElement, inHollow: boolean): void {
  const g = c.getContext("2d");
  if (!g) return;
  const W = c.width;
  const H = c.height;
  // a pinned sheet of paper on dark wood
  g.fillStyle = "#2c2119";
  g.fillRect(0, 0, W, H);
  g.fillStyle = "#e6dcc4";
  g.fillRect(W * 0.07, H * 0.08, W * 0.86, H * 0.84);
  g.fillStyle = "rgba(120, 90, 50, 0.18)";
  for (let i = 0; i < 40; i++) g.fillRect(W * 0.07 + ((i * 97) % (W * 0.86)), H * 0.08 + ((i * 53) % (H * 0.84)), 3, 3);
  g.fillStyle = "#1b1410";
  g.textAlign = "center";
  const taken = stage.seats.filter((s) => s.taken).length;
  const open = stage.tablesOpen;
  const lines: [string, string][] = inHollow
    ? [
        ["600 40px \"Outfit Variable\", sans-serif", "NOTICE BOARD"],
        ["400 30px \"DM Sans Variable\", sans-serif", open === 1 ? "1 table open" : `${open} tables open`],
        ["400 26px \"DM Sans Variable\", sans-serif", "Walk up to read it"],
      ]
    : stage.mode === "lobby" || stage.table === 0
      ? [["600 44px \"Outfit Variable\", sans-serif", "THE HOLLOW"], ["400 30px \"DM Sans Variable\", sans-serif", "Every fire is a table"], ["400 26px \"DM Sans Variable\", sans-serif", "15 seats · 2 wolves"]]
      : [
          ["600 30px \"Outfit Variable\", sans-serif", `TABLE #${stage.table}`],
          ["600 40px \"Outfit Variable\", sans-serif", stage.tableName.slice(0, 22) || "A hunt"],
          [
            "400 28px \"DM Sans Variable\", sans-serif",
            stage.mode === "filling"
              ? `${taken} of ${SEATS} seats taken`
              : stage.mode === "reveal"
                ? "The Night is over"
                : stage.moon === 0
                  ? "The cards are dealt"
                  : stage.moon <= MOONS
                    ? `Moon ${ROMAN[stage.moon]} is up`
                    : "Every Moon has set",
          ],
        ];
  lines.forEach(([font, text], i) => {
    g.font = font;
    g.fillText(text, W / 2, H * (0.33 + i * 0.22));
  });
  // two nails
  g.fillStyle = "#5a5048";
  for (const x of [0.14, 0.86]) {
    g.beginPath();
    g.arc(W * x, H * 0.15, 6, 0, Math.PI * 2);
    g.fill();
  }
}

/** The board's face. In the Hollow it counts the open tables; in the square it shows the table. */
export function Board({ at = BOARD, inHollow = false }: { at?: { x: number; z: number; ry: number }; inHollow?: boolean }) {
  const s = useStage();
  const canvas = useMemo(() => {
    const c = document.createElement("canvas");
    c.width = 512;
    c.height = 336;
    return c;
  }, []);
  const tex = useMemo(() => {
    const t = new THREE.CanvasTexture(canvas);
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = 4;
    return t;
  }, [canvas]);
  const taken = s.seats.filter((x) => x.taken).length;
  useLayoutEffect(() => {
    drawBoard(canvas, inHollow);
    tex.needsUpdate = true;
    // web fonts may land after the first draw
    void document.fonts?.ready.then(() => {
      drawBoard(canvas, inHollow);
      tex.needsUpdate = true;
    });
  }, [canvas, tex, inHollow, s.mode, s.table, s.tableName, s.moon, s.tablesOpen, taken]);
  // just proud of the backing, whose front face is 4 cm behind the board's origin
  const pos = useMemo(() => new THREE.Vector3(at.x - Math.sin(at.ry) * 0.03, 1.65, at.z - Math.cos(at.ry) * 0.03), [at]);
  return (
    <mesh position={pos} rotation-y={at.ry}>
      <planeGeometry args={[2.0, 1.3]} />
      <meshStandardMaterial map={tex} roughness={0.95} emissive={0xffe0b0} emissiveMap={tex} emissiveIntensity={0.08} />
    </mesh>
  );
}

/* --- the Owl ---------------------------------------------------------------------------------- */

const OWL_V = /* glsl */ `
varying vec2 vUv;
#include <fog_pars_vertex>
void main() {
  vUv = uv;
  vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}`;
const OWL_F = /* glsl */ `
uniform sampler2D uPerch; uniform sampler2D uFly; uniform float uFlying; uniform vec3 uLight;
varying vec2 vUv;
#include <fog_pars_fragment>
void main() {
  vec4 a = texture2D(uPerch, vUv);
  vec4 b = texture2D(uFly, vUv);
  vec4 c = mix(a, b, uFlying);
  if (c.a < 0.4) discard;
  gl_FragColor = vec4(c.rgb * uLight, 1.0);
  #include <fog_fragment>
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

/** Where the Owl is and what it's doing, for the narrator to ruffle it. */
export const owl = { spokeAt: -1e9 };

export function Owl({ tex, perch: at = OWL_PERCH }: { tex: Textures; perch?: { x: number; y: number; z: number } }) {
  const mat = useMemo(
    () =>
      new THREE.ShaderMaterial({
        vertexShader: OWL_V,
        fragmentShader: OWL_F,
        fog: true,
        side: THREE.DoubleSide,
        uniforms: THREE.UniformsUtils.merge([
          THREE.UniformsLib.fog,
          { uPerch: { value: null }, uFly: { value: null }, uFlying: { value: 0 }, uLight: { value: new THREE.Color(0.62, 0.58, 0.6) } },
        ]),
      }),
    [],
  );
  useLayoutEffect(() => {
    mat.uniforms.uPerch!.value = tex.owlPerch;
    mat.uniforms.uFly!.value = tex.owlFly;
  }, [mat, tex]);
  const mesh = useRef<THREE.Mesh>(null);
  const camera = useThree((s) => s.camera);
  const perch = useMemo(() => new THREE.Vector3(at.x, at.y + 0.5, at.z), [at]);
  const flyAt = useRef(-1e9);
  const lastReveal = useRef(-1e9);

  useFrame(() => {
    const m = mesh.current;
    if (!m) return;
    const t = clock();
    // The reveal sends the Owl up: once round the square, low over the fire, and home.
    if (cue.reveal !== lastReveal.current) {
      lastReveal.current = cue.reveal;
      if (t - cue.reveal < 2) flyAt.current = t + 0.4;
    }
    const f = t - flyAt.current;
    const flying = f > 0 && f < 11;
    let x = perch.x;
    let y = perch.y;
    let z = perch.z;
    if (flying) {
      // out from the perch, a circle over the square, and back
      const k = f / 11;
      const a = Math.atan2(perch.x, perch.z) + k * Math.PI * 2;
      const away = Math.sin(k * Math.PI);
      const rr = THREE.MathUtils.lerp(Math.hypot(perch.x, perch.z), 11, away);
      x = Math.sin(a) * rr;
      z = Math.cos(a) * rr;
      y = perch.y + away * 5 + Math.sin(f * 7) * 0.15;
    } else {
      y += Math.sin(t * 1.1) * 0.02;
    }
    m.position.set(x, y, z);
    // turn to the camera about the vertical only, like a bird that faces you
    m.rotation.set(0, Math.atan2(camera.position.x - x, camera.position.z - z), 0);
    const ruffle = Math.exp(-(t - owl.spokeAt) * 3) * 0.08;
    const want = flying ? 1 : 0;
    const u = mat.uniforms.uFlying!;
    u.value += (want - u.value) * 0.2;
    const fly = u.value > 0.5;
    m.scale.set(fly ? 2.1 * (1 + Math.sin(f * 7) * 0.12) : 1.15 + ruffle, fly ? 1.27 : 1.15 - ruffle * 0.5, 1);
  });
  return (
    <mesh ref={mesh} material={mat} renderOrder={1}>
      <planeGeometry args={[1, 1]} />
    </mesh>
  );
}

/** The square's own things. The cottages and their windows stand in both places and are drawn
 *  apart from this. */
export function Square({ tex }: { tex: Textures }) {
  return (
    <>
      <Logs tex={tex} />
      <Plaques tex={tex} />
      <Props tex={tex} />
      <Board />
      <Owl tex={tex} />
    </>
  );
}

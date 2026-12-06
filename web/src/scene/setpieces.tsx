// The moments: your card turning over, a seal flying into the fire, the pot going out to the winners.
//
// Your card is drawn here only, in this browser, from what your own key decrypted. Both faces are
// painted on a canvas in code, the wolf's as much as the villager's, so nothing is fetched that
// differs between a wolf and anyone else. Everybody else at the fire sees nothing at all.
import { useFrame, useThree, type ThreeEvent } from "@react-three/fiber";
import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { SEATS } from "@howl/shared/rules.ts";
import { around, doorstep, RING, seatAngle } from "./layout.ts";
import { handAt, REVEAL_DONE, revealTime } from "./figures.tsx";
import { clock, cue, REDUCED, stage, useStage, type CardLook } from "./stage.ts";

const clamp01 = (x: number): number => (x < 0 ? 0 : x > 1 ? 1 : x);
const ramp = (x: number, a: number, b: number): number => {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};

/** How long a turned card stays up before it sinks into the fire's light. */
const CARD_HOLD = 6.5;
const CARD_GONE = CARD_HOLD + 1.4;

/* --- your card ---------------------------------------------------------------------------------- */

const CW = 320;
const CH = 464;

function roundRect(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  g.beginPath();
  g.moveTo(x + r, y);
  g.arcTo(x + w, y, x + w, y + h, r);
  g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r);
  g.arcTo(x, y, x + w, y, r);
  g.closePath();
}

function cardCanvas(): { c: HTMLCanvasElement; g: CanvasRenderingContext2D } {
  const c = document.createElement("canvas");
  c.width = CW;
  c.height = CH;
  const g = c.getContext("2d");
  if (!g) throw new Error("no 2d canvas");
  return { c, g };
}

/** The back every card shares: a moon over a ring of fifteen. */
function paintBack(g: CanvasRenderingContext2D): void {
  g.clearRect(0, 0, CW, CH);
  roundRect(g, 4, 4, CW - 8, CH - 8, 26);
  const bg = g.createLinearGradient(0, 0, 0, CH);
  bg.addColorStop(0, "#15161b");
  bg.addColorStop(1, "#0b0c0f");
  g.fillStyle = bg;
  g.fill();
  g.lineWidth = 4;
  g.strokeStyle = "#a87a2c";
  g.stroke();
  roundRect(g, 18, 18, CW - 36, CH - 36, 16);
  g.lineWidth = 1.5;
  g.strokeStyle = "rgba(242,180,67,0.45)";
  g.stroke();
  const cx = CW / 2;
  const cy = CH / 2 - 10;
  // the ring of seats
  for (let i = 0; i < SEATS; i++) {
    const a = (i / SEATS) * Math.PI * 2;
    g.beginPath();
    g.arc(cx + Math.sin(a) * 92, cy + Math.cos(a) * 92, 6, 0, Math.PI * 2);
    g.fillStyle = "rgba(242,180,67,0.55)";
    g.fill();
  }
  // the moon
  g.beginPath();
  g.arc(cx, cy, 46, 0, Math.PI * 2);
  g.fillStyle = "#f2b443";
  g.fill();
  g.beginPath();
  g.arc(cx + 20, cy - 12, 42, 0, Math.PI * 2);
  g.fillStyle = "#121318";
  g.fill();
  g.fillStyle = "#efe8d8";
  g.textAlign = "center";
  g.font = '700 30px "Outfit Variable", sans-serif';
  g.fillText("HOWL", cx, CH - 60);
}

/** The face only your key could read. */
function paintFace(g: CanvasRenderingContext2D, card: CardLook, partner: number | null): void {
  g.clearRect(0, 0, CW, CH);
  const wolf = card === "wolf";
  roundRect(g, 4, 4, CW - 8, CH - 8, 26);
  const bg = g.createLinearGradient(0, 0, 0, CH);
  bg.addColorStop(0, wolf ? "#4a1a15" : "#1d1a14");
  bg.addColorStop(1, wolf ? "#240d0b" : "#0e0d0b");
  g.fillStyle = bg;
  g.fill();
  g.lineWidth = 4;
  g.strokeStyle = wolf ? "#ff7a5c" : "#f2b443";
  g.stroke();
  const ink = wolf ? "#ff7a5c" : "#f2b443";
  const cx = CW / 2;
  g.textAlign = "center";
  // the emblem: a lantern for the village, two eyes for the wolf
  if (wolf) {
    for (const dx of [-30, 30]) {
      g.beginPath();
      g.ellipse(cx + dx, 170, 22, 11, dx < 0 ? 0.25 : -0.25, 0, Math.PI * 2);
      g.fillStyle = ink;
      g.fill();
      g.beginPath();
      g.ellipse(cx + dx, 170, 4, 10, 0, 0, Math.PI * 2);
      g.fillStyle = "#240d0b";
      g.fill();
    }
  } else {
    g.fillStyle = ink;
    g.fillRect(cx - 4, 92, 8, 22);
    roundRect(g, cx - 34, 112, 68, 96, 14);
    g.lineWidth = 6;
    g.strokeStyle = ink;
    g.stroke();
    g.beginPath();
    g.ellipse(cx, 162, 14, 24, 0, 0, Math.PI * 2);
    g.fill();
  }
  g.fillStyle = ink;
  g.font = '700 44px "Outfit Variable", sans-serif';
  g.fillText(wolf ? "WEREWOLF" : "VILLAGER", cx, 290);
  g.fillStyle = "#efe8d8";
  g.font = '500 21px "DM Sans Variable", sans-serif';
  if (wolf) {
    g.fillText(partner === null ? "Your partner is at this fire." : `Your partner: seat ${partner + 1}`, cx, 340);
    g.fillStyle = "#9a948a";
    g.fillText("Don't look at them.", cx, 372);
  } else {
    g.fillText("Two of the fifteen are wolves.", cx, 340);
    g.fillStyle = "#9a948a";
    g.fillText("Find them early.", cx, 372);
  }
}

const CARD_V = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;
const CARD_F = /* glsl */ `
uniform sampler2D uBack; uniform sampler2D uFace; uniform float uAlpha; uniform float uGlow; uniform float uLit;
varying vec2 vUv;
void main() {
  vec4 c = gl_FrontFacing ? texture2D(uFace, vUv) : texture2D(uBack, vec2(1.0 - vUv.x, vUv.y));
  if (c.a < 0.02) discard;
  gl_FragColor = vec4(c.rgb * (uLit + uGlow), c.a * uAlpha);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

/** Your card, hovering between you and the fire while it's sealed, turning over when you open it. */
function RoleCard() {
  const s = useStage();
  const back = useMemo(() => {
    const { c, g } = cardCanvas();
    paintBack(g);
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = 4;
    return { c, g, t };
  }, []);
  const face = useMemo(() => {
    const { c, g } = cardCanvas();
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = 4;
    return { c, g, t };
  }, []);
  // Painted only once the card is open, from what this browser decrypted. Repainted when the fonts land.
  useEffect(() => {
    const paint = () => {
      paintBack(back.g);
      back.t.needsUpdate = true;
      if (s.card === "villager" || s.card === "wolf") {
        paintFace(face.g, s.card, s.partner);
        face.t.needsUpdate = true;
      }
    };
    paint();
    let live = true;
    void document.fonts?.ready.then(() => live && paint());
    return () => {
      live = false;
    };
  }, [s.card, s.partner, back, face]);

  const mat = useMemo(
    () =>
      new THREE.ShaderMaterial({
        vertexShader: CARD_V,
        fragmentShader: CARD_F,
        side: THREE.DoubleSide,
        transparent: true,
        uniforms: {
          uBack: { value: back.t },
          uFace: { value: face.t },
          uAlpha: { value: 1 },
          uGlow: { value: 0 },
          uLit: { value: 1 },
        },
      }),
    [back, face],
  );
  useEffect(
    () => () => {
      mat.dispose();
      back.t.dispose();
      face.t.dispose();
    },
    [mat, back, face],
  );

  const mesh = useRef<THREE.Mesh>(null);
  const hovered = useRef(false);
  const gl = useThree((st) => st.gl);

  useFrame(() => {
    const m = mesh.current;
    if (!m) return;
    const t = clock();
    const me = stage.me;
    const card = stage.card;
    const turned = card === "villager" || card === "wolf";
    const tf = t - cue.card;
    const show = stage.mode === "night" && me !== null && (card === "sealed" || card === "opening" || (turned && tf < CARD_GONE));
    m.visible = show;
    if (!show || me === null) return;
    // at your own cottage's door, face to the square: walk there to read it, or open it from the HUD
    const door = doorstep(me);
    const x = door.x;
    const z = door.z;
    const flip = turned ? (REDUCED ? 1 : ramp(tf, 0, 0.75)) : 0;
    const lift = turned ? Math.sin(Math.PI * flip) * 0.35 : 0;
    const sink = turned ? ramp(tf, CARD_HOLD, CARD_GONE) : 0;
    const tremble = card === "opening" && !REDUCED ? 1 : 0;
    const bob = REDUCED ? 0 : Math.sin(t * 1.3) * 0.06;
    m.position.set(
      x + Math.sin(t * 43) * 0.012 * tremble,
      1.75 + bob + lift - sink * 1.1 + Math.sin(t * 37) * 0.01 * tremble,
      z,
    );
    m.rotation.set(0, door.ry + Math.PI * (1 - flip), Math.sin(t * 29) * 0.035 * tremble + (1 - flip) * Math.sin(t * 0.7) * 0.04);
    const grow = 1 + (hovered.current && card === "sealed" ? 0.06 : 0) + lift * 0.3;
    m.scale.setScalar(grow);
    const u = mat.uniforms;
    u.uAlpha!.value = 1 - sink;
    u.uGlow!.value = turned ? Math.exp(-tf * 1.4) * 1.6 : card === "opening" ? 0.25 + 0.2 * Math.sin(t * 6) : hovered.current ? 0.18 : REDUCED ? 0.1 : 0.08 + 0.06 * Math.sin(t * 2.2);
    u.uLit!.value = 0.92;
  });

  const over = (e: ThreeEvent<PointerEvent>) => {
    e.stopPropagation();
    hovered.current = true;
    if (stage.card === "sealed" && stage.openCard) gl.domElement.style.cursor = "pointer";
  };
  const out = () => {
    hovered.current = false;
    gl.domElement.style.cursor = "";
  };
  const click = (e: ThreeEvent<MouseEvent>) => {
    e.stopPropagation();
    if (stage.card === "sealed") stage.openCard?.();
  };
  return (
    <mesh ref={mesh} material={mat} visible={false} renderOrder={6} onPointerOver={over} onPointerOut={out} onClick={click}>
      <planeGeometry args={[1.25, 1.25 * (CH / CW)]} />
    </mesh>
  );
}

/* --- a seal, flying from the hand to the fire ---------------------------------------------------- */

const TRAIL = 7;
const SPARK_SECS = 1.1;

const SPARK_V = /* glsl */ `
attribute float aSize;
varying float vA;
void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vA = aSize;
  gl_PointSize = aSize * 260.0 / max(0.5, -mv.z);
  gl_Position = projectionMatrix * mv;
}`;
const SPARK_F = /* glsl */ `
varying float vA;
void main() {
  if (vA <= 0.0) discard;
  float d = length(gl_PointCoord - 0.5) * 2.0;
  float k = 1.0 - smoothstep(0.0, 1.0, d);
  gl_FragColor = vec4(vec3(3.2, 1.9, 0.75) * k * k, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

function Sparks() {
  const n = SEATS * TRAIL;
  const { geo, mat } = useMemo(() => {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(n * 3), 3));
    geo.setAttribute("aSize", new THREE.BufferAttribute(new Float32Array(n), 1));
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 30);
    const mat = new THREE.ShaderMaterial({
      vertexShader: SPARK_V,
      fragmentShader: SPARK_F,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      toneMapped: false,
    });
    return { geo, mat };
  }, [n]);
  const from = useMemo(() => Array.from({ length: SEATS }, () => new THREE.Vector3()), []);
  const armed = useMemo(() => new Float64Array(SEATS).fill(-1e9), []);
  const pts = useRef<THREE.Points>(null);
  const mid = useMemo(() => new THREE.Vector3(), []);
  const p = useMemo(() => new THREE.Vector3(), []);

  useFrame(() => {
    const t = clock();
    const pos = geo.attributes.position as THREE.BufferAttribute;
    const size = geo.attributes.aSize as THREE.BufferAttribute;
    let any = false;
    for (let i = 0; i < SEATS; i++) {
      const c = cue.seal[i] ?? -1e9;
      // the spark leaves when the hand is out over the fire, a moment after the cue
      const start = c + 0.45;
      if (c !== armed[i] && t >= start) {
        armed[i] = c;
        from[i]!.copy(handAt[i]!);
      }
      for (let k = 0; k < TRAIL; k++) {
        const j = i * TRAIL + k;
        const f = (t - start - k * 0.035) / SPARK_SECS;
        if (f < 0 || f > 1 || armed[i] !== c || stage.mode !== "night") {
          size.array[j] = 0;
          continue;
        }
        any = true;
        const a = from[i]!;
        mid.set(a.x * 0.45, Math.max(a.y, 1.2) + 1.6, a.z * 0.45);
        // a quadratic arc: up out of the hand, down into the heart of the fire
        const u = 1 - f;
        p.set(0, 0.9, 0).multiplyScalar(f * f).addScaledVector(mid, 2 * u * f).addScaledVector(a, u * u);
        pos.setXYZ(j, p.x, p.y, p.z);
        size.array[j] = (0.34 - k * 0.04) * (1 - f * 0.5);
      }
    }
    if (pts.current) pts.current.visible = any;
    pos.needsUpdate = true;
    size.needsUpdate = true;
  });
  return <points ref={pts} args={[geo, mat]} frustumCulled={false} renderOrder={9} visible={false} />;
}

/* --- the pot, going out to whoever the contract pays ------------------------------------------------ */

const COINS_EACH = 4;
const COIN_SECS = 1.15;

function Coins() {
  const n = SEATS * COINS_EACH;
  const { geo, mat } = useMemo(() => {
    const geo = new THREE.CylinderGeometry(0.13, 0.13, 0.03, 18);
    const mat = new THREE.MeshStandardMaterial({ color: 0xd9a441, metalness: 0.85, roughness: 0.32, emissive: 0x3a2405 });
    return { geo, mat };
  }, []);
  const im = useRef<THREE.InstancedMesh>(null);
  const o = useMemo(() => new THREE.Object3D(), []);
  const zero = useMemo(() => new THREE.Matrix4().makeScale(0, 0, 0), []);
  const rest = useMemo(
    () =>
      Array.from({ length: n }, (_, j) => {
        const seat = Math.floor(j / COINS_EACH);
        const k = j % COINS_EACH;
        const [x, z] = around(seat, RING - 1.05);
        const a = seatAngle(seat) + Math.PI / 2;
        const side = (k - (COINS_EACH - 1) / 2) * 0.2;
        return new THREE.Vector3(x + Math.sin(a) * side, 0.02 + (k % 2) * 0.03, z + Math.cos(a) * side);
      }),
    [n],
  );

  useLayoutEffect(() => {
    const m = im.current;
    if (!m) return;
    for (let j = 0; j < n; j++) m.setMatrixAt(j, zero);
    m.instanceMatrix.needsUpdate = true;
  }, [n, zero]);

  useFrame(() => {
    const m = im.current;
    if (!m) return;
    const rt = revealTime();
    const rv = stage.reveal;
    const winners = rt !== null && rv ? rv.winners : [];
    m.visible = winners.length > 0;
    if (!m.visible || rt === null) return;
    for (let j = 0; j < n; j++) m.setMatrixAt(j, zero);
    winners.forEach((seat, w) => {
      if (seat < 0 || seat >= SEATS) return;
      for (let k = 0; k < COINS_EACH; k++) {
        const j = seat * COINS_EACH + k;
        const end = rest[j]!;
        const f = REDUCED ? 1 : clamp01((rt - REVEAL_DONE - 0.5 - w * 0.14 - k * 0.11) / COIN_SECS);
        if (f <= 0) continue;
        // out of the fire, high over the logs, down at the winner's feet
        o.position.set(end.x * f, 2.2 * (1 - f) + end.y * f + Math.sin(Math.PI * f) * 3.2, end.z * f);
        const spin = f < 1 ? f * 14 + j : 0;
        o.rotation.set(f < 1 ? spin : 0, j * 1.7, f < 1 ? spin * 0.6 : 0);
        o.scale.setScalar(f < 1 ? 1.3 : 1);
        o.updateMatrix();
        m.setMatrixAt(j, o.matrix);
      }
    });
    m.instanceMatrix.needsUpdate = true;
  });
  return <instancedMesh ref={im} args={[geo, mat, n]} frustumCulled={false} visible={false} />;
}

/** When the coins for winner `w` (in the reveal's order) land, in reveal seconds: the sound waits on it. */
export const coinLands = (w: number): number => REVEAL_DONE + 0.5 + w * 0.14 + COIN_SECS;

export function Setpieces() {
  return (
    <>
      <RoleCard />
      <Sparks />
      <Coins />
    </>
  );
}

// The bonfire at the heart of the square, and the smoke: the fire's own and every lived-in cottage's.
//
// The fire is the scene's key light. It flickers on three detuned sines so it never repeats in a way
// the eye can catch, flares when a seal lands and when a Moon rises, and burns low and red after the
// last Moon has set. Flames, embers and smoke move entirely in their shaders: the CPU sets a time and
// a few numbers per frame and nothing else.
import { useFrame } from "@react-three/fiber";
import { useLayoutEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { SEATS } from "@howl/shared/rules.ts";
import { COTTAGE, HOME, inSeatFrame, rng } from "./layout.ts";
import { tinted, wind, type Textures } from "./mats.ts";
import { clock, cue, LOW, stage } from "./stage.ts";

/** How hard the fire burns right now: the light, the flames and the embers all read it. */
export const blaze = { power: 1, flare: 0 };

const NOISE = /* glsl */ `
float fh(vec2 p){ return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
float fn(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.0-2.0*f);
  return mix(mix(fh(i), fh(i+vec2(1,0)), f.x), mix(fh(i+vec2(0,1)), fh(i+vec2(1,1)), f.x), f.y); }`;

/* --- flames ----------------------------------------------------------------------------------- */

/** Billboard flames, instanced: the Hollow's camp fires draw with the same two shaders. */
export const FLAME_V = /* glsl */ `
attribute vec2 aFlame; // size, seed
uniform float uTime; uniform float uPower;
varying vec2 vUv; varying float vSeed;
void main() {
  vUv = uv; vSeed = aFlame.y;
  vec3 c = (modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
  vec3 right = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
  float s = aFlame.x * (0.82 + 0.18 * sin(uTime * 6.3 + aFlame.y * 31.0)) * (0.6 + 0.4 * uPower);
  vec3 p = c + right * position.x * s + vec3(0.0, 1.0, 0.0) * (position.y + 0.5) * s * 1.7;
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
}`;
export const FLAME_F = /* glsl */ `
uniform float uTime; uniform float uPower; uniform float uEmber;
varying vec2 vUv; varying float vSeed;
${NOISE}
void main() {
  float t = uTime * 1.7 + vSeed * 13.0;
  float n = fn(vec2(vUv.x * 3.5 + vSeed * 5.0, vUv.y * 2.6 - t * 1.9)) * 0.65 + fn(vec2(vUv.x * 8.0, vUv.y * 6.0 - t * 3.3)) * 0.35;
  float x = vUv.x - 0.5 + (n - 0.5) * 0.22 * vUv.y;
  // a teardrop, wide low and pointed high, eaten away from the top by the noise
  float w = mix(0.36, 0.02, pow(vUv.y, 0.8)) * smoothstep(0.0, 0.12, vUv.y);
  float body = smoothstep(w, w * 0.25, abs(x)) * smoothstep(1.0, 0.35, vUv.y + n * 0.45);
  float heat = body * (1.15 - vUv.y);
  vec3 cool = mix(vec3(0.62, 0.11, 0.04), vec3(0.45, 0.05, 0.03), uEmber);
  vec3 c = mix(cool, vec3(1.0, 0.5, 0.12), smoothstep(0.08, 0.45, heat));
  c = mix(c, vec3(1.0, 0.9, 0.62), smoothstep(0.55, 0.95, heat) * (1.0 - uEmber * 0.7));
  gl_FragColor = vec4(c * body * (0.9 + uPower * 0.8), 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

function Flames() {
  const n = 14;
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
  const geo = useMemo(() => {
    const g = new THREE.PlaneGeometry(1, 1);
    const r = rng(3);
    const a = new Float32Array(n * 2);
    for (let i = 0; i < n; i++) a.set([i < 4 ? 1.55 - i * 0.15 : 0.6 + r() * 0.7, r()], i * 2);
    g.setAttribute("aFlame", new THREE.InstancedBufferAttribute(a, 2));
    return g;
  }, []);
  const mesh = useRef<THREE.InstancedMesh>(null);
  useLayoutEffect(() => {
    const m = mesh.current;
    if (!m) return;
    const r = rng(5);
    const o = new THREE.Object3D();
    for (let i = 0; i < n; i++) {
      const a = r() * Math.PI * 2;
      const d = i < 4 ? r() * 0.25 : 0.25 + r() * 0.6;
      o.position.set(Math.sin(a) * d, 0.25 + r() * 0.15, Math.cos(a) * d);
      o.updateMatrix();
      m.setMatrixAt(i, o.matrix);
    }
    m.instanceMatrix.needsUpdate = true;
  }, []);
  useFrame(() => {
    mat.uniforms.uPower!.value = blaze.power + blaze.flare;
    mat.uniforms.uEmber!.value = stage.mode === "reveal" ? 0.6 : 0;
  });
  return <instancedMesh ref={mesh} args={[geo, mat, n]} frustumCulled={false} renderOrder={5} />;
}

/* --- embers ----------------------------------------------------------------------------------- */

const EMBER_V = /* glsl */ `
attribute vec3 aSeed;
uniform float uTime; uniform float uPower; uniform vec2 uWindDir; uniform float uGust;
varying float vLife;
void main() {
  float life = fract(uTime * (0.16 + aSeed.y * 0.22) + aSeed.x);
  vLife = life;
  vec3 p = position;
  float rise = life * (3.5 + aSeed.z * 4.5) * (0.6 + 0.4 * uPower);
  p.y += rise;
  float sw = uTime * (1.2 + aSeed.z) + aSeed.x * 40.0;
  p.x += sin(sw) * 0.35 * life + uWindDir.x * uGust * life * life * 2.2;
  p.z += cos(sw * 0.8) * 0.35 * life + uWindDir.y * uGust * life * life * 2.2;
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * mv;
  gl_PointSize = (0.8 + aSeed.y * 1.6) * (42.0 / -mv.z) * (1.0 - life * 0.6);
}`;
const EMBER_F = /* glsl */ `
varying float vLife;
void main() {
  float d = length(gl_PointCoord - 0.5);
  float a = smoothstep(0.5, 0.1, d) * smoothstep(1.0, 0.55, vLife) * smoothstep(0.0, 0.05, vLife);
  vec3 c = mix(vec3(1.0, 0.82, 0.45), vec3(0.95, 0.25, 0.06), smoothstep(0.1, 0.7, vLife));
  gl_FragColor = vec4(c * a * 1.8, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

function Embers() {
  const n = LOW ? 70 : 160;
  const geo = useMemo(() => {
    const r = rng(9);
    const pos = new Float32Array(n * 3);
    const seed = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      const a = r() * Math.PI * 2;
      const d = r() * 0.8;
      pos.set([Math.sin(a) * d, 0.4 + r() * 0.4, Math.cos(a) * d], i * 3);
      seed.set([r(), r(), r()], i * 3);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    g.setAttribute("aSeed", new THREE.BufferAttribute(seed, 3));
    return g;
  }, [n]);
  const mat = useMemo(
    () =>
      new THREE.ShaderMaterial({
        vertexShader: EMBER_V,
        fragmentShader: EMBER_F,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        uniforms: { uTime: wind.time, uPower: { value: 1 }, uWindDir: wind.dir, uGust: wind.gust },
      }),
    [],
  );
  useFrame(() => {
    mat.uniforms.uPower!.value = blaze.power + blaze.flare;
  });
  return <points geometry={geo} material={mat} frustumCulled={false} renderOrder={6} />;
}

/* --- the hearth: stones and logs, one mesh ---------------------------------------------------- */

/** Stones and logs, merged: the square's hearth, and (scaled down) every camp fire in the Hollow. */
export function hearthGeometry(): THREE.BufferGeometry {
  const r = rng(17);
  const parts: THREE.BufferGeometry[] = [];
  // a ring of fieldstones
  for (let i = 0; i < 16; i++) {
    const a = (i / 16) * Math.PI * 2 + r() * 0.1;
    const s = new THREE.DodecahedronGeometry(0.32 + r() * 0.12, 0);
    s.scale(1.2, 0.7 + r() * 0.3, 1);
    s.rotateY(a + r());
    s.translate(Math.sin(a) * 1.55, 0.12, Math.cos(a) * 1.55);
    tinted(s, r() < 0.5 ? 0x77736d : 0x5f5c57, 0.55);
    parts.push(s.index ? s.toNonIndexed() : s); // a polyhedron is already non-indexed
  }
  // logs leaned into a cone, charred toward the middle
  for (let i = 0; i < 7; i++) {
    const a = (i / 7) * Math.PI * 2 + r() * 0.3;
    const l = new THREE.CylinderGeometry(0.11, 0.14, 1.9, 7, 1);
    l.rotateX(0.95 + r() * 0.15);
    l.translate(0, 0.45, 0.55);
    l.rotateY(a);
    tinted(l, 0x3b2c22, 0.75);
    parts.push(l.index ? l.toNonIndexed() : l);
  }
  const g = mergeGeometries(parts);
  g.computeVertexNormals();
  return g;
}

/** The hearth's material: one program for the square's and the Hollow's. */
export const hearthMaterial = (tex: Textures): THREE.MeshStandardMaterial =>
  new THREE.MeshStandardMaterial({ map: tex.bark, vertexColors: true, roughness: 1, flatShading: true });

function Hearth({ tex }: { tex: Textures }) {
  const geo = useMemo(hearthGeometry, []);
  const mat = useMemo(() => hearthMaterial(tex), [tex]);
  return <mesh geometry={geo} material={mat} />;
}

/* --- the glow on the ground ------------------------------------------------------------------- */

export const GLOW_V = "varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }";
export const GLOW_F = /* glsl */ `
uniform float uPower;
varying vec2 vUv;
void main() {
  float r = length(vUv - 0.5) * 2.0;
  float a = pow(max(0.0, 1.0 - r), 2.2);
  gl_FragColor = vec4(vec3(1.0, 0.45, 0.14) * a * 0.42 * uPower, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

function Glow() {
  const mat = useMemo(
    () =>
      new THREE.ShaderMaterial({
        vertexShader: GLOW_V,
        fragmentShader: GLOW_F,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        uniforms: { uPower: { value: 1 } },
      }),
    [],
  );
  useFrame(() => {
    mat.uniforms.uPower!.value = flicker(wind.time.value) * (blaze.power + blaze.flare * 0.6);
  });
  return (
    <mesh material={mat} rotation-x={-Math.PI / 2} position-y={0.03} renderOrder={2}>
      <planeGeometry args={[16, 16]} />
    </mesh>
  );
}

export const flicker = (t: number): number => 0.82 + Math.sin(t * 2.3) * 0.07 + Math.sin(t * 5.7 + 1.1) * 0.06 + Math.sin(t * 17.3) * 0.04;

/** The fire's light: the key light of the whole square. */
function FireLight() {
  const light = useRef<THREE.PointLight>(null);
  useFrame((_, dt) => {
    const t = clock();
    // flares: a seal anywhere, a rising Moon
    let flare = 0;
    for (let i = 0; i < SEATS; i++) flare = Math.max(flare, Math.exp(-(t - (cue.seal[i] ?? -1e9)) * 2.2) * 0.45);
    flare = Math.max(flare, Math.exp(-(t - cue.moon) * 0.7) * 0.6);
    blaze.flare += (flare - blaze.flare) * Math.min(1, dt * 8);
    const want = stage.mode === "reveal" ? 0.65 : 1;
    blaze.power += (want - blaze.power) * Math.min(1, dt * 0.8);
    const l = light.current;
    if (l) l.intensity = 40 * flicker(wind.time.value) * (blaze.power + blaze.flare);
  });
  return <pointLight ref={light} position={[0, 1.5, 0]} color={0xff9448} intensity={40} decay={1.2} distance={0} />;
}

/* --- smoke ------------------------------------------------------------------------------------ */

const SMOKE_V = /* glsl */ `
attribute vec3 aPuff;  // phase, size, seed
attribute vec4 aSrc;   // where it rises from, and how much
uniform float uTime; uniform vec2 uWindDir; uniform float uGust;
varying vec2 vUv; varying float vA; varying float vLife; varying float vSeed;
#include <fog_pars_vertex>
void main() {
  vUv = uv; vSeed = aPuff.z;
  float life = fract(uTime * (0.055 + aPuff.z * 0.03) + aPuff.x);
  vLife = life;
  vec3 c = aSrc.xyz;
  c.y += life * 9.0;
  float drift = life * life * (5.0 + uGust * 7.0);
  c.x += uWindDir.x * drift + sin(uTime * 0.4 + aPuff.z * 20.0) * 0.5 * life;
  c.z += uWindDir.y * drift + cos(uTime * 0.33 + aPuff.z * 17.0) * 0.5 * life;
  float s = aPuff.y * (0.5 + life * 2.4);
  vec4 mv = modelViewMatrix * vec4(c, 1.0);
  float ang = aPuff.z * 6.28 + uTime * 0.1 * (aPuff.z - 0.5);
  vec2 q = position.xy * s;
  q = mat2(cos(ang), -sin(ang), sin(ang), cos(ang)) * q;
  mv.xy += q;
  gl_Position = projectionMatrix * mv;
  vA = aSrc.w * smoothstep(0.0, 0.12, life) * smoothstep(1.0, 0.45, life);
  vec4 mvPosition = mv;
  #include <fog_vertex>
}`;
const SMOKE_F = /* glsl */ `
uniform vec3 uTint;
varying vec2 vUv; varying float vA; varying float vLife; varying float vSeed;
#include <fog_pars_fragment>
${NOISE}
void main() {
  vec2 q = vUv - 0.5;
  float n = fn(vUv * 4.0 + vSeed * 9.0) * 0.6 + fn(vUv * 9.0 - vSeed * 3.0) * 0.4;
  float a = smoothstep(0.5, 0.05, length(q) + (n - 0.5) * 0.3) * vA * 0.32;
  vec3 c = mix(vec3(0.5, 0.36, 0.28), uTint, smoothstep(0.0, 0.3, vLife));
  gl_FragColor = vec4(c, a);
  #include <fog_fragment>
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

const FIRE_PUFFS = 18;
const CHIMNEY_PUFFS = LOW ? 4 : 7;

function Smoke() {
  const n = FIRE_PUFFS + SEATS * CHIMNEY_PUFFS;
  const src = useMemo(() => new THREE.InstancedBufferAttribute(new Float32Array(n * 4), 4), [n]);
  const geo = useMemo(() => {
    const g = new THREE.PlaneGeometry(1, 1);
    const r = rng(29);
    const puff = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      const fire = i < FIRE_PUFFS;
      const k = fire ? i / FIRE_PUFFS : ((i - FIRE_PUFFS) % CHIMNEY_PUFFS) / CHIMNEY_PUFFS;
      puff.set([k + r() * 0.05, fire ? 1.6 + r() * 0.8 : 0.9 + r() * 0.5, r()], i * 3);
      if (fire) src.array.set([(r() - 0.5) * 0.5, 1.8, (r() - 0.5) * 0.5, 0.9], i * 4);
      else {
        const seat = Math.floor((i - FIRE_PUFFS) / CHIMNEY_PUFFS);
        const [x, y, z] = inSeatFrame(seat, HOME, COTTAGE.chimney.x, COTTAGE.chimney.y, COTTAGE.chimney.z);
        src.array.set([x, y, z, 0], i * 4);
      }
    }
    g.setAttribute("aPuff", new THREE.InstancedBufferAttribute(puff, 3));
    g.setAttribute("aSrc", src);
    return g;
  }, [n, src]);
  const mat = useMemo(() => {
    const m =
      new THREE.ShaderMaterial({
        vertexShader: SMOKE_V,
        fragmentShader: SMOKE_F,
        transparent: true,
        depthWrite: false,
        fog: true,
        uniforms: THREE.UniformsUtils.merge([
          THREE.UniformsLib.fog,
          { uTime: { value: 0 }, uWindDir: { value: null }, uGust: { value: 0 }, uTint: { value: new THREE.Color(0x59606e) } },
        ]),
      });
    // merge() copies values; the wind direction has to be the shared one
    m.uniforms.uWindDir = wind.dir;
    return m;
  }, []);
  // a cottage smokes while its seat is taken
  const on = useRef(new Float32Array(SEATS));
  useFrame((_, dt) => {
    mat.uniforms.uTime!.value = wind.time.value;
    mat.uniforms.uGust!.value = wind.gust.value;
    const k = Math.min(1, dt * 0.6);
    let dirty = false;
    for (let s = 0; s < SEATS; s++) {
      const want = stage.seats[s]?.taken ? 0.85 : 0;
      const was = on.current[s] as number;
      if (Math.abs(want - was) < 0.002) continue;
      const v = was + (want - was) * k;
      on.current[s] = v;
      for (let j = 0; j < CHIMNEY_PUFFS; j++) src.array[(FIRE_PUFFS + s * CHIMNEY_PUFFS + j) * 4 + 3] = v;
      dirty = true;
    }
    if (dirty) src.needsUpdate = true;
  });
  // The fog uniforms are copied from the scene by three.js because `fog: true`.
  return <instancedMesh args={[geo, mat, n]} frustumCulled={false} renderOrder={8} />;
}

export function Bonfire({ tex }: { tex: Textures }) {
  return (
    <>
      <Hearth tex={tex} />
      <Glow />
      <Flames />
      <Embers />
      <FireLight />
      <Smoke />
    </>
  );
}

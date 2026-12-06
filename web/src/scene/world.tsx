// The night around the square: sky, stars, the Moon, fog, the ground's bowl, the pines, the grass.
//
// The three Moons are the clock the players already know from the panels. Before Moon 1 there is no
// moon, only stars. Moon I rises low and pale gold, Moon II stands high and silver, Moon III is the
// blood moon, and once the last has set the sky goes to the colour it was before the deal.
import { useFrame, useThree } from "@react-three/fiber";
import { useLayoutEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { FLAT, groundY, HOME, RIM, rng } from "./layout.ts";
import { albedo, breakup, grain, swaying, tinted, wind, type Textures } from "./mats.ts";
import { clock, cue, LOW, REDUCED, stage, type Place } from "./stage.ts";
import { bare } from "./hollow/layout.ts";

/* --- the look of each Moon -------------------------------------------------------------------- */

interface Sky {
  zenith: THREE.Color;
  horizon: THREE.Color;
  fog: number;
  /** Moon colour, disc brightness, altitude in degrees, azimuth in degrees (0 = +z) */
  moon: THREE.Color;
  bright: number;
  alt: number;
  az: number;
  /** Moonlight on the ground */
  light: number;
  /** Light that doesn't wait for a Moon: the last of the day, in the Hollow. */
  lift: number;
}
const sky = (z: number, h: number, fog: number, moon: number, bright: number, alt: number, az: number, light: number, lift = 0): Sky => ({
  zenith: new THREE.Color(z),
  horizon: new THREE.Color(h),
  fog,
  moon: new THREE.Color(moon),
  bright,
  alt,
  az,
  light,
  lift,
});
/** Index by moon: 0 before Moon 1, 1..3 the Moons, 4 after. The lobby uses 0. */
const SKIES: readonly Sky[] = [
  sky(0x03050b, 0x121a2b, 0.0105, 0x9fb4e0, 0.0, -12, 200, 0.18),
  sky(0x040711, 0x1a2134, 0.0115, 0xf1dcae, 0.95, 13, 205, 0.32),
  sky(0x050a17, 0x1d2840, 0.0125, 0xe4ecff, 1.25, 52, 180, 0.48),
  sky(0x0b0506, 0x2c1112, 0.0165, 0xff5338, 1.1, 30, 160, 0.34),
  sky(0x03050b, 0x141a28, 0.012, 0x9fb4e0, 0.0, -14, 140, 0.2),
];
/** The Hollow, where you walk between games, stands at dusk: the blue hour before a game's night,
 *  light enough to tell a face across the clearing and a fire ring from the far side. No Moon yet;
 *  the light comes from the sky itself, so the clock the Moons keep starts at the table. */
const HOLLOW: Sky = sky(0x13244a, 0x4a5d86, 0.005, 0x9fb4e0, 0.0, -12, 200, 0.5, 1.3);
const skyFor = (): Sky => {
  if (stage.place === "hollow") return HOLLOW;
  if (stage.mode === "lobby" || stage.mode === "filling") return SKIES[0] as Sky;
  if (stage.mode === "reveal") return SKIES[4] as Sky;
  return SKIES[Math.min(4, Math.max(0, stage.moon))] as Sky;
};

/** The sky as it is right now, eased from wherever it was. The frame loop reads this. */
export const now = {
  // the page opens in the Hollow, so start there rather than fading up from the Square's night
  zenith: HOLLOW.zenith.clone(),
  horizon: HOLLOW.horizon.clone(),
  fog: HOLLOW.fog,
  moon: HOLLOW.moon.clone(),
  bright: HOLLOW.bright,
  alt: HOLLOW.alt,
  az: HOLLOW.az,
  light: HOLLOW.light,
  lift: HOLLOW.lift,
  /** Unit vector toward the Moon, for the light and the camera's moonrise. */
  dir: new THREE.Vector3(0, -0.2, -1),
};

/* --- sky dome, stars and the Moon --------------------------------------------------------------- */

const SKY_V = /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = normalize(position);
  vec4 p = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  gl_Position = p.xyww;
}`;
const SKY_F = /* glsl */ `
uniform vec3 uZenith; uniform vec3 uHorizon; uniform vec3 uMoonDir; uniform vec3 uMoon; uniform float uBright;
varying vec3 vDir;
void main() {
  vec3 d = normalize(vDir);
  float h = clamp(d.y, -0.2, 1.0);
  vec3 c = mix(uHorizon, uZenith, pow(smoothstep(-0.05, 0.75, h), 0.7));
  // the glow around the Moon, wide and faint
  float m = max(dot(d, uMoonDir), 0.0);
  c += uMoon * (pow(m, 18.0) * 0.16 + pow(m, 90.0) * 0.22) * uBright;
  // ground haze just above the trees
  c = mix(c, uHorizon * 1.15, smoothstep(0.12, -0.02, d.y) * 0.6);
  gl_FragColor = vec4(c, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

const STAR_V = /* glsl */ `
attribute float aSeed;
uniform float uTime; uniform float uFade;
varying float vA;
void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vec4 p = projectionMatrix * mv;
  gl_Position = p.xyww;
  float tw = 0.65 + 0.35 * sin(uTime * (0.6 + aSeed * 2.3) + aSeed * 40.0);
  float up = smoothstep(0.02, 0.25, normalize(position).y);
  vA = tw * up * uFade * (0.35 + aSeed * 0.65);
  gl_PointSize = 1.0 + aSeed * 1.8;
}`;
const STAR_F = /* glsl */ `
varying float vA;
void main() {
  vec2 q = gl_PointCoord - 0.5;
  float a = smoothstep(0.5, 0.0, length(q));
  gl_FragColor = vec4(vec3(0.86, 0.9, 1.0) * vA * a, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

const MOON_V = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  vec4 p = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  gl_Position = p.xyww;
}`;
const MOON_F = /* glsl */ `
uniform vec3 uMoon; uniform float uBright; uniform float uRed;
varying vec2 vUv;
float h(vec2 p){ return fract(sin(dot(p, vec2(41.3, 289.1))) * 43758.5453); }
float n(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.0-2.0*f);
  return mix(mix(h(i), h(i+vec2(1,0)), f.x), mix(h(i+vec2(0,1)), h(i+vec2(1,1)), f.x), f.y); }
void main() {
  vec2 q = (vUv - 0.5) * 2.0;
  float r = length(q);
  float disc = smoothstep(0.42, 0.4, r);
  // maria: the dark seas, and a few craters
  float sea = n(q * 3.1 + 7.0) * 0.6 + n(q * 7.3) * 0.3 + n(q * 17.0) * 0.1;
  float shade = mix(1.0, 0.72, smoothstep(0.45, 0.7, sea));
  float limb = 1.0 - pow(r / 0.4, 4.0) * 0.25;
  vec3 c = uMoon * shade * limb * 1.6;
  // blood moon: darker in the middle, burning at the rim
  c = mix(c, uMoon * (0.55 + 0.6 * smoothstep(0.1, 0.4, r)) * shade, uRed);
  float halo = smoothstep(1.0, 0.4, r) * 0.35 + smoothstep(0.6, 0.4, r) * 0.25;
  vec3 col = c * disc + uMoon * halo * (1.0 - disc) * 0.55;
  float a = (disc + halo * (1.0 - disc)) * uBright;
  gl_FragColor = vec4(col * uBright, a);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

function Heavens() {
  const domeMat = useMemo(
    () =>
      new THREE.ShaderMaterial({
        vertexShader: SKY_V,
        fragmentShader: SKY_F,
        side: THREE.BackSide,
        depthWrite: false,
        uniforms: {
          uZenith: { value: now.zenith },
          uHorizon: { value: now.horizon },
          uMoonDir: { value: now.dir },
          uMoon: { value: now.moon },
          uBright: { value: 0 },
        },
      }),
    [],
  );
  const starMat = useMemo(
    () =>
      new THREE.ShaderMaterial({
        vertexShader: STAR_V,
        fragmentShader: STAR_F,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        uniforms: { uTime: wind.time, uFade: { value: 1 } },
      }),
    [],
  );
  const stars = useMemo(() => {
    const n = LOW ? 900 : 2200;
    const r = rng(7);
    const pos = new Float32Array(n * 3);
    const seed = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const u = r() * Math.PI * 2;
      const y = 0.03 + Math.pow(r(), 0.8) * 0.97;
      const s = Math.sqrt(1 - y * y);
      pos.set([Math.cos(u) * s * 380, y * 380, Math.sin(u) * s * 380], i * 3);
      seed[i] = r();
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    g.setAttribute("aSeed", new THREE.BufferAttribute(seed, 1));
    return g;
  }, []);
  const moonMat = useMemo(
    () =>
      new THREE.ShaderMaterial({
        vertexShader: MOON_V,
        fragmentShader: MOON_F,
        transparent: true,
        depthWrite: false,
        blending: THREE.NormalBlending,
        uniforms: { uMoon: { value: now.moon }, uBright: { value: 0 }, uRed: { value: 0 } },
      }),
    [],
  );
  const dome = useRef<THREE.Mesh>(null);
  const moon = useRef<THREE.Mesh>(null);
  const starPts = useRef<THREE.Points>(null);
  const camera = useThree((s) => s.camera);

  useFrame(() => {
    // Everything in the sky follows the camera, so it's always infinitely far.
    dome.current?.position.copy(camera.position);
    starPts.current?.position.copy(camera.position);
    const m = moon.current;
    if (m) {
      m.position.copy(camera.position).addScaledVector(now.dir, 360);
      m.lookAt(camera.position);
      m.visible = now.bright > 0.01 && now.dir.y > -0.08;
    }
    domeMat.uniforms.uBright!.value = now.bright;
    moonMat.uniforms.uBright!.value = Math.min(1, now.bright) * THREE.MathUtils.smoothstep(now.dir.y, -0.06, 0.05);
    moonMat.uniforms.uRed!.value = THREE.MathUtils.clamp((now.moon.r - now.moon.b) * 1.6, 0, 1);
    starMat.uniforms.uFade!.value = 1 - Math.min(0.55, now.bright * 0.35 + now.lift * 0.3);
  });

  return (
    <>
      <mesh ref={dome} material={domeMat} renderOrder={-10} frustumCulled={false}>
        <sphereGeometry args={[400, 32, 16]} />
      </mesh>
      <points ref={starPts} geometry={stars} material={starMat} renderOrder={-9} frustumCulled={false} />
      <mesh ref={moon} material={moonMat} renderOrder={-8} frustumCulled={false}>
        <planeGeometry args={[46, 46]} />
      </mesh>
    </>
  );
}

/* --- light and fog ---------------------------------------------------------------------------- */

const MOONLIGHT = new THREE.Color(0x9fb4e0);
/** The night sky as light: a blue you can see by, whatever the zenith looks like. The zenith itself is
 *  close to black, so lighting by it left everything outside the firelight a silhouette. */
const NIGHT = new THREE.Color(0x5a6e9a);
/** Where the light comes from when no Moon is up: the stars, high and behind the owl tree. */
const STARLIGHT = new THREE.Vector3(-0.3, 0.6, -0.7).normalize();
/** The Hollow's dusk falls from the open sky overhead, a little toward the way you walk in, so a
 *  figure you follow isn't a silhouette. */
const DUSK = new THREE.Vector3(0.25, 0.85, 0.45).normalize();
const lightDir = new THREE.Vector3();

function Lights() {
  const moonLight = useRef<THREE.DirectionalLight>(null);
  const hemi = useRef<THREE.HemisphereLight>(null);
  const scene = useThree((s) => s.scene);
  const fog = useMemo(() => new THREE.FogExp2(now.horizon.getHex(), now.fog), []);
  useLayoutEffect(() => {
    scene.fog = fog;
    scene.background = null;
    return () => {
      scene.fog = null;
    };
  }, [scene, fog]);

  useFrame((_, dt) => {
    const want = skyFor();
    // A Moon rising while you watch climbs from the treeline; otherwise the sky eases over.
    const k = 1 - Math.exp(-dt * (REDUCED ? 6 : 0.9));
    now.zenith.lerp(want.zenith, k);
    now.horizon.lerp(want.horizon, k);
    now.moon.lerp(want.moon, k);
    now.fog += (want.fog - now.fog) * k;
    now.light += (want.light - now.light) * k;
    now.bright += (want.bright - now.bright) * k;
    now.lift += (want.lift - now.lift) * k;
    const rising = clock() - cue.moon < 9 && !REDUCED;
    const ka = 1 - Math.exp(-dt * (rising ? 0.45 : 1.2));
    now.alt += (want.alt - now.alt) * ka;
    let daz = want.az - now.az;
    daz = ((daz + 540) % 360) - 180;
    now.az += daz * ka;
    const alt = THREE.MathUtils.degToRad(now.alt);
    const az = THREE.MathUtils.degToRad(now.az);
    now.dir.set(Math.sin(az) * Math.cos(alt), Math.sin(alt), Math.cos(az) * Math.cos(alt)).normalize();

    fog.color.copy(now.horizon).multiplyScalar(0.9);
    fog.density = now.fog;
    const l = moonLight.current;
    if (l) {
      l.color.copy(now.moon).lerp(MOONLIGHT, 0.55);
      l.intensity = now.light * 1.6 * THREE.MathUtils.smoothstep(now.dir.y, -0.1, 0.15) + 0.55 + now.lift;
      const d = now.dir.y > 0.05 ? now.dir : lightDir.copy(STARLIGHT).lerp(DUSK, Math.min(1, now.lift)).normalize();
      l.position.copy(d).multiplyScalar(60);
    }
    const h = hemi.current;
    if (h) {
      h.color.copy(NIGHT).lerp(now.moon, 0.2);
      h.intensity = 1.5 + now.light * 0.8 + now.lift * 0.9;
    }
  });

  return (
    <>
      <directionalLight ref={moonLight} position={[-20, 40, -30]} intensity={0.4} />
      <hemisphereLight ref={hemi} args={[0x5a6e9a, 0x1a1410, 1.5]} />
    </>
  );
}

/* --- the ground ------------------------------------------------------------------------------- */

function Ground({ tex }: { tex: Textures }) {
  const geo = useMemo(() => {
    const seg = LOW ? 90 : 140;
    const g = new THREE.PlaneGeometry(300, 300, seg, seg);
    g.rotateX(-Math.PI / 2);
    const pos = g.getAttribute("position") as THREE.BufferAttribute;
    const col = new Float32Array(pos.count * 3);
    const moss = new THREE.Color(0x4d5a41);
    const earth = new THREE.Color(0x6b5a48);
    const ash = new THREE.Color(0x2b2420);
    const c = new THREE.Color();
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const z = pos.getZ(i);
      pos.setY(i, groundY(x, z));
      const r = Math.hypot(x, z);
      // trodden earth around the fire, ash at its heart, moss out under the trees
      c.copy(moss).lerp(earth, 1 - THREE.MathUtils.smoothstep(r, 8, 30));
      c.lerp(ash, 1 - THREE.MathUtils.smoothstep(r, 1.2, 3.2));
      const v = 0.85 + Math.sin(x * 0.7 + Math.sin(z * 0.4)) * 0.08;
      col.set([c.r * v, c.g * v, c.b * v], i * 3);
    }
    g.setAttribute("color", new THREE.BufferAttribute(col, 3));
    g.computeVertexNormals();
    return g;
  }, []);
  const mat = useMemo(() => {
    const t = tex.ground.clone();
    t.repeat.set(46, 46);
    t.needsUpdate = true;
    return grain(breakup(new THREE.MeshStandardMaterial({ map: t, color: albedo("ground"), vertexColors: true, roughness: 1, metalness: 0 }), 9, 0.55), 0.4);
  }, [tex]);
  return <mesh geometry={geo} material={mat} receiveShadow={false} />;
}

/* --- pines ------------------------------------------------------------------------------------ */

/** One ragged tier of branches: an open cone whose rim droops and tears. */
function tier(r: number, h: number, y: number, seed: number): THREE.BufferGeometry {
  const g = new THREE.ConeGeometry(r, h, 11, 2, true);
  const pos = g.getAttribute("position") as THREE.BufferAttribute;
  const rand = rng(seed);
  const jag = Array.from({ length: 12 }, () => 0.75 + rand() * 0.45);
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const z = pos.getZ(i);
    const py = pos.getY(i);
    const a = Math.atan2(z, x);
    const k = Math.round(((a + Math.PI) / (Math.PI * 2)) * 11) % 11;
    const rim = py < -h * 0.45 ? (jag[k] as number) : 1;
    pos.setXYZ(i, x * rim, py - (1 - rim) * 0.6 + y, z * rim);
  }
  g.computeVertexNormals();
  return g;
}

function pineGeometry(): THREE.BufferGeometry {
  const trunk = new THREE.CylinderGeometry(0.16, 0.32, 3.2, 6, 1, true);
  trunk.translate(0, 1.6, 0);
  tinted(trunk, 0x4a3a2e, 0.4);
  const needles = mergeGeometries([tier(2.6, 3.4, 3.0, 1), tier(2.1, 3.0, 4.6, 2), tier(1.6, 2.6, 6.0, 3), tier(1.0, 2.2, 7.3, 4)]);
  tinted(needles, 0x2e4433, 0.55, 8.4);
  const g = mergeGeometries([trunk, needles], true);
  return g;
}

function Pines({ tex }: { tex: Textures }) {
  const geo = useMemo(pineGeometry, []);
  const mats = useMemo(() => {
    const bark = tex.bark.clone();
    bark.repeat.set(1, 3);
    bark.needsUpdate = true;
    const trunk = swaying(new THREE.MeshStandardMaterial({ map: bark, color: albedo("bark"), vertexColors: true, roughness: 1 }), 9, 0.35);
    const needles = swaying(
      new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, side: THREE.DoubleSide, flatShading: true }),
      9,
      0.35,
    );
    return [trunk, needles];
  }, [tex]);
  const count = LOW ? 650 : 1500;
  const mesh = useRef<THREE.InstancedMesh>(null);
  useLayoutEffect(() => {
    {
      const m = mesh.current;
      if (!m) return;
      const r = rng(11);
      const o = new THREE.Object3D();
      const tint = new THREE.Color();
      let n = 0;
      let guard = 0;
      while (n < count && guard++ < count * 8) {
        // Mostly the bowl's slopes, a few stragglers between the cottages.
        const ring = r() < 0.08 ? HOME + 5 + r() * 9 : FLAT + 6 + Math.pow(r(), 0.75) * (RIM - FLAT + 18);
        const a = r() * Math.PI * 2;
        const x = Math.sin(a) * ring;
        const z = Math.cos(a) * ring;
        if (ring < FLAT + 6) {
          // keep the doors clear: no tree within 6 m of a cottage
          const step = (Math.PI * 2) / 15;
          const off = Math.abs(((a % step) + step) % step - step / 2);
          if (off > step / 2 - 0.2) continue;
        }
        const s = 0.75 + r() * 0.9 + (ring > 80 ? 0.35 : 0);
        o.position.set(x, groundY(x, z) - 0.2, z);
        o.rotation.set((r() - 0.5) * 0.08, r() * Math.PI * 2, (r() - 0.5) * 0.08);
        o.scale.set(s * (0.85 + r() * 0.3), s * (0.9 + r() * 0.35), s * (0.85 + r() * 0.3));
        o.updateMatrix();
        m.setMatrixAt(n, o.matrix);
        const d = 0.7 + r() * 0.5;
        tint.setRGB(d * (0.9 + r() * 0.15), d, d * (0.92 + r() * 0.12));
        m.setColorAt(n, tint);
        n++;
      }
      m.count = n;
      m.instanceMatrix.needsUpdate = true;
      if (m.instanceColor) m.instanceColor.needsUpdate = true;
      m.computeBoundingSphere();
    }
  }, [count, geo, mats]);
  return <instancedMesh ref={mesh} args={[geo, mats, count]} frustumCulled={false} />;
}

/* --- grass (desktop) ---------------------------------------------------------------------------- */

function Grass({ place }: { place: Place }) {
  const geo = useMemo(() => {
    // a clump: five blades leaning out from one root
    const blades: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 5; i++) {
      const b = new THREE.PlaneGeometry(0.07, 0.55, 1, 3);
      b.translate(0, 0.27, 0);
      const pos = b.getAttribute("position") as THREE.BufferAttribute;
      for (let j = 0; j < pos.count; j++) {
        const y = pos.getY(j);
        pos.setX(j, pos.getX(j) * (1 - y / 0.6));
        pos.setZ(j, (y * y) * 0.35);
      }
      b.rotateY((i / 5) * Math.PI * 2 + i);
      b.rotateZ((i - 2) * 0.12);
      blades.push(b);
    }
    const g = mergeGeometries(blades);
    tinted(g, 0x5c6b45, 0.7);
    return g;
  }, []);
  const mat = useMemo(
    () => swaying(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, side: THREE.DoubleSide }), 0.6, 0.18),
    [],
  );
  const count = 1400;
  const mesh = useRef<THREE.InstancedMesh>(null);
  useLayoutEffect(() => {
    {
      const m = mesh.current;
      if (!m) return;
      const r = rng(23);
      const o = new THREE.Object3D();
      let n = 0;
      while (n < count) {
        const a = r() * Math.PI * 2;
        const d = place === "square" ? 13 + Math.pow(r(), 0.6) * 42 : 3 + Math.pow(r(), 0.75) * 52;
        const x = Math.sin(a) * d;
        const z = Math.cos(a) * d;
        const rot = r() * 6.28;
        const s = 0.6 + r() * 0.9;
        const sy = 0.7 + r() * 0.6;
        // the same draws either way, so a clump's look doesn't depend on whether its spot is bare
        if (place === "hollow" && bare(x, z)) continue;
        o.position.set(x, groundY(x, z), z);
        o.rotation.set(0, rot, 0);
        o.scale.set(s, s * sy, s);
        o.updateMatrix();
        m.setMatrixAt(n++, o.matrix);
      }
      m.instanceMatrix.needsUpdate = true;
      m.computeBoundingSphere();
    }
  }, [geo, mat, place]);
  return <instancedMesh ref={mesh} args={[geo, mat, count]} frustumCulled={false} />;
}

export function World({ tex, place }: { tex: Textures; place: Place }) {
  return (
    <>
      <Heavens />
      <Lights />
      <Ground tex={tex} />
      <Pines tex={tex} />
      {!LOW && <Grass place={place} />}
    </>
  );
}

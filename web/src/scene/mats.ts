// Textures, the one wind, and the small shader patches the scene's materials share.
//
// Every image the scene uses is loaded here, together, so the loader counts them all and the scene
// appears in one piece. The werewolf has no image of its own: the wolf is built in code from the same
// shapes as everyone else, so nothing fetched can tell anyone a wolf sits at the table.
import { useLoader } from "@react-three/fiber";
import { useMemo } from "react";
import * as THREE from "three";
import { ART } from "../art.ts";
import { LOW } from "./stage.ts";

const URLS = {
  ground: "/art/3d/ground.webp",
  thatch: "/art/3d/thatch.webp",
  bark: "/art/3d/bark.webp",
  planks: "/art/3d/planks.webp",
  burlap: "/art/3d/burlap.webp",
  masks: "/art/3d/masks.webp",
  owlPerch: ART.char.owlPerch,
  owlFly: ART.char.owlFly,
} as const;
type Name = keyof typeof URLS;
const NAMES = Object.keys(URLS) as Name[];
const TILED: readonly Name[] = ["ground", "thatch", "bark", "planks", "burlap"];

export type Textures = Record<Name, THREE.Texture>;

/** What each tiled photo averages, in linear RGB, measured in a browser. The photos are dark (the
 *  ground averages 0.04), so as plain maps they multiplied every tint down to near black and the
 *  square vanished outside the firelight. A textured material divides its photo's average back
 *  out: the tint (vertex or material colour) is then the surface's real albedo, and the photo only
 *  adds its grain. */
const AVG = {
  ground: [0.065, 0.034, 0.022],
  thatch: [0.168, 0.09, 0.042],
  bark: [0.083, 0.04, 0.027],
  planks: [0.183, 0.143, 0.117],
  burlap: [0.31, 0.247, 0.185],
} as const;

/** The material colour under which a photo averages to the tint given (white by default). */
export function albedo(photo: keyof typeof AVG, hex = 0xffffff): THREE.Color {
  const a = AVG[photo];
  const c = new THREE.Color(hex);
  return c.setRGB(c.r / a[0], c.g / a[1], c.b / a[2]);
}

/** Suspends until every texture is in. The same object every render, so the materials built from it
 *  (and the instanced meshes built from those) are made once, not on every render. */
export function useTextures(): Textures {
  const list = useLoader(THREE.TextureLoader, NAMES.map((n) => URLS[n]));
  return useMemo(() => texturesFrom(list), [list]);
}

function texturesFrom(list: THREE.Texture[]): Textures {
  const out = {} as Textures;
  NAMES.forEach((n, i) => {
    const t = list[i] as THREE.Texture;
    if (!t.userData.howl) {
      t.userData.howl = true;
      t.colorSpace = THREE.SRGBColorSpace;
      t.anisotropy = LOW ? 2 : 8;
      if (TILED.includes(n)) t.wrapS = t.wrapT = THREE.RepeatWrapping;
      else t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
      t.needsUpdate = true;
    }
    out[n] = t;
  });
  return out;
}

/* --- the wind ------------------------------------------------------------------------------- */

/** One wind for everything that moves in it: pines, grass, cloaks, smoke. */
export const wind = {
  time: { value: 0 },
  gust: { value: 0 },
  dir: { value: new THREE.Vector2(0.82, 0.57) },
};

/** Gusts that build and fall over a few seconds, never quite still. */
export function gustAt(t: number): number {
  const g = Math.sin(t * 0.31) * 0.5 + Math.sin(t * 0.73 + 1.7) * 0.3 + Math.sin(t * 1.9 + 0.4) * 0.12;
  return 0.35 + Math.max(0, g) * 0.65;
}
export function tickWind(t: number): void {
  wind.time.value = t;
  wind.gust.value = gustAt(t);
}

/* --- material patches ----------------------------------------------------------------------- */

type Shader = THREE.WebGLProgramParametersWithUniforms;
type Patch = (s: Shader) => void;

/** Chains a shader patch onto a material, keeping any patch already there. Each patch has a key so
 *  three.js compiles one program per combination, not one per material. */
export function patch<M extends THREE.Material>(m: M, key: string, fn: Patch): M {
  const before = m.onBeforeCompile.bind(m);
  const was = m.customProgramCacheKey.bind(m);
  m.onBeforeCompile = (s, r) => {
    before(s, r);
    fn(s);
  };
  m.customProgramCacheKey = () => `${was()}|${key}`;
  return m;
}

const WIND_UNIFORMS = (s: Shader) => {
  s.uniforms.uWindTime = wind.time;
  s.uniforms.uGust = wind.gust;
  s.uniforms.uWindDir = wind.dir;
};
const WIND_DECL = /* glsl */ `
uniform float uWindTime;
uniform float uGust;
uniform vec2 uWindDir;
`;

/** Instanced things that bend in the wind: the higher a vertex, the further it moves. Each instance
 *  sways on its own phase, read from where it stands. */
export function swaying<M extends THREE.Material>(m: M, height: number, amount: number): M {
  return patch(m, `sway${height}:${amount}`, (s) => {
    WIND_UNIFORMS(s);
    s.vertexShader = s.vertexShader
      .replace("#include <common>", `#include <common>\n${WIND_DECL}`)
      .replace(
        "#include <begin_vertex>",
        /* glsl */ `#include <begin_vertex>
        {
          #ifdef USE_INSTANCING
            vec3 root = instanceMatrix[3].xyz;
          #else
            vec3 root = vec3(0.0);
          #endif
          float k = clamp(position.y / ${height.toFixed(2)}, 0.0, 1.0);
          k *= k;
          float ph = dot(root.xz, vec2(0.13, 0.17));
          float sway = sin(uWindTime * 1.3 + ph) * 0.6 + sin(uWindTime * 2.9 + ph * 1.7) * 0.25;
          float bend = (uGust * 0.8 + sway * 0.35) * ${amount.toFixed(3)} * k;
          transformed.x += uWindDir.x * bend;
          transformed.z += uWindDir.y * bend;
        }`,
      );
  });
}

/** Two-sided cloth whose inside falls into shadow: a hood's depth, a cloak's hem seen from below. */
export function hollow<M extends THREE.Material>(m: M, inside = 0.07): M {
  m.side = THREE.DoubleSide;
  return patch(m, `hollow${inside}`, (s) => {
    s.fragmentShader = s.fragmentShader.replace(
      "#include <dithering_fragment>",
      `#include <dithering_fragment>\n if (!gl_FrontFacing) gl_FragColor.rgb *= ${inside.toFixed(3)};`,
    );
  });
}

/** Keeps only part of a lifted photo's contrast (see albedo): the ground photo's pale stones sit at
 *  seven times its average, and lifted that far they glitter like frost. Wrap it outside breakup()
 *  so the grain is softened before the patches are painted on. */
export function grain<M extends THREE.Material>(m: M, keep: number): M {
  return patch(m, `grain${keep}`, (s) => {
    s.fragmentShader = s.fragmentShader.replace(
      "#include <map_fragment>",
      `#include <map_fragment>
 diffuseColor.rgb = min(mix(vec3(1.0), diffuseColor.rgb, ${keep.toFixed(3)}), vec3(2.0));`,
    );
  });
}

/** Paints a material with darker, cooler patches by world position, so one tiled texture over a
 *  wide surface doesn't repeat visibly. */
export function breakup<M extends THREE.Material>(m: M, scale: number, amount: number): M {
  return patch(m, `breakup${scale}:${amount}`, (s) => {
    s.vertexShader = s.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vWorldB;")
      .replace(
        "#include <worldpos_vertex>",
        /* glsl */ `#include <worldpos_vertex>
        {
          vec4 wpB = vec4(transformed, 1.0);
          #ifdef USE_INSTANCING
            wpB = instanceMatrix * wpB;
          #endif
          vWorldB = (modelMatrix * wpB).xyz;
        }`,
      );
    s.fragmentShader = s.fragmentShader
      .replace(
        "#include <common>",
        /* glsl */ `#include <common>
        varying vec3 vWorldB;
        float hb(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
        float nb(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.0-2.0*f);
          return mix(mix(hb(i), hb(i+vec2(1,0)), f.x), mix(hb(i+vec2(0,1)), hb(i+vec2(1,1)), f.x), f.y); }`,
      )
      .replace(
        "#include <map_fragment>",
        /* glsl */ `#include <map_fragment>
        {
          vec2 q = vWorldB.xz * ${(1 / scale).toFixed(4)};
          float n = nb(q) * 0.6 + nb(q * 2.7) * 0.3 + nb(q * 7.1) * 0.1;
          diffuseColor.rgb *= mix(1.0, 0.55 + n * 0.75, ${amount.toFixed(3)});
        }`,
      );
  });
}

/** Paints vertex colours into a geometry: one colour, darker toward its base. */
export function tinted<G extends THREE.BufferGeometry>(g: G, hex: number, shade = 0.35, top?: number): G {
  const c = new THREE.Color(hex);
  const pos = g.getAttribute("position") as THREE.BufferAttribute;
  g.computeBoundingBox();
  const box = g.boundingBox as THREE.Box3;
  const lo = box.min.y;
  const hi = top ?? box.max.y;
  const col = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    const k = hi > lo ? Math.min(1, Math.max(0, (pos.getY(i) - lo) / (hi - lo))) : 1;
    const f = 1 - shade * (1 - k);
    col[i * 3] = c.r * f;
    col[i * 3 + 1] = c.g * f;
    col[i * 3 + 2] = c.b * f;
  }
  g.setAttribute("color", new THREE.BufferAttribute(col, 3));
  return g;
}

/** Fog for hand-written shaders, the same as three.js's own. */
export const FOG_VERT_DECL = "#include <fog_pars_vertex>";
export const FOG_FRAG_DECL = "#include <fog_pars_fragment>";

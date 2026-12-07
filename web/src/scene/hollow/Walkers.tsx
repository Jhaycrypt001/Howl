// Everyone in the Hollow: you, the others walking it, and whoever already holds a seat at a fire.
//
// The same cloak, hood, mask, hands and boots as the square's fifteen, in the same materials, so the
// two places share their shaders. Here they walk: a stride from the speed, the arms swinging
// against the legs, a lean into a run, a wave and a bow.
//
// The Hollow's own villagers walk among them (villagers.ts): bare-faced, in undyed cloth, no seat
// stamp. A face under the hood instead of a mask is how you tell them from a player at a glance.
//
// Names show only under the pointer or a tap. Someone sitting at a fire you're not looking at is
// counted, not known: the ring shows how many, from the first stump round.
import { useFrame, type ThreeEvent } from "@react-three/fiber";
import { useLayoutEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { SEATS } from "@howl/shared/rules.ts";
import { CLOTH, clothMaterials, cloakGeometry, hoodGeometry, maskGeometry, SHADOW_F, SHADOW_V } from "../figures.tsx";
import type { Textures } from "../mats.ts";
import { chainNow, clock, LOW, patchStage, stage } from "../stage.ts";
import { peers } from "./crowd.ts";
import { MARKS, ringSeat, SEAT_R, SLOTS } from "./layout.ts";
import { seatHeld } from "./Rings.tsx";
import { stepVillagers, villagers, VILLAGERS, VILLAGERS_LOW } from "./villagers.ts";
import { me, RUN } from "./walk.ts";

/** You, the villagers, up to sixty others, and a full house at all six fires. */
const MAX = 1 + VILLAGERS + 60 + SLOTS * SEATS;
/** How many villagers this device draws. */
const FOLK = LOW ? VILLAGERS_LOW : VILLAGERS;
/** The stall's fifteen masks ride on the mask mesh, ahead of the figures'. */
const STALL = SEATS;

interface Entry {
  key: string;
  name: string;
  x: number;
  z: number;
  yaw: number;
  speed: number;
  sit: number;
  emote: 0 | 1 | 2;
  emoteAt: number;
  mask: number;
  cloth: number;
  seed: number;
  /** A villager's skin, for a bare face and bare hands; -1 for anyone masked. */
  skin: number;
}
const blank = (): Entry => ({ key: "", name: "", x: 0, z: 0, yaw: 0, speed: 0, sit: 0, emote: 0, emoteAt: -1e9, mask: 0, cloth: 0, seed: 0, skin: -1 });

const clamp01 = (x: number): number => (x < 0 ? 0 : x > 1 ? 1 : x);
const ramp = (x: number, a: number, b: number): number => {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};
const cellOf = (i: number): [number, number] => [(i % 5) / 5, (2 - Math.floor(i / 5)) / 3];

/** Where the hovered figure's head is, for its name tag. */
const hoverHead = { key: "", at: new THREE.Vector3() };
export function walkerHead(key: string, out: THREE.Vector3): boolean {
  if (hoverHead.key !== key) return false;
  out.copy(hoverHead.at);
  return true;
}

export function Walkers({ tex }: { tex: Textures }) {
  const cloak = useRef<THREE.InstancedMesh>(null);
  const hood = useRef<THREE.InstancedMesh>(null);
  const mask = useRef<THREE.InstancedMesh>(null);
  const limbs = useRef<THREE.InstancedMesh>(null);
  const faces = useRef<THREE.InstancedMesh>(null);
  const shadows = useRef<THREE.InstancedMesh>(null);
  const hit = useRef<THREE.InstancedMesh>(null);

  const pose = useMemo(() => new THREE.InstancedBufferAttribute(new Float32Array(MAX * 4), 4), []);
  const cells = useMemo(() => {
    const a = new Float32Array((MAX + STALL) * 2);
    for (let i = 0; i < STALL; i++) a.set(cellOf(i), i * 2);
    return new THREE.InstancedBufferAttribute(a, 2);
  }, []);
  const shadowAmt = useMemo(() => new THREE.InstancedBufferAttribute(new Float32Array(MAX).fill(1), 1), []);
  const geos = useMemo(() => {
    const c = cloakGeometry();
    c.setAttribute("aPose", pose);
    const m = maskGeometry();
    m.setAttribute("aCell", cells);
    const sh = new THREE.PlaneGeometry(1.5, 3.2);
    sh.rotateX(-Math.PI / 2);
    sh.translate(0, 0.025, -1.05);
    sh.setAttribute("aShadow", shadowAmt);
    const hitG = new THREE.CylinderGeometry(0.45, 0.45, 1.8, 8);
    hitG.translate(0, 0.9, 0.05);
    return { cloak: c, hood: hoodGeometry(), mask: m, limb: new THREE.IcosahedronGeometry(1, 1), shadow: sh, hit: hitG };
  }, [pose, cells, shadowAmt]);
  const mats = useMemo(() => {
    const { cloakM, hoodM, maskM, limbM } = clothMaterials(tex);
    const shadowM = new THREE.ShaderMaterial({
      vertexShader: SHADOW_V,
      fragmentShader: SHADOW_F,
      transparent: true,
      depthWrite: false,
      uniforms: { uFire: { value: 0 } },
    });
    return { cloakM, hoodM, maskM, limbM, shadowM, hitM: new THREE.MeshBasicMaterial() };
  }, [tex]);

  // the stall's masks hang on its back board, five by three
  useLayoutEffect(() => {
    const m = mask.current;
    if (!m) return;
    const s = MARKS.stall;
    const frame = new THREE.Matrix4().makeRotationY(s.ry).setPosition(s.x, 0, s.z);
    const local = new THREE.Matrix4();
    const sc = new THREE.Matrix4().makeScale(1.25, 1.25, 1.25);
    for (let i = 0; i < STALL; i++) {
      local.makeTranslation(((i % 5) - 2) * 0.52, 2.12 - Math.floor(i / 5) * 0.5, -0.684);
      m.setMatrixAt(i, frame.clone().multiply(local).multiply(sc));
    }
    m.instanceMatrix.needsUpdate = true;
  }, [geos, mats]);

  const k = useMemo(
    () => ({
      list: Array.from({ length: MAX }, blank),
      gait: new Map<string, { phase: number; amp: number; seen: number }>(),
      taken: new Set<string>(),
      cloth: new Int32Array(MAX).fill(-1),
      seed: new Int32Array(MAX).fill(-1),
      root: new THREE.Matrix4(),
      head: new THREE.Matrix4(),
      m: new THREE.Matrix4(),
      n: new THREE.Matrix4(),
      v: new THREE.Vector3(),
      q: new THREE.Quaternion(),
      e: new THREE.Euler(0, 0, 0, "YXZ"),
      s: new THREE.Vector3(),
      c: new THREE.Color(),
      up: new THREE.Vector3(0, 1, 0),
      zero: new THREE.Matrix4().makeScale(0, 0, 0),
      count: 0,
    }),
    [],
  );

  useFrame((_, rawDt) => {
    if (stage.place !== "hollow") return;
    const im = { cloak: cloak.current, hood: hood.current, mask: mask.current, limbs: limbs.current, faces: faces.current, shadows: shadows.current, hit: hit.current };
    if (!im.cloak || !im.hood || !im.mask || !im.limbs || !im.faces || !im.shadows || !im.hit) return;
    const dt = Math.min(rawDt, 0.1);
    const t = clock();

    // who's here this frame
    let n = 0;
    const put = (): Entry => k.list[n++] as Entry;
    {
      const e = put();
      e.key = "me";
      e.name = "You";
      e.x = me.x;
      e.z = me.z;
      e.yaw = me.yaw;
      e.speed = me.speed;
      e.sit = me.sit;
      e.emote = me.emote;
      e.emoteAt = me.emoteAt;
      e.mask = stage.mask;
      e.cloth = CLOTH[stage.mask] as number;
      e.seed = 0;
      e.skin = -1;
    }
    // the villagers, always next, so each keeps its slot (and its colours) frame to frame
    stepVillagers(dt, chainNow(), t, me.x, me.z, FOLK);
    for (let j = 0; j < FOLK; j++) {
      const v = villagers[j]!;
      const e = put();
      e.key = v.key;
      e.name = v.name;
      e.x = v.x;
      e.z = v.z;
      e.yaw = v.yaw;
      e.speed = v.speed;
      e.sit = 0;
      e.emote = v.emote;
      e.emoteAt = v.emoteAt;
      e.mask = 0;
      e.cloth = v.cloth;
      e.seed = 900 + j * 13;
      e.skin = v.skin;
    }
    // seats the others are on, so nobody is drawn twice
    const taken = k.taken;
    taken.clear();
    for (const p of peers.values()) {
      if (n >= MAX) break;
      const e = put();
      e.key = `p${p.id}`;
      e.name = p.name;
      e.x = p.x;
      e.z = p.z;
      e.yaw = p.yaw;
      e.speed = p.speed;
      e.sit = p.sit;
      e.emote = p.emote;
      e.emoteAt = p.emoteAt;
      e.mask = p.mask;
      e.cloth = CLOTH[p.mask % SEATS] as number;
      e.seed = p.id;
      e.skin = -1;
      if (p.seat && p.sit > 0.3) taken.add(`${p.seat.table}:${p.seat.i}`);
    }
    for (const r of stage.rings) {
      const focused = r.id === stage.table && stage.mode === "filling";
      for (let i = 0; i < SEATS && n < MAX; i++) {
        if (!seatHeld(r, i)) continue;
        // your own seat stays empty for you to walk back to; its lantern says it's held
        if (focused && i === stage.me) continue;
        if (taken.has(`${r.id}:${i}`)) continue;
        const p = ringSeat(r.slot, i, SEAT_R);
        const e = put();
        e.key = `s${r.id}:${i}`;
        e.name = focused ? (stage.seats[i]?.name ?? (stage.seats[i]?.bot ? "Bot" : "Taken")) : r.name || `Table #${r.id}`;
        e.x = p.x;
        e.z = p.z;
        e.yaw = p.ry;
        e.speed = 0;
        e.sit = 1;
        e.emote = 0;
        e.emoteAt = -1e9;
        e.mask = i;
        e.cloth = CLOTH[i] as number;
        e.seed = r.id * 31 + i;
        e.skin = -1;
      }
    }
    k.count = n;

    const { root, head, m, n: nn, v, q, e: eu, s } = k;
    const limbIM = im.limbs;
    const arr = pose.array as Float32Array;
    const cellArr = cells.array as Float32Array;
    const hoverKey = stage.hollowHover?.key ?? "";
    let hoverFound = false;
    let colors = false;

    for (let i = 0; i < n; i++) {
      const e = k.list[i] as Entry;
      const sit = e.sit;

      // the stride
      let phase = 0;
      let amp = 0;
      if (sit < 1) {
        let g = k.gait.get(e.key);
        if (!g) {
          g = { phase: e.seed, amp: 0, seen: t };
          k.gait.set(e.key, g);
        }
        g.seen = t;
        g.amp += (Math.min(1.2, e.speed / 4.5) * (1 - sit) - g.amp) * (1 - Math.exp(-8 * dt));
        g.phase += dt * (4 + e.speed * 1.3);
        phase = g.phase;
        amp = g.amp;
      }
      const sw = Math.sin(phase);
      const cw = Math.cos(phase);

      // a wave or a bow
      const et = t - e.emoteAt;
      const wave = e.emote === 1 ? ramp(et, 0, 0.25) * (1 - ramp(et, 1.45, 1.8)) : 0;
      const bow = e.emote === 2 ? Math.sin(clamp01(et / 1.4) * Math.PI) : 0;
      const lean = 0.05 + Math.min(1, e.speed / RUN) * 0.12 + bow * 0.6;
      const breath = Math.sin(t * 1.7 + e.seed) * 0.5 + 0.5;

      root.compose(v.set(e.x, Math.abs(sw) * 0.04 * amp, e.z), q.setFromAxisAngle(k.up, e.yaw), s.set(1, 1, 1));
      im.cloak.setMatrixAt(i, root);
      arr.set([sit, lean, 0, breath], i * 4);
      // your own back is always under the camera: it doesn't need a name
      im.hit.setMatrixAt(i, i === 0 ? k.zero : root);

      if (k.cloth[i] !== e.cloth || k.seed[i] !== e.seed) {
        k.cloth[i] = e.cloth;
        k.seed[i] = e.seed;
        k.c.setHex(e.cloth);
        im.cloak.setColorAt(i, k.c);
        im.hood.setColorAt(i, k.c);
        // gloves a little apart from each other, dark boots, the brass stamp: as in the square
        // (a villager's hands are bare, and so is their face)
        if (e.skin >= 0) {
          k.c.setHex(e.skin);
          im.faces.setColorAt(i - 1, k.c);
        } else k.c.setHex(0x4a3a2e).multiplyScalar(0.85 + ((Math.abs(e.seed) * 37) % 10) / 40);
        limbIM.setColorAt(i * 5, k.c);
        limbIM.setColorAt(i * 5 + 1, k.c);
        k.c.setHex(0x2a211b);
        limbIM.setColorAt(i * 5 + 2, k.c);
        limbIM.setColorAt(i * 5 + 3, k.c);
        limbIM.setColorAt(i * 5 + 4, k.c.setHex(0xc0913e));
        colors = true;
      }

      // the head, as in the square
      const hip = 0.9 - 0.44 * sit;
      const ca = Math.cos(lean);
      const sa = Math.sin(lean);
      v.set(0, hip + 0.74 * ca - 0.02 * sa, 0.02 * ca + 0.74 * sa);
      eu.set(lean + (sit > 0.5 ? 0.15 : 0.04), 0, 0);
      q.setFromEuler(eu);
      head.copy(root).multiply(m.compose(v, q, s.set(1, 1, 1)));
      im.hood.setMatrixAt(i, head);
      // a villager shows a face under the hood, where a player wears a mask
      if (e.skin >= 0) {
        im.mask.setMatrixAt(STALL + i, k.zero);
        im.faces.setMatrixAt(i - 1, m.copy(head).multiply(nn.compose(v.set(0, -0.012, 0.062), q.identity(), s.set(0.12, 0.14, 0.105))));
      } else im.mask.setMatrixAt(STALL + i, head);
      const [cu, cv] = cellOf(((e.mask % SEATS) + SEATS) % SEATS);
      cellArr[(STALL + i) * 2] = cu;
      cellArr[(STALL + i) * 2 + 1] = cv;
      if (e.key === hoverKey) {
        hoverFound = true;
        hoverHead.key = e.key;
        hoverHead.at.setFromMatrixPosition(head);
      }

      // hands swinging against the legs; the left one up for a wave
      const rx = -0.27 + 0.14 * sit;
      const ry = 0.84 - 0.29 * sit;
      const rz = 0.06 + 0.34 * sit;
      let lx = -rx;
      let ly = ry;
      let lz = rz + sw * 0.16 * amp;
      if (wave > 0) {
        lx += (0.3 + Math.sin(t * 12) * 0.08 - lx) * wave;
        ly += (1.55 - 0.4 * sit - ly) * wave;
        lz += (0.25 - lz) * wave;
      }
      const limbAt = (j: number, x: number, y: number, z: number, sx: number, sy: number, sz: number) => {
        m.copy(root).multiply(nn.compose(v.set(x, y, z), q.identity(), s.set(sx, sy, sz)));
        limbIM.setMatrixAt(i * 5 + j, m);
      };
      limbAt(0, rx, ry, rz - sw * 0.16 * amp, 0.055, 0.045, 0.07);
      limbAt(1, lx, ly, lz, 0.055, 0.045, 0.07);
      const bootZ = 0.2 + 0.62 * sit;
      limbAt(2, -0.12, 0.055 + Math.max(0, cw) * 0.08 * amp, bootZ + sw * 0.22 * amp, 0.075, 0.06, 0.13);
      limbAt(3, 0.12, 0.055 + Math.max(0, -cw) * 0.08 * amp, bootZ - sw * 0.22 * amp, 0.075, 0.06, 0.13);
      const by = 1.0 - 0.44 * sit - hip;
      m.copy(root).multiply(
        nn.compose(v.set(0, hip + by * ca - 0.215 * sa, 0.215 * ca + by * sa), q.setFromAxisAngle(s.set(1, 0, 0), lean), s.set(0.045, 0.045, 0.014)),
      );
      im.limbs.setMatrixAt(i * 5 + 4, e.skin >= 0 ? k.zero : m);

      // a soft dark patch underfoot: the moon is high and the nearest fire is someone else's
      im.shadows.setMatrixAt(i, m.compose(v.set(e.x, 0, e.z), q.setFromAxisAngle(k.up, e.yaw), s.set(0.8, 1, 0.55)));
    }
    if (hoverKey && !hoverFound) {
      hoverHead.key = "";
      patchStage({ hollowHover: null });
    }

    // forget strides not seen for a while
    if (k.gait.size > 2 * MAX) for (const [key, g] of k.gait) if (t - g.seen > 5) k.gait.delete(key);

    im.cloak.count = n;
    im.hood.count = n;
    im.limbs.count = n * 5;
    im.faces.count = FOLK;
    im.shadows.count = n;
    im.hit.count = n;
    im.mask.count = STALL + n;
    for (const x of [im.cloak, im.hood, im.mask, im.limbs, im.faces, im.shadows, im.hit]) x.instanceMatrix.needsUpdate = true;
    // nothing here is culled; only the hit mesh is ray-tested, against its sphere first
    im.hit.computeBoundingSphere();
    pose.needsUpdate = true;
    cells.needsUpdate = true;
    if (colors) {
      for (const x of [im.cloak, im.hood, im.limbs, im.faces]) if (x.instanceColor) x.instanceColor.needsUpdate = true;
    }
  });

  // the name under the pointer, or under a tap
  const pointAt = (ev: ThreeEvent<PointerEvent | MouseEvent>) => {
    if (stage.place !== "hollow") return;
    ev.stopPropagation();
    const id = ev.instanceId;
    const e = id !== undefined && id < k.count ? k.list[id] : undefined;
    const now = stage.hollowHover;
    if (!e) {
      if (now) patchStage({ hollowHover: null });
      return;
    }
    if (now?.key !== e.key || now.name !== e.name) patchStage({ hollowHover: { key: e.key, name: e.name } });
  };

  return (
    <>
      <instancedMesh ref={cloak} args={[geos.cloak, mats.cloakM, MAX]} frustumCulled={false} />
      <instancedMesh ref={hood} args={[geos.hood, mats.hoodM, MAX]} frustumCulled={false} />
      <instancedMesh ref={mask} args={[geos.mask, mats.maskM, MAX + STALL]} frustumCulled={false} />
      <instancedMesh ref={limbs} args={[geos.limb, mats.limbM, MAX * 5]} frustumCulled={false} />
      <instancedMesh ref={faces} args={[geos.limb, mats.limbM, VILLAGERS]} frustumCulled={false} />
      <instancedMesh ref={shadows} args={[geos.shadow, mats.shadowM, MAX]} frustumCulled={false} renderOrder={-1} />
      <instancedMesh
        ref={hit}
        args={[geos.hit, mats.hitM, MAX]}
        visible={false}
        onPointerMove={pointAt}
        onClick={pointAt}
        onPointerOut={() => {
          if (stage.place !== "hollow") return;
          if (stage.hollowHover) patchStage({ hollowHover: null });
        }}
      />
    </>
  );
}

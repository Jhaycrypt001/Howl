// The Owl's voice and the square's sounds, wired to the moment.
//
// `publicState()` is the one place the Owl's view of the game is built, and it reads only public
// things: the seats, the seals, the clock, how much each seat has said, and the reveal once the
// chain has it. `mineState()` is built separately, from this browser's own card, and only the 🔒
// lines read it.
import { useFrame, useThree } from "@react-three/fiber";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { moonStart } from "@howl/shared/clock.ts";
import { GRACE_SECS, MOONS, SEATS } from "@howl/shared/rules.ts";
import { ambience, coin, howl, moonPad, murmur, owlCall, thunk, tick } from "./audio.ts";
import { blaze } from "./fire.tsx";
import { revealTime, WOLF_GAP } from "./figures.tsx";
import { around, RING } from "./layout.ts";
import { wind } from "./mats.ts";
import { Narrator, type MineState, type PublicState } from "./narrator.ts";
import { coinLands } from "./setpieces.tsx";
import { owl } from "./square.tsx";
import { chainNow, clock, cue, REDUCED, stage } from "./stage.ts";

/* --- the clock, as the contract keeps it --------------------------------------------------------- */

/** Unix seconds when the stage of the Night that's up ends: the grace before Moon 1, or a Moon. */
function stageEnds(): number | null {
  if (stage.dealtAt <= 0 || stage.moonSecs <= 0 || stage.mode !== "night") return null;
  const m = stage.moon;
  if (m <= 0) return stage.dealtAt + GRACE_SECS;
  if (m > MOONS) return null;
  return moonStart(stage.dealtAt, stage.moonSecs, m) + stage.moonSecs;
}
export function secsLeft(): number {
  const end = stageEnds();
  return end === null ? 0 : Math.max(0, end - chainNow());
}
/** When the Moon that's up rose, on the scene's clock. */
function moonBegan(t: number): number {
  const m = stage.moon;
  if (stage.mode !== "night" || m < 1 || m > MOONS || stage.dealtAt <= 0) return -1e9;
  return moonStart(stage.dealtAt, stage.moonSecs, m) - chainNow() + t;
}

/* --- what the Owl may know ---------------------------------------------------------------------- */

let viewTable = Number.NaN;
let viewStart = 0;
let sealingSince: number | null = null;

const metKey = "howl.owl.met";
function firstVisit(): boolean {
  try {
    return localStorage.getItem(metKey) !== "1";
  } catch {
    return false;
  }
}
function markMet(): void {
  try {
    localStorage.setItem(metKey, "1");
  } catch {
    /* private window */
  }
}

export function publicState(t: number): PublicState {
  if (stage.table !== viewTable) {
    viewTable = stage.table;
    viewStart = t;
  }
  const moon = stage.moon;
  const bit = moon >= 1 && moon <= MOONS ? 1 << (moon - 1) : 0;
  const row = stage.said[Math.min(MOONS + 1, Math.max(0, moon))] ?? [];
  const seats = stage.seats.map((s, i) => {
    const c = cue.seal[i] ?? -1e9;
    return {
      taken: s.taken,
      bot: s.bot,
      name: s.name,
      sealedNow: !!bit && (s.sealed & bit) !== 0,
      sealedAgo: c > -1e8 ? t - c : null,
      said: row[i] ?? 0,
    };
  });
  const rt = revealTime();
  const rv = stage.reveal;
  return {
    mode: stage.mode,
    table: stage.table,
    moon,
    secsLeft: secsLeft(),
    moonSecs: stage.moonSecs,
    seats,
    taken: seats.filter((s) => s.taken).length,
    sealed: seats.filter((s) => s.sealedNow).length,
    saidThisMoon: row.reduce((a, b) => a + b, 0),
    quiet: t - Math.max(stage.lastSaid, viewStart, moonBegan(t)),
    moonRose: stage.mode === "night" && cue.moon > -1e8 ? t - cue.moon : null,
    // the reveal's public part: the wolves and the counts, never anyone's own result
    reveal: rv && rt !== null ? { wolves: rv.wolves, found: rv.found, settled: rv.settled, t: rt } : null,
    firstVisit: stage.mode === "lobby" && firstVisit(),
    near: stage.mode === "lobby" && stage.near?.kind === "mark" ? stage.near.mark : null,
    touch: coarse(),
  };
}

let coarseMq: MediaQueryList | null = null;
function coarse(): boolean {
  coarseMq ??= window.matchMedia("(pointer: coarse)");
  return coarseMq.matches;
}

export function mineState(t: number): MineState | null {
  const me = stage.me;
  if (stage.sealing && sealingSince === null) sealingSince = t;
  if (!stage.sealing) sealingSince = null;
  if (me === null) return null;
  const moon = stage.moon;
  const bit = moon >= 1 && moon <= MOONS ? 1 << (moon - 1) : 0;
  const sealedNow = (!!bit && ((stage.seats[me]?.sealed ?? 0) & bit) !== 0) || (cue.seal[me] ?? -1e9) > moonBegan(t);
  return {
    seat: me,
    card: stage.card,
    partner: stage.partner,
    sealedNow,
    quiet: t - Math.max(stage.myLastSaid, viewStart, moonBegan(t)),
    sealingFor: sealingSince === null ? null : t - sealingSince,
    sealError: stage.sealError,
    cardAgo: t - cue.card,
    you: stage.reveal?.you ?? null,
  };
}

/* --- the subtitle ----------------------------------------------------------------------------- */

const TYPE_RATE = 46; // characters a second
const HOLD = 3.5;

function OwlGlyph() {
  return (
    <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" className="st-owl-icon">
      <path d="M5 4l3 3.2A7 7 0 0 1 12 6a7 7 0 0 1 4 1.2L19 4v8.5c0 4.2-3.1 7.5-7 7.5s-7-3.3-7-7.5z" fill="currentColor" />
      <circle cx="9.2" cy="11" r="2.1" fill="#0c0d10" />
      <circle cx="14.8" cy="11" r="2.1" fill="#0c0d10" />
      <path d="M11 13.6h2l-1 1.6z" fill="#0c0d10" />
    </svg>
  );
}

/** The Owl's line under the scene, typed out, held, gone. Its call plays with it. */
export function OwlSubtitle() {
  const narrator = useMemo(() => new Narrator(), []);
  const [line, setLine] = useState<{ text: string; at: number } | null>(null);
  const [typed, setTyped] = useState(0);
  const box = useRef<HTMLDivElement>(null);

  // Whatever else sits at the foot of the scene (the Hollow's walk button) stands on the Owl's line
  // while it speaks, rather than under it: the line's height, and a gap, as --owl-lift on the scene.
  useLayoutEffect(() => {
    const el = box.current;
    const host = el?.parentElement;
    if (!el || !host) return;
    const set = () => host.style.setProperty("--owl-lift", line ? `${el.offsetHeight + 10}px` : "0px");
    set();
    const ro = new ResizeObserver(set);
    ro.observe(el);
    return () => {
      ro.disconnect();
      host.style.setProperty("--owl-lift", "0px");
    };
  }, [line]);

  useEffect(() => {
    const iv = window.setInterval(() => {
      if (!stage.active) return;
      const t = clock();
      const l = narrator.step(publicState(t), mineState(t), t);
      if (!l) return;
      // the welcome is over once the last of it is said: leave before then and it starts again
      if (l.id === "H3") markMet();
      owl.spokeAt = t;
      owlCall(l.call);
      setLine({ text: l.text, at: t });
    }, 400);
    return () => window.clearInterval(iv);
  }, [narrator]);

  useEffect(() => {
    if (!line) return;
    const n = line.text.length;
    let raf = 0;
    const start = performance.now();
    const step = () => {
      const k = REDUCED ? n : Math.min(n, Math.floor(((performance.now() - start) / 1000) * TYPE_RATE));
      setTyped(k);
      if (k < n) raf = requestAnimationFrame(step);
    };
    step();
    const gone = window.setTimeout(() => setLine(null), (n / TYPE_RATE + HOLD) * 1000);
    return () => {
      cancelAnimationFrame(raf);
      window.clearTimeout(gone);
    };
  }, [line]);

  return (
    <div className={`st-owl ${line ? "on" : ""}`} ref={box}>
      {line && (
        <>
          <OwlGlyph />
          <p aria-hidden="true">
            {line.text.slice(0, typed)}
            <span className="st-owl-rest">{line.text.slice(typed)}</span>
          </p>
        </>
      )}
      <span className="st-sr" role="status" aria-live="polite">
        {line ? `The Owl: ${line.text}` : ""}
      </span>
    </div>
  );
}

/* --- the square's sounds, on cue --------------------------------------------------------------- */

export function Sounds() {
  const camera = useThree((s) => s.camera);
  const seen = useMemo(
    () => ({
      seal: new Float64Array(SEATS).fill(-1e9),
      speak: new Float64Array(SEATS).fill(-1e9),
      moon: -1e9,
      reveal: -1e9,
      tick: -1,
      howled: [false, false],
      coins: 0,
      murmured: -1e9,
    }),
    [],
  );
  const v = useMemo(() => new THREE.Vector3(), []);
  const ready = useRef(false);

  const pan = (i: number): number => {
    const [x, z] = around(i, RING);
    v.set(x, 1, z).applyMatrix4(camera.matrixWorldInverse);
    const d = Math.hypot(v.x, v.z);
    return d < 0.01 ? 0 : v.x / d;
  };

  useFrame(() => {
    const t = clock();
    ambience(wind.gust.value, blaze.power + blaze.flare, stage.mode === "night");
    // the first frame only takes note: nothing that already happened plays
    const live = ready.current;
    ready.current = true;
    for (let i = 0; i < SEATS; i++) {
      const s = cue.seal[i] ?? -1e9;
      if (s !== seen.seal[i]) {
        seen.seal[i] = s;
        if (live && t - s < 1) thunk(pan(i));
      }
      const k = cue.speak[i] ?? -1e9;
      if (k !== seen.speak[i]) {
        seen.speak[i] = k;
        if (live && t - k < 1 && t - seen.murmured > 0.5) {
          seen.murmured = t;
          murmur(pan(i));
        }
      }
    }
    if (cue.moon !== seen.moon) {
      seen.moon = cue.moon;
      if (live && t - cue.moon < 1) moonPad(stage.moon);
    }
    // the last ten seconds of a Moon
    if (stage.mode === "night" && stage.moon >= 1 && stage.moon <= MOONS) {
      const s = Math.ceil(secsLeft());
      if (s >= 1 && s <= 10 && s !== seen.tick) {
        seen.tick = s;
        if (live) tick(s === 1);
      }
    }
    // the reveal: a howl as each wolf stands, coins as they land
    if (cue.reveal !== seen.reveal) {
      seen.reveal = cue.reveal;
      seen.howled = [false, false];
      seen.coins = 0;
    }
    const rt = revealTime();
    const rv = stage.reveal;
    if (rt !== null && rv && rt < 30) {
      for (let k = 0; k < 2; k++) {
        const at = k * WOLF_GAP + 3.0;
        if (!seen.howled[k] && rt >= at) {
          seen.howled[k] = true;
          if (rt < at + 1) howl(pan(rv.wolves[k] as number));
        }
      }
      while (seen.coins < rv.winners.length && rt >= coinLands(seen.coins)) {
        const w = rv.winners[seen.coins] as number;
        if (rt < coinLands(seen.coins) + 1) coin(pan(w));
        seen.coins++;
      }
    }
  });
  return null;
}

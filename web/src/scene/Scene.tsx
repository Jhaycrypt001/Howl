// The village, assembled: the canvas, everything in it, and the few words laid over it.
//
// Loaded only when a screen first leaves a hole for it (see hole.tsx). Everything waits behind one
// veil until every texture is in and every shader is compiled, so the square appears whole, never
// piece by piece, and the first frame doesn't stall on a compile.
import { PerformanceMonitor } from "@react-three/drei";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { lazy, memo, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import * as THREE from "three";
import { MOON_WEIGHTS, MOONS } from "@howl/shared/rules.ts";
import { hush, wake } from "./audio.ts";
import { CameraRig, moonriseAge } from "./camera.tsx";
import { headWorld, Figures } from "./figures.tsx";
import { Bonfire } from "./fire.tsx";
import { tickWind, useTextures } from "./mats.ts";
import { OwlSubtitle, Sounds } from "./owl.tsx";
import { Setpieces } from "./setpieces.tsx";
import { Cottages, Square, Windows } from "./square.tsx";
import { clock, COUNT, cue, fullOf, LOW, patchStage, placeOf, REDUCED, setMuted, stage, useStage, type Place } from "./stage.ts";
import { World } from "./world.tsx";
import { Hollow } from "./hollow/Hollow.tsx";
import { HollowOverlay } from "./hollow/Overlay.tsx";
import { walkerHead } from "./hollow/Walkers.tsx";
import { CardChip, ChatBox, Countdown, counting, NightBar, StepIn } from "./night/Hud.tsx";
import { NightFeed } from "./night/feed.ts";
import { NightOverlay } from "./night/Overlay.tsx";
import { YourHut } from "../game/hut.tsx";
import { NightMap } from "./night/Map.tsx";
import { NightRig } from "./night/Rig.tsx";
import "./scene.css";

const q = new URLSearchParams(location.search);
/** The post effects: desktops only, and not with ?nofx. */
const FX = !LOW && !q.has("nofx");
const PostFX = lazy(() => import("./PostFX.tsx"));
const DEV = import.meta.env.MODE === "development";

/* --- inside the canvas ------------------------------------------------------------------------- */

function WindClock() {
  useFrame(() => tickWind(clock()));
  return null;
}

/** Compiles every shader against the finished scene, then lifts the veil. With the post effects on,
 *  the scene is drawn into a linear buffer, not the screen, and three keys its shaders on that, so
 *  compile against one of those too or the first frame compiles every shader a second time. */
function Ready({ onReady }: { onReady: () => void }) {
  const { gl, scene, camera } = useThree();
  useLayoutEffect(() => {
    const before = gl.getRenderTarget();
    const buffer = FX ? new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType }) : null;
    if (buffer) gl.setRenderTarget(buffer);
    gl.compile(scene, camera);
    if (buffer) {
      gl.setRenderTarget(before);
      buffer.dispose();
    }
    const id = requestAnimationFrame(() => requestAnimationFrame(onReady));
    return () => cancelAnimationFrame(id);
  }, [gl, scene, camera, onReady]);
  return null;
}

/** Where the hover tag sits: over the head of the seat under the pointer. Moves the tag without React. */
const tagRef: { el: HTMLDivElement | null } = { el: null };
function TagTracker() {
  const v = useRef(new THREE.Vector3());
  useFrame(({ camera, size }) => {
    const el = tagRef.el;
    if (!el) return;
    if (stage.place === "hollow") {
      const h = stage.hollowHover;
      if (!h || !walkerHead(h.key, v.current)) {
        el.style.opacity = "0";
        return;
      }
    } else {
      const h = stage.hover;
      if (h === null || !stage.seats[h]?.taken) {
        el.style.opacity = "0";
        return;
      }
      headWorld(h, v.current);
    }
    v.current.y += 0.55;
    v.current.project(camera);
    if (v.current.z > 1) {
      el.style.opacity = "0";
      return;
    }
    const x = (v.current.x * 0.5 + 0.5) * size.width;
    const y = (-v.current.y * 0.5 + 0.5) * size.height;
    el.style.opacity = "1";
    el.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) translate(-50%, -100%)`;
  });
  return null;
}

/** Draw calls and frame rate, for the performance probe. Development only. */
function Meter() {
  const gl = useThree((s) => s.gl);
  const scene = useThree((s) => s.scene);
  const camera = useThree((s) => s.camera);
  useEffect(() => {
    Object.assign(window, { __three: { gl, scene, camera, THREE } });
  }, [gl, scene, camera]);
  const frames = useRef<number[]>([]);
  useEffect(() => {
    gl.info.autoReset = false;
    return () => {
      gl.info.autoReset = true;
    };
  }, [gl]);
  useFrame(() => {
    const t = performance.now();
    const f = frames.current;
    f.push(t);
    while (f.length > 0 && (f[0] as number) < t - 2000) f.shift();
    Object.assign(window, {
      __scene: {
        calls: gl.info.render.calls,
        triangles: gl.info.render.triangles,
        programs: gl.info.programs?.length ?? 0,
        textures: gl.info.memory.textures,
        geometries: gl.info.memory.geometries,
        fps: f.length / 2,
        dpr: gl.getPixelRatio(),
        size: [gl.domElement.width, gl.domElement.height],
      },
    });
    gl.info.reset();
  }, -100);
  return null;
}

/** Everything in the village: the sky, the ground, the pines and the cottages for both places, then
 *  the Square or the Hollow. Memoised: the stage changes many times a second and each piece reads it
 *  in its own frame loop, so nothing here renders again until the place changes. Each place is
 *  hidden, not unmounted, so going back and forth never rebuilds a mesh; the shaders are compiled
 *  again for the place now showing, since three only compiles what's visible. */
const Village = memo(function Village({ onReady, shown }: { onReady: () => void; shown: Place }) {
  const tex = useTextures();
  return (
    <>
      <World tex={tex} place={shown} />
      <Cottages tex={tex} />
      <Windows />
      <group visible={shown === "square"}>
        <Bonfire tex={tex} />
        <Square tex={tex} />
        <Figures tex={tex} />
        <Setpieces />
      </group>
      <group visible={shown === "hollow"}>
        <Hollow tex={tex} />
      </group>
      <NightRig />
      <CameraRig on={shown === "square"} />
      <Sounds />
      <TagTracker />
      {FX && <PostFX />}
      <Ready key={shown} onReady={onReady} />
    </>
  );
});

/* --- over the canvas ---------------------------------------------------------------------------- */

const seatNo = (i: number): string => String(i + 1).padStart(2, "0");
const ROMAN = ["", "I", "II", "III"];

/** The veil while the village loads: a count that only ever goes forward. */
function Veil({ ready, going }: { ready: boolean; going: Place | null }) {
  const [pct, setPct] = useState(0);
  useEffect(() => {
    const m = THREE.DefaultLoadingManager;
    const before = m.onProgress;
    m.onProgress = (url, loaded, total) => {
      before?.(url, loaded, total);
      if (total > 0) setPct((p) => Math.max(p, Math.round((loaded / total) * 100)));
    };
    return () => {
      m.onProgress = before;
    };
  }, []);
  // between places the veil only says where you're going: nothing is loading
  const on = !ready || going !== null;
  return (
    <div className={`st-veil ${on ? "on" : ""}`} aria-hidden={!on}>
      <p className="st-veil-say">
        {!ready ? "Lighting the fire…" : going === "square" ? "To the village square…" : "Back to the Hollow…"}
      </p>
      {!ready && (
        <div className="st-veil-bar">
          <span style={{ transform: `scaleX(${Math.max(0.04, pct / 100)})` }} />
        </div>
      )}
    </div>
  );
}

/** "MOON II" across the sky as it rises, on the screens that saw it rise. */
function MoonTitle() {
  const s = useStage();
  const [, setTick] = useState(0);
  const age = moonriseAge();
  useEffect(() => {
    if (age === null) return;
    const id = window.setTimeout(() => setTick((n) => n + 1), 300);
    return () => window.clearTimeout(id);
  });
  if (age === null || s.moon < 1 || s.moon > 3) return null;
  const blood = s.moon === 3;
  return (
    <div className={`st-moon ${blood ? "blood" : ""}`} key={cue.moon} aria-hidden="true">
      <p className="st-moon-name">{blood ? "The Blood Moon" : `Moon ${ROMAN[s.moon]}`}</p>
      <p className="st-moon-sub">A hit is worth {MOON_WEIGHTS[s.moon - 1]}</p>
    </div>
  );
}

/** The name over the seat under your pointer or finger. Names only show on hover or tap. */
function HoverTag({ shown }: { shown: Place }) {
  const s = useStage();
  const h = s.hover;
  const seat = h !== null ? s.seats[h] : undefined;
  const walker = shown === "hollow" ? s.hollowHover : null;
  return (
    <div
      className="st-tag"
      ref={(el) => {
        tagRef.el = el;
      }}
      aria-hidden="true"
    >
      {walker && <span className="st-tag-name">{walker.name}</span>}
      {shown === "square" && h !== null && seat?.taken && (
        <>
          <span className="st-tag-n num">{seatNo(h)}</span>
          <span className="st-tag-name">{seat.name ?? (seat.bot ? "Bot" : "Taken")}</span>
          {h === s.me && <span className="st-tag-you">you</span>}
        </>
      )}
    </div>
  );
}

/** The accusation you've picked in the square, and the same Seal button as the panel's. */
function AccuseBar() {
  const s = useStage();
  if (s.mode !== "night" || s.target === null || !s.seal) return null;
  const seat = s.seats[s.target];
  const busy = s.sealing !== null;
  return (
    <div className="st-accuse" role="group" aria-label="Your accusation">
      <p className="st-accuse-who">
        Accuse <span className="num">{seatNo(s.target)}</span> <span className="st-accuse-name">{seat?.name ?? ""}</span>
      </p>
      {s.sealError && !busy && (
        <p className="st-warn" role="alert">
          {s.sealError}
        </p>
      )}
      <div className="st-accuse-acts">
        <button type="button" className="btn btn-play" disabled={busy} onClick={() => s.seal?.()}>
          {busy ? "Sealing…" : "Seal it"}
        </button>
        {!busy && s.pick && (
          <button type="button" className="btn btn-line" onClick={() => s.target !== null && s.pick?.(s.target)}>
            Not this one
          </button>
        )}
      </div>
      {/* what the seal is doing is a sentence, not a label: it wraps under the button, inside the box */}
      {busy && (
        <p className="st-accuse-step" role="status">
          {s.sealing}
        </p>
      )}
      {!busy && <p className="st-accuse-fine">One accusation a Moon, encrypted here. It can&apos;t be changed once sealed.</p>}
    </div>
  );
}

/** A nudge toward your face-down card, while it's yours to open. */
function CardHint() {
  const s = useStage();
  if (s.mode !== "night" || s.card !== "sealed" || !s.openCard || s.target !== null) return null;
  return (
    <p className="st-hint">
      Your card waits in your hut, behind your log.{fullOf(s) ? " Walk in to read it, or use Open it." : ""}
    </p>
  );
}

function SoundToggle() {
  const s = useStage();
  return (
    <button
      type="button"
      className="st-sound"
      aria-pressed={!s.muted}
      onClick={() => {
        const off = !s.muted;
        setMuted(off);
        if (off) hush();
        else wake();
      }}
    >
      <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
        <path d="M4 9h4l5-4v14l-5-4H4z" fill="currentColor" />
        {s.muted ? (
          <path d="M16 9l5 6M21 9l-5 6" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
        ) : (
          <path d="M16 8.5a5 5 0 0 1 0 7M18.5 6a8.5 8.5 0 0 1 0 12" stroke="currentColor" strokeWidth="1.8" fill="none" strokeLinecap="round" />
        )}
      </svg>
      <span>{s.muted ? "Sound off" : "Sound on"}</span>
    </button>
  );
}

/* --- the stage ------------------------------------------------------------------------------------ */

export default function Scene() {
  const s = useStage();
  const [ready, setReady] = useState(false);
  const onReady = useCallback(() => setReady(true), []);
  const [dpr, setDpr] = useState(() => Math.min(LOW ? 1.25 : 1.5, window.devicePixelRatio || 1));

  // Sound starts on the first tap or key after you've turned it on: browsers won't let it sooner.
  useEffect(() => {
    const on = () => {
      if (!stage.muted) wake();
    };
    window.addEventListener("pointerdown", on, true);
    window.addEventListener("keydown", on, true);
    return () => {
      window.removeEventListener("pointerdown", on, true);
      window.removeEventListener("keydown", on, true);
    };
  }, []);
  useEffect(() => {
    if (s.muted) hush();
  }, [s.muted]);
  // A hidden scene stops sounding, too.
  useEffect(() => {
    if (!s.active) hush();
    else if (!stage.muted) wake();
  }, [s.active]);

  // The place on screen trails the one the table is in: the veil comes down, the place changes
  // behind it, and the veil lifts. Before the first frame, off screen, or with reduced motion, it
  // just changes.
  // A table that fills while you watch counts down first: the Hollow stays until the 1.
  const holdLeft = s.mode === "night" ? cue.full + COUNT.swap - clock() : 0;
  const [, release] = useState(0);
  useEffect(() => {
    if (holdLeft <= 0) return;
    const id = window.setTimeout(() => release((n) => n + 1), holdLeft * 1000 + 20);
    return () => window.clearTimeout(id);
  }, [holdLeft > 0]); // eslint-disable-line react-hooks/exhaustive-deps
  const want: Place = holdLeft > 0 ? "hollow" : placeOf(s.mode);
  const [shown, setShown] = useState<Place>(want);
  const [going, setGoing] = useState<Place | null>(null);
  useEffect(() => {
    if (want === shown) {
      setGoing(null);
      return;
    }
    if (!ready || !s.active || REDUCED) {
      setShown(want);
      return;
    }
    setGoing(want);
    const id = window.setTimeout(() => setShown(want), 720);
    return () => window.clearTimeout(id);
  }, [want, shown, ready, s.active]);
  useLayoutEffect(() => {
    stage.place = shown;
    if (shown !== "hollow" && stage.hollowHover) stage.hollowHover = null;
    // the table filled while a landmark was open: the square has no panels
    if (shown !== "hollow" && stage.panel) patchStage({ panel: null });
  }, [shown]);

  const root = useRef<HTMLDivElement>(null);
  const full = fullOf(s);
  const hud = full && ready && shown === "square";

  return (
    <div ref={root} className={`st ${ready ? "ready" : ""} ${s.walking ? "walking" : ""} ${full ? "full" : ""}`}>
      <Canvas
        frameloop={s.active ? "always" : "never"}
        dpr={LOW ? dpr : [1, 1.5]}
        flat={FX}
        gl={{ antialias: !FX, stencil: false, alpha: false, powerPreference: "high-performance" }}
        camera={{ fov: 45, near: 0.1, far: 600, position: [0, 11.5, 30] }}
        onCreated={({ gl }) => {
          gl.setClearColor(0x03050b, 1);
        }}
      >
        {LOW && (
          <PerformanceMonitor
            onDecline={() => setDpr((d) => Math.max(0.75, d - 0.25))}
            onIncline={() => setDpr((d) => Math.min(1.5, window.devicePixelRatio || 1, d + 0.25))}
          />
        )}
        <WindClock />
        {DEV && <Meter />}
        <Suspense fallback={null}>
          <Village onReady={onReady} shown={shown} />
        </Suspense>
      </Canvas>
      <HoverTag shown={shown} />
      <MoonTitle />
      <CardHint />
      <AccuseBar />
      <OwlSubtitle />
      <HollowOverlay root={root} on={ready && shown === "hollow" && going === null && !counting()} />
      {hud && <NightBar />}
      {hud && <CardChip />}
      {hud && <YourHut root={root} />}
      {hud && <ChatBox root={root} />}
      {hud && s.mode === "night" && <NightMap />}
      <NightFeed />
      <NightOverlay root={root} on={hud && going === null && s.mode === "night" && s.me !== null && s.moon <= MOONS && !s.hut && !counting()} />
      {!full && <StepIn />}
      <SoundToggle />
      <Veil ready={ready} going={going} />
      <Countdown />
    </div>
  );
}

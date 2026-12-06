// Where the 3D village is drawn: one canvas for the whole game, moved between the screens that ask
// for it.
//
// A screen asks by rendering <StageHole/>: an empty box in its layout. The host keeps one div holding
// the canvas and moves that div into whichever hole is mounted, so going from the tables to a table
// to the Night never makes a new WebGL context, never reloads a texture and never rebuilds a shader.
// A canvas keeps its context when its element moves.
//
// The scene's code (three.js and everything built on it) loads only once a hole first appears, so a
// visitor who never opens a table never downloads it. While no hole is on screen, or the tab is
// hidden, the scene stops drawing frames altogether.
import { Component, lazy, Suspense, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { emit, fullOf, patchStage, stage, useStage } from "./stage.ts";
import "./hole.css";

const Stage = lazy(() => import("./Scene.tsx"));

const holes = new Set<() => void>();
let hole: HTMLElement | null = null;
let seen = false;
let visible = true;

function setActive(): void {
  const on = !!hole && seen && visible && document.visibilityState === "visible";
  if (on !== stage.active || stage.hole !== hole) {
    stage.active = on;
    stage.hole = hole;
    emit();
  }
}

/** The box a screen leaves for the scene. The canvas fills it; `children` sit over it (the Hollow's
 *  panels), outside the canvas's own subtree so they read the screen's data, not the scene's. */
export function StageHole({ className = "", label, children }: { className?: string; label: string; children?: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  // The Night takes the whole window: the hole leaves the page's flow and covers it, and the page
  // underneath stops scrolling. Stepping out puts it back where it was.
  const full = fullOf(useStage());
  useEffect(() => {
    if (!full) return;
    const root = document.documentElement;
    root.classList.add("st-full-on");
    return () => root.classList.remove("st-full-on");
  }, [full]);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    hole = el;
    seen = true; // until the observer says otherwise: a hole is mounted where it's meant to be seen
    holes.forEach((f) => f());
    setActive();
    const io =
      typeof IntersectionObserver === "undefined"
        ? null
        : new IntersectionObserver(([e]) => {
            if (hole !== el || !e) return;
            seen = e.isIntersecting;
            setActive();
          });
    io?.observe(el);
    return () => {
      io?.disconnect();
      if (hole === el) {
        hole = null;
        holes.forEach((f) => f());
        setActive();
      }
    };
  }, []);
  // The scene itself is drawn for sighted players. Everything it shows is also in the panels around
  // it, in words, so a screen reader gets the panels and a one-line description here.
  return (
    <div className={`stage-hole ${className}${full ? " full" : ""}`}>
      <div ref={ref} className="stage-slot" role="img" aria-label={label} />
      {children}
    </div>
  );
}

/** Mounted once, at the top of the game. Holds the canvas and carries it from hole to hole. */
export function StageHost() {
  const [host] = useState(() => {
    const d = document.createElement("div");
    d.className = "stage-host";
    return d;
  });
  const [wanted, setWanted] = useState(false);

  useEffect(() => {
    const move = () => {
      if (hole) {
        if (host.parentElement !== hole) hole.appendChild(host);
        setWanted(true);
      } else if (host.parentElement) {
        host.remove();
      }
    };
    holes.add(move);
    move();
    const vis = () => {
      visible = document.visibilityState === "visible";
      setActive();
    };
    document.addEventListener("visibilitychange", vis);
    return () => {
      holes.delete(move);
      document.removeEventListener("visibilitychange", vis);
      host.remove();
    };
  }, [host]);

  if (!wanted) return null;
  return createPortal(
    <Guard>
      <Suspense fallback={<div className="st-veil on"><p className="st-veil-say">Lighting the fire…</p></div>}>
        <Stage />
      </Suspense>
    </Guard>,
    host,
  );
}

/** If the scene can't run here (no WebGL, a driver that falls over), the game carries on in the panels. */
class Guard extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override componentDidCatch(e: unknown) {
    console.warn("The 3D village stopped:", e);
    patchStage({ broken: true });
  }
  override render() {
    if (this.state.failed) {
      return (
        <div className="st-off">
          <p>This browser couldn't draw the village. Everything in the game works the same in the panels.</p>
        </div>
      );
    }
    return this.props.children;
  }
}

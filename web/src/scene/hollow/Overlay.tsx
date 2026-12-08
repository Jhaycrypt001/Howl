// The Hollow's controls, laid over the canvas: what moves you, what you're standing beside, and the
// few buttons a phone needs instead of keys.
//
// A desktop walks with the keys once the scene has focus (a click on it, or the Walk button); a
// drag turns the view and the wheel pulls the camera in. A phone walks with a stick under the left
// thumb and turns the view with a drag anywhere else. Esc, or clicking away, hands the keys and the
// page's scrolling back.
import { useEffect, useRef, type RefObject } from "react";
import { SEATS } from "@howl/shared/rules.ts";
import { stage, useStage, type CrowdLook, type Near, type Stage } from "../stage.ts";
import type { Mark } from "./layout.ts";
import { emote, input, look, setWalking, use, zoom } from "./walk.ts";

export const MOVE = new Set(["KeyW", "KeyA", "KeyS", "KeyD", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"]);
/** The stick: how far the thumb travels, and how little of it counts as nothing. */
const STICK_R = 56;
const DEAD = 0.14;
export const COARSE = matchMedia("(pointer: coarse)").matches;

const MARK_WORDS: Record<Mark, { what: string; act: string }> = {
  board: { what: "Notice board", act: "Every open table" },
  well: { what: "The well", act: "Test coins and gas" },
  stall: { what: "Mask stall", act: "Choose your mask" },
  hall: { what: "The elder's hut", act: "Go in · leaderboard and proof" },
  owl: { what: "The Owl's tree", act: "How Howl plays" },
};

function nearWords(n: Near, s: Stage): { what: string; act: string } | null {
  if (!n) return null;
  if (n.kind === "mark") return MARK_WORDS[n.mark];
  const r = s.rings.find((x) => x.id === n.id);
  if (!r) return null;
  const focused = r.id === s.table && s.mode === "filling";
  const taken = focused ? s.seats.filter((x) => x.taken).length : r.taken;
  const name = r.name || `Table #${r.id}`;
  const act = focused && s.me !== null ? "Your seat" : taken >= SEATS ? "Full" : "Take a seat";
  return { what: `${name} · ${taken}/${SEATS}`, act };
}

/** Who else is in the Hollow, or that they can't be reached. Nothing while joining: it's a blink. */
function CrowdLine({ c }: { c: CrowdLook | null }) {
  if (!c || c.link === "joining") return null;
  if (c.link === "lost") return <p className="hw-crowd hw-crowd-lost">Can&apos;t reach the other players right now. Trying again.</p>;
  const where = c.hollow > 1 ? `Hollow ${c.hollow}` : "the Hollow";
  return <p className="hw-crowd">{c.here <= 1 ? `Only you in ${where}` : `${c.here} in ${where}`}</p>;
}

/** What the keys do beyond walking: E uses what you're beside; the Night's Enter and T open the
 *  chat; the Hollow's 1 and 2 wave and bow. */
export interface Acts {
  use: () => void;
  chat: (() => boolean) | null;
  emotes: boolean;
}
const HOLLOW_ACTS: Acts = { use, chat: null, emotes: true };

/** Wires the keys, the pointer and the wheel to the scene's root while a place you can walk is showing. */
export function useControls(root: RefObject<HTMLDivElement | null>, on: boolean, stick: RefObject<HTMLDivElement | null>, acts: Acts = HOLLOW_ACTS) {
  useEffect(() => {
    const el = root.current;
    if (!el || !on) return;
    el.tabIndex = 0;

    const mine = (e: Event) => e.target === el;
    const onKey = (e: KeyboardEvent) => {
      if (!mine(e) || e.ctrlKey || e.metaKey || e.altKey) return;
      input.touch = false;
      const c = e.code;
      const act = c === "KeyE" || (c === "Enter" && !acts.chat);
      if (!stage.walking) {
        // a movement key on the focused scene starts walking: no need to click first, nor for E
        if (!MOVE.has(c) && !act) return;
        setWalking(true);
      }
      if (c === "Escape") {
        setWalking(false);
        e.preventDefault();
        return;
      }
      if (MOVE.has(c)) input.keys.add(c);
      else if (c === "ShiftLeft" || c === "ShiftRight") input.run = true;
      else if (act) {
        if (!e.repeat) acts.use();
      } else if ((c === "Enter" || c === "KeyT") && acts.chat) {
        if (!acts.chat()) return;
      } else if (c === "Digit1" && acts.emotes) emote(1);
      else if (c === "Digit2" && acts.emotes) emote(2);
      else return;
      e.preventDefault();
    };
    const onKeyUp = (e: KeyboardEvent) => {
      input.keys.delete(e.code);
      if (e.code === "ShiftLeft" || e.code === "ShiftRight") input.run = false;
    };
    const onBlur = () => {
      input.keys.clear();
      input.run = false;
      input.jx = input.jy = 0;
      // a panel opened from here keeps you walking: closing it brings the keys straight back
      if (!stage.panel) setWalking(false);
    };

    // one pointer looks, one (a thumb, on the left) steers
    let lookId = -1;
    let stickId = -1;
    let lx = 0;
    let ly = 0;
    let sx = 0;
    let sy = 0;
    let travelled = 0;
    const onControl = (e: PointerEvent) => !!(e.target as Element | null)?.closest?.("button, a, input, [data-hw-ui]");
    const showStick = (x: number, y: number, kx: number, ky: number, shown: boolean) => {
      const s = stick.current;
      if (!s) return;
      s.style.opacity = shown ? "1" : "0";
      s.style.transform = `translate(${x}px, ${y}px)`;
      const knob = s.firstElementChild as HTMLElement | null;
      if (knob) knob.style.transform = `translate(${kx}px, ${ky}px)`;
    };
    const onDown = (e: PointerEvent) => {
      if (onControl(e)) return;
      const box = el.getBoundingClientRect();
      const x = e.clientX - box.left;
      const y = e.clientY - box.top;
      if (e.pointerType === "touch") {
        input.touch = true;
        if (!stage.walking) return; // a tap names a figure, a drag scrolls the page
        if (x < box.width * 0.45 && stickId < 0) {
          stickId = e.pointerId;
          sx = x;
          sy = y;
          showStick(sx, sy, 0, 0, true);
        } else if (lookId < 0) {
          lookId = e.pointerId;
          lx = e.clientX;
          ly = e.clientY;
        } else return;
        el.setPointerCapture(e.pointerId);
        e.preventDefault();
        return;
      }
      if (e.button !== 0 && e.button !== 2) return;
      input.touch = false;
      lookId = e.pointerId;
      lx = e.clientX;
      ly = e.clientY;
      travelled = 0;
      el.setPointerCapture(e.pointerId);
    };
    const onMove = (e: PointerEvent) => {
      if (e.pointerId === stickId) {
        const box = el.getBoundingClientRect();
        let dx = e.clientX - box.left - sx;
        let dy = e.clientY - box.top - sy;
        const l = Math.hypot(dx, dy);
        if (l > STICK_R) {
          dx *= STICK_R / l;
          dy *= STICK_R / l;
        }
        const m = Math.min(1, l / STICK_R);
        const k = m < DEAD ? 0 : (m - DEAD) / (1 - DEAD) / Math.max(m, 1e-6);
        input.jx = (dx / STICK_R) * k;
        input.jy = (-dy / STICK_R) * k;
        showStick(sx, sy, dx, dy, true);
        return;
      }
      if (e.pointerId !== lookId) return;
      const dx = e.clientX - lx;
      const dy = e.clientY - ly;
      lx = e.clientX;
      ly = e.clientY;
      travelled += Math.abs(dx) + Math.abs(dy);
      if (e.pointerType === "touch" || travelled > 4) look(dx, dy, e.pointerType === "touch");
    };
    const onUp = (e: PointerEvent) => {
      if (e.pointerId === stickId) {
        stickId = -1;
        input.jx = input.jy = 0;
        showStick(sx, sy, 0, 0, false);
      }
      if (e.pointerId === lookId) {
        lookId = -1;
        // a click, not a drag, on the scene: walk
        if (e.type === "pointerup" && e.pointerType !== "touch" && travelled <= 4) {
          el.focus({ preventScroll: true });
          if (!stage.walking) setWalking(true);
        }
      }
    };
    const onWheel = (e: WheelEvent) => {
      if (!stage.walking) return; // the page scrolls past the scene until you're in it
      zoom(e.deltaY);
      e.preventDefault();
    };
    const onMenu = (e: MouseEvent) => {
      if (stage.walking) e.preventDefault();
    };

    el.addEventListener("keydown", onKey);
    el.addEventListener("keyup", onKeyUp);
    el.addEventListener("blur", onBlur);
    el.addEventListener("pointerdown", onDown);
    el.addEventListener("pointermove", onMove);
    el.addEventListener("pointerup", onUp);
    el.addEventListener("pointercancel", onUp);
    el.addEventListener("wheel", onWheel, { passive: false });
    el.addEventListener("contextmenu", onMenu);
    return () => {
      el.removeEventListener("keydown", onKey);
      el.removeEventListener("keyup", onKeyUp);
      el.removeEventListener("blur", onBlur);
      el.removeEventListener("pointerdown", onDown);
      el.removeEventListener("pointermove", onMove);
      el.removeEventListener("pointerup", onUp);
      el.removeEventListener("pointercancel", onUp);
      el.removeEventListener("wheel", onWheel);
      el.removeEventListener("contextmenu", onMenu);
      el.removeAttribute("tabindex");
      onBlur();
      setWalking(false);
    };
  }, [root, on, stick, acts]);
}

export function HollowOverlay({ root, on }: { root: RefObject<HTMLDivElement | null>; on: boolean }) {
  const s = useStage();
  const stick = useRef<HTMLDivElement>(null);
  useControls(root, on, stick);
  // the panel closes back onto the scene, keys and all
  const hadPanel = useRef(false);
  useEffect(() => {
    if (hadPanel.current && !s.panel && s.walking) root.current?.focus({ preventScroll: true });
    hadPanel.current = !!s.panel;
  }, [s.panel, s.walking, root]);
  if (!on) return null;

  const near = nearWords(s.near, s);
  const start = () => {
    root.current?.focus({ preventScroll: true });
    setWalking(true);
  };
  const stop = () => {
    setWalking(false);
    root.current?.blur();
  };
  const walking = s.walking;
  const touchy = COARSE || input.touch;

  return (
    <>
      <div className={`hw-stick`} ref={stick} aria-hidden="true">
        <span />
      </div>

      <div className="hw-foot" data-hw-ui>
        {near && (
          <button type="button" className="hw-near" onClick={() => use()}>
            {!touchy && <kbd>E</kbd>}
            <span className="hw-near-what">{near.what}</span>
            <span className="hw-near-act">{near.act}</span>
          </button>
        )}
        {!walking && (
          <button type="button" className="hw-walk" onClick={start}>
            {touchy ? "Walk around" : "Click to walk around"}
          </button>
        )}
      </div>

      <CrowdLine c={s.crowd} />
      {walking && !touchy && (
        <p className="hw-help" data-hw-ui>
          <kbd>WASD</kbd> walk · <kbd>Shift</kbd> run · drag to look · <kbd>E</kbd> use · <kbd>1</kbd> wave · <kbd>2</kbd> bow ·{" "}
          <kbd>Esc</kbd> stop
        </p>
      )}
      {walking && touchy && (
        <div className="hw-acts" data-hw-ui>
          <button type="button" onClick={() => emote(1)}>Wave</button>
          <button type="button" onClick={() => emote(2)}>Bow</button>
          <button type="button" className="hw-done" onClick={stop}>Done</button>
        </div>
      )}
    </>
  );
}

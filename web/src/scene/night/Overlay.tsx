// The Night's walking controls over the full-window square: what E would do where you stand, a word
// when something can't be done from there, and the stick and keys the Hollow uses.
//
// You don't have to walk: tapping someone from your log picks them, and the card chip opens your
// card from anywhere. Walking is how you get close enough to read someone, and how you get to
// your door.
import { useEffect, useMemo, useRef, type RefObject } from "react";
import { COARSE, useControls, type Acts } from "../hollow/Overlay.tsx";
import { input, setWalking } from "../hollow/walk.ts";
import { useStage, type Stage } from "../stage.ts";
import { focusChat } from "./Hud.tsx";
import { nightUse } from "./walk.ts";

const seatNo = (i: number): string => String(i + 1).padStart(2, "0");

/** Why the others can't see you walk, when they can't. Null when they can, or it doesn't matter yet. */
function linkWords(s: Stage): string | null {
  if (!s.standing && !s.walking) return null;
  if (s.nightLink === "down") return "Lost the square's live link. Until it's back the others see you on your log. Reconnecting…";
  if (s.nightLink !== "watching") return null;
  switch (s.nightWhy) {
    case "no_proof":
      return "The others can't see you walk: this browser isn't logged in with the X account that holds your seat. You can still pick and seal from here.";
    case "not_seated":
      return "The others can't see you walk: the square couldn't match this browser to your seat. Trying again.";
    case "chain":
      return "The others can't see you walk yet: the chain didn't answer. Trying again.";
    case "bad_clock":
      return "The others can't see you walk: this device's clock is more than five minutes out. Set it to the right time.";
    default:
      return null;
  }
}

function nearWords(s: Stage): { what: string; act: string } | null {
  const n = s.nightNear;
  if (!n) return null;
  if (n.kind === "door") return { what: "Your hut", act: s.card === "sealed" ? "Go in · read your card" : "Go in" };
  if (n.kind === "log") return { what: "Your log", act: "Sit down" };
  const seat = s.seats[n.seat];
  const name = seat?.name ?? (seat?.bot ? "Bot" : "");
  return { what: `${seatNo(n.seat)} ${name}`.trim(), act: s.target === n.seat ? "Not this one" : "Accuse" };
}

export function NightOverlay({ root, on }: { root: RefObject<HTMLDivElement | null>; on: boolean }) {
  const s = useStage();
  const stick = useRef<HTMLDivElement>(null);
  const acts = useMemo<Acts>(() => ({ use: nightUse, chat: focusChat, emotes: false }), []);
  useControls(root, on, stick, acts);
  // the square takes the keys as it opens: W stands you up, E uses, Enter talks
  useEffect(() => {
    if (on) root.current?.focus({ preventScroll: true });
  }, [on, root]);
  if (!on) return null;

  const near = nearWords(s);
  const link = linkWords(s);
  const touchy = COARSE || input.touch;
  const walking = s.walking;
  const start = () => {
    root.current?.focus({ preventScroll: true });
    setWalking(true);
  };
  const stop = () => {
    setWalking(false);
    root.current?.blur();
  };

  return (
    <>
      <div className="hw-stick" ref={stick} aria-hidden="true">
        <span />
      </div>
      <div className="hw-foot nt-foot" data-hw-ui>
        {link && (
          <p className="nt-note" role="status">
            {link}
          </p>
        )}
        {s.nightNote && (
          <p className="nt-note" role="status">
            {s.nightNote}
          </p>
        )}
        {near && (
          <button type="button" className="hw-near" onClick={nightUse}>
            {!touchy && <kbd>E</kbd>}
            <span className="hw-near-what">{near.what}</span>
            <span className="hw-near-act">{near.act}</span>
          </button>
        )}
        {!walking && (
          <button type="button" className="hw-walk" onClick={start}>
            {touchy ? "Walk the square" : s.standing ? "Click to keep walking" : "Click to walk the square"}
          </button>
        )}
        {walking && touchy && (
          <button type="button" className="hw-walk" onClick={stop}>
            Done
          </button>
        )}
      </div>
      {walking && !touchy && (
        <p className="hw-help" data-hw-ui>
          <kbd>WASD</kbd> walk · <kbd>Shift</kbd> run · drag to look · <kbd>E</kbd> accuse, read, sit · <kbd>Enter</kbd> talk ·{" "}
          <kbd>Esc</kbd> stop
        </p>
      )}
    </>
  );
}

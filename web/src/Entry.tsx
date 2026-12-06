import { useEffect, useRef, useState } from "react";
import { ART } from "./art.ts";

/* The entry: a dark screen, the owl, and a glow that rises until the site is behind it.
 *
 * Rockstar's version works because the logo is barely there at first -- you lean in, and the
 * site rewards the lean. Copying the glow without copying that restraint gives you a splash
 * screen, which is a different and much worse thing. So this starts at 6% opacity and takes
 * its time, and the keyhole in the owl's chest is the last thing to light.
 *
 * The phases are a state machine rather than a pile of setTimeouts because the sequence can be
 * cut short -- a click or a key -- and every one of those has to leave the
 * screen in a consistent place instead of racing whichever timers happen to still be pending.
 */
type Phase = "dark" | "wake" | "burn" | "open" | "gone";

const TIMING: Record<Exclude<Phase, "gone">, number> = {
  dark: 420,   // long enough to read as deliberate, short enough not to look broken
  wake: 1500,  // the owl fades up out of nothing
  burn: 1250,  // the eyes and the keyhole take the light
  open: 900,   // the glow swallows the screen and the site is underneath
};

/* It plays on every load, refreshes included: it is the front door, and you asked for it every
 * time. What keeps that from becoming a wall is the skip (any click, tap or Esc), which cuts
 * straight to the open phase. */

export function Entry({ onDone }: { onDone: () => void }) {
  const [phase, setPhase] = useState<Phase>("dark");
  const done = useRef(false);

  // One ref, set by whichever path finishes first, so a skip and a natural finish cannot both
  // fire onDone and mount the site twice.
  const finish = useRef(() => {
    if (done.current) return;
    done.current = true;
    onDone();
  });

  useEffect(() => {
    const order: Phase[] = ["dark", "wake", "burn", "open", "gone"];
    const timers: number[] = [];
    let at = 0;
    for (let i = 0; i < order.length - 1; i++) {
      at += TIMING[order[i] as Exclude<Phase, "gone">];
      const next = order[i + 1] as Phase;
      timers.push(window.setTimeout(() => {
        if (next === "gone") finish.current();
        else setPhase(next);
      }, at));
    }

    // A skip, because the tenth time through a front door is a wall. Enter and Space are
    // deliberately NOT bound: they activate the focused button once the site is up, and a key
    // held down through the transition would otherwise skip the entry and press "Play game".
    const skip = () => { timers.forEach(clearTimeout); setPhase("open"); window.setTimeout(finish.current, 420); };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") skip(); };
    window.addEventListener("keydown", onKey);
    window.addEventListener("pointerdown", skip);

    return () => {
      timers.forEach(clearTimeout);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("pointerdown", skip);
    };
  }, []);

  return (
    <div className={`entry entry-${phase}`} aria-hidden="true">
      <div className="entry-stage">
        <img className="entry-owl" src={ART.owl} alt="" draggable={false} />
        {/* The keyhole glow is its own layer sitting over the owl's chest, so it can brighten
          * on its own schedule after the eyes do. Painted, not masked: the source art already
          * has the keyhole cut, and a radial gradient through it reads as light behind the bird. */}
        <div className="entry-keyhole" />
      </div>
      <div className="entry-word">HOWL</div>
      <div className="entry-skip">press esc to skip</div>
    </div>
  );
}

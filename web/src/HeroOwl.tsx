import { useEffect, useRef, type MutableRefObject } from "react";
import { ART } from "./art.ts";

/* The Owl in the hero: the one thing on the page you can touch.
 *
 *   hover / drag  -- it turns its head after you, in 3D
 *   press         -- it hunkers down
 *   tap           -- it takes off: crouch, a burst of feathers, wings open, gone over the top
 *                    of the screen, a beat of empty sky, then it glides back in and lands
 *   scroll        -- it takes off and leaves the way you are going, and comes back if you
 *                    scroll back up
 *
 * There are two drawings of the bird -- perched (a close bust) and flying (the full wingspan
 * from the turnaround sheet) -- and they are not the same scale or the same angle, so they can
 * never be lined up for a clean crossfade. The swap is therefore hidden inside a movement: it
 * happens during the crouch-and-burst on a tap, and on scroll the bird is already pulling away
 * and shrinking when the wings open. The eye takes "it spread its wings and went" over the two
 * frames, which is all a flipbook ever asked of it.
 *
 * Everything runs in one requestAnimationFrame loop writing transforms straight to the DOM. None
 * of it goes through React state: a re-render sixty times a second to move one bird is how a
 * hero section ends up being the slowest thing on the page.
 */

const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x));

// The tap flight, in seconds from the tap.
const CROUCH = 0.22;      // gather
const GONE = 1.2;         // off the top of the screen by here
const BACK = 1.85;        // starts gliding back in
const LAND = 2.95;        // touches down
const DONE = 3.6;         // settled; the next tap is listened to again

export function HeroOwl({ boxRef }: {
  /** Handed the bird's resting box, so the village behind it knows not to put a speaker there. */
  boxRef?: MutableRefObject<HTMLElement | null>;
}) {
  const wrap = useRef<HTMLDivElement | null>(null);
  const body = useRef<HTMLDivElement | null>(null);
  const tilt = useRef<HTMLDivElement | null>(null);
  const perch = useRef<HTMLImageElement | null>(null);
  const fly = useRef<HTMLImageElement | null>(null);
  const key = useRef<HTMLSpanElement | null>(null);
  const halo = useRef<HTMLDivElement | null>(null);
  const launch = useRef<() => void>(() => {});

  // The lamp is drawn in CSS and the bird is a 1024px image, so on a slow phone the lamp would
  // arrive first and hang in the sky on its own. The bird's layers stay hidden until the drawing
  // is decoded; a broken image still lets them show rather than leaving an empty corner forever.
  useEffect(() => {
    const W = wrap.current, P = perch.current;
    if (!W || !P) return;
    const show = () => W.classList.add("ready");
    if (P.complete) { show(); return; }
    P.addEventListener("load", show, { once: true });
    P.addEventListener("error", show, { once: true });
    return () => { P.removeEventListener("load", show); P.removeEventListener("error", show); };
  }, []);

  useEffect(() => {
    const W = wrap.current, B = body.current, T = tilt.current;
    const P = perch.current, F = fly.current, K = key.current, H = halo.current;
    if (!W || !B || !T || !P || !F || !K || !H) return;

    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const fine = window.matchMedia("(hover: hover) and (pointer: fine)").matches;

    if (still) {
      // No travel. A tap still answers -- the keyhole flares -- so the bird is not dead to the
      // touch, it just stays where it is.
      launch.current = () => {
        W.classList.remove("pulse");
        void W.offsetWidth;
        W.classList.add("pulse");
      };
      return;
    }

    // --- input ---
    let tx = 0, ty = 0;                // pointer, -1..1 around the bird
    let rx = 0, ry = 0;                // the tilt actually shown, eased towards it
    let press = 0, pressT = 0;
    let hover = 0, hoverT = 0;
    let ruffleAt = -10;                // a little shake when first touched

    const aim = (x: number, y: number) => {
      // The wrapper, not the tilting element: the wrapper never moves, so its box is stable
      // and reading it does not chase the transform this very handler is about to change.
      const r = W.getBoundingClientRect();
      const cx = r.left + r.width / 2, cy = r.top + r.height * 0.4;
      tx = clamp((x - cx) / (window.innerWidth * 0.45), -1, 1);
      ty = clamp((y - cy) / (window.innerHeight * 0.45), -1, 1);
    };
    const onMove = (e: PointerEvent) => aim(e.clientX, e.clientY);
    if (fine) window.addEventListener("pointermove", onMove, { passive: true });

    const hit = W.querySelector<HTMLElement>(".howl-owl-hit");
    const onDown = (e: PointerEvent) => {
      pressT = 1;
      ruffleAt = performance.now() / 1000;
      if (!fine) aim(e.clientX, e.clientY);
    };
    const onDrag = (e: PointerEvent) => { if (!fine && pressT) aim(e.clientX, e.clientY); };
    const onUp = () => { pressT = 0; if (!fine) { tx = 0; ty = 0; } };
    const onEnter = () => { hoverT = 1; ruffleAt = performance.now() / 1000; };
    const onLeave = () => { hoverT = 0; pressT = 0; };
    hit?.addEventListener("pointerdown", onDown);
    hit?.addEventListener("pointermove", onDrag);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    if (fine) {
      hit?.addEventListener("pointerenter", onEnter);
      hit?.addEventListener("pointerleave", onLeave);
    }

    // --- the tap flight ---
    let flightAt = -1;
    const burst = () => {
      // Feathers and embers shaken loose at take-off. Real DOM nodes with a one-shot keyframe,
      // removed when they finish: a dozen elements for a second is cheaper than a second canvas.
      const r = W.getBoundingClientRect();
      for (let i = 0; i < 14; i++) {
        const f = document.createElement("span");
        const ember = i % 3 === 0;
        f.className = ember ? "howl-ember" : "howl-feather";
        const a = Math.PI * (0.15 + Math.random() * 0.7);
        const d = r.width * (0.25 + Math.random() * 0.4);
        f.style.setProperty("--dx", `${Math.cos(a) * d}px`);
        f.style.setProperty("--dy", `${Math.sin(a) * d * 0.6 + r.width * 0.15}px`);
        f.style.setProperty("--r", `${(Math.random() - 0.5) * 540}deg`);
        f.style.setProperty("--d", `${900 + Math.random() * 700}ms`);
        f.style.left = `${40 + Math.random() * 30}%`;
        f.style.top = `${45 + Math.random() * 20}%`;
        f.addEventListener("animationend", () => f.remove(), { once: true });
        W.appendChild(f);
      }
    };
    let burstDone = false;
    let clear = 600;
    launch.current = () => {
      const now = performance.now() / 1000;
      if (flightAt >= 0 && now - flightAt < DONE) return;   // already in the air
      if (scrollP > 0.35) return;                            // already leaving on its own
      flightAt = now;
      burstDone = false;
      // Far enough that the whole bird is clear of the top of the viewport wherever it sits.
      clear = W.getBoundingClientRect().bottom + 160;
      W.classList.add("flying");
    };

    // --- scroll ---
    let scrollP = 0;
    let heroH = window.innerHeight;
    const measure = () => {
      const hero = W.closest<HTMLElement>(".hero");
      heroH = hero ? hero.offsetHeight : window.innerHeight;
    };
    measure();
    window.addEventListener("resize", measure);

    // --- the loop ---
    let raf = 0;
    let running = false;
    let last = performance.now() / 1000;
    const t0 = last;

    const frame = () => {
      const now = performance.now() / 1000;
      const dt = Math.min(0.05, now - last);
      last = now;
      const t = now - t0;
      const ease = (k: number) => 1 - Math.exp(-dt * k);

      scrollP = clamp(window.scrollY / (heroH * 0.85), 0, 1);

      rx += (ty * -9 - rx) * ease(6);
      ry += (tx * 13 - ry) * ease(6);
      press += (pressT - press) * ease(16);
      hover += (hoverT - hover) * ease(8);

      // --- resting life: breathing, a slow bob, a shake when touched ---
      let x = 0;
      let y = Math.sin(t * 1.15) * 5;
      let rot = Math.sin(t * 0.7) * 0.8;
      let sx = 1 + Math.sin(t * 1.9) * 0.006 + hover * 0.025;
      let sy = 1 + Math.sin(t * 1.9 + 0.4) * 0.01 + hover * 0.025;
      const rd = now - ruffleAt;
      if (rd < 1) rot += Math.sin(rd * 26) * Math.exp(-rd * 5) * 4;
      sx *= 1 + press * 0.05;
      sy *= 1 - press * 0.08;
      y += press * 10;

      // --- wings: how much of the flying drawing is showing ---
      let wings = 0;
      let flapRate = 5.2;
      let flapAmp = 1;

      // --- tap flight ---
      const vh = window.innerHeight, vw = window.innerWidth;
      if (flightAt >= 0) {
        const u = now - flightAt;
        if (u >= DONE) {
          flightAt = -1;
          W.classList.remove("flying");
        } else if (u < CROUCH) {
          const c = smooth(0, CROUCH, u);
          sx *= 1 + 0.07 * c;
          sy *= 1 - 0.12 * c;
          y += 16 * c;
        } else if (u < GONE) {
          if (!burstDone) { burstDone = true; burst(); }
          const k = (u - CROUCH) / (GONE - CROUCH);
          const up = k * k * (2.2 - 1.2 * k);            // a hard push off, still accelerating
          y += -clear * up;
          x += Math.sin(k * Math.PI) * -70 + k * 90;
          rot += Math.sin(k * Math.PI * 2) * 7;
          const sc = 1 - 0.32 * k;
          sx *= sc; sy *= sc;
          wings = smooth(CROUCH - 0.04, CROUCH + 0.1, u);
        } else if (u < BACK) {
          y += -clear * 1.2;                               // somewhere above the page
          wings = 1;
        } else if (u < LAND) {
          const m = (u - BACK) / (LAND - BACK);
          const e = 1 - Math.pow(1 - m, 3);                 // a glide, braking as it comes in
          y += -clear * (1 - e);
          x += -Math.min(260, vw * 0.25) * (1 - e) + Math.sin(m * Math.PI) * 30;
          rot += (1 - e) * -14;
          const sc = 0.68 + 0.32 * e;
          sx *= sc; sy *= sc;
          wings = 1 - smooth(0.82, 1, m);
          flapRate = 2.4;                                  // gliding: slow, shallow beats
          flapAmp = 0.45 * (1 - m * 0.6);
        } else {
          // Touchdown: a damped bounce and a squash, the way something with weight lands.
          const d = u - LAND;
          y += -Math.exp(-d * 6.5) * Math.sin(d * 17) * 12;
          const sq = Math.exp(-d * 8);
          sx *= 1 + 0.06 * sq;
          sy *= 1 - 0.09 * sq;
        }
      }

      // --- scroll flight: it leaves the way you are going, and comes back if you return ---
      const take = smooth(0.04, 0.16, scrollP);
      const lift = smooth(0.06, 0.95, scrollP);
      if (take > 0) {
        wings = Math.max(wings, take);
        x += -lift * vw * 0.3;
        y += -lift * vh * 0.55 + take * -10;
        rot += -lift * 16;
        const sc = 1 - 0.38 * lift;
        sx *= sc; sy *= sc;
      }

      // A flapping bird bobs with its wingbeat: down on the downstroke.
      const beat = Math.sin(t * Math.PI * 2 * flapRate);
      y += wings * beat * 5 * flapAmp;

      B.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0) rotate(${rot.toFixed(2)}deg) scale(${sx.toFixed(4)}, ${sy.toFixed(4)})`;
      T.style.transform = `rotateX(${rx.toFixed(2)}deg) rotateY(${ry.toFixed(2)}deg)`;

      // Perched drawing: shrinks a little as it gives way, so the swap reads as the bird pulling
      // its head in to open its wings rather than one picture dissolving into another.
      P.style.opacity = (1 - wings).toFixed(3);
      P.style.transform = `scale(${(1 - wings * 0.22).toFixed(4)})`;
      // Flying drawing: the wingbeat is a horizontal squash -- seen head-on, a wing on the
      // downstroke is a shorter wing.
      const flap = wings * flapAmp * (0.5 + 0.5 * beat);
      F.style.opacity = wings.toFixed(3);
      F.style.transform = `scale(${(0.86 + wings * 0.14 - flap * 0.16).toFixed(4)}, ${(0.86 + wings * 0.14 + flap * 0.03).toFixed(4)})`;
      K.style.opacity = ((1 - wings) * (0.72 + 0.28 * Math.sin(t * 2.4) + hover * 0.3)).toFixed(3);
      H.style.opacity = ((1 - lift) * (0.75 + 0.15 * Math.sin(t * 0.9) + hover * 0.25)).toFixed(3);

      raf = requestAnimationFrame(frame);
    };

    const play = () => {
      if (running) return;
      running = true;
      last = performance.now() / 1000;
      raf = requestAnimationFrame(frame);
    };
    const pause = () => { running = false; cancelAnimationFrame(raf); };

    // The bird is part of the hero; once the hero is scrolled well past, nothing here can be
    // seen and the loop stops. It is the hero section that is observed, not the bird, because
    // on scroll the bird deliberately leaves its own box.
    const hero = W.closest(".hero");
    const io = new IntersectionObserver(([e]) => { if (e?.isIntersecting && !document.hidden) play(); else pause(); });
    if (hero) io.observe(hero);
    const onVis = () => { if (document.hidden) pause(); else play(); };
    document.addEventListener("visibilitychange", onVis);
    play();

    return () => {
      pause();
      io.disconnect();
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener("resize", measure);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      hit?.removeEventListener("pointerdown", onDown);
      hit?.removeEventListener("pointermove", onDrag);
      hit?.removeEventListener("pointerenter", onEnter);
      hit?.removeEventListener("pointerleave", onLeave);
    };
  }, []);

  return (
    <div className="howl-owl" ref={(el) => { wrap.current = el; if (boxRef) boxRef.current = el; }}>
      <div className="howl-owl-halo" ref={halo} aria-hidden="true" />
      <div className="howl-owl-body" ref={body}>
        <div className="howl-owl-tilt" ref={tilt}>
          <img className="howl-owl-fly" ref={fly} src={ART.char.owlFly} alt="" draggable={false} />
          <img className="howl-owl-perch" ref={perch} src={ART.char.owlPerch} alt="" draggable={false} />
          <span className="howl-owl-key" ref={key} aria-hidden="true" />
          {/* The hit area is the bird's head and chest, not the square image box -- tapping the
            * empty sky beside its ear should not launch it. */}
          <button
            type="button"
            className="howl-owl-hit"
            aria-label="The Owl. Tap it and it takes flight."
            onClick={() => launch.current()}
          />
        </div>
      </div>
    </div>
  );
}

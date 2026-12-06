import { useEffect, useRef, type RefObject } from "react";
import { ART } from "./art.ts";

/* The hero's moving picture: the village around its fire, talking.
 *
 * The plate is one still painting, so the conversation is made the way 2.5D film work makes it.
 * Each head is lifted off the plate into its own feathered sprite once, at load. Every frame the
 * plate is drawn, then each head is drawn again on top of itself, rotated a few degrees about its
 * own neck. The original head underneath is covered by the copy of itself, and the feathered edge
 * hides the seam. At these angles -- two to three degrees -- the eye reads it as a person moving,
 * never as a cut-out sliding about.
 *
 * Whoever is speaking bobs and gestures with their head; everyone else turns towards them. The
 * line they are saying types out beside them as a subtitle, at roughly the pace of speech, so the
 * motion has a reason. The lines are the game's own rules said out loud -- the first moon is
 * worth the most, the Owl is listening, dawn tells -- which is the one thing a picture of people
 * arguing round a fire can teach someone before they have read a word of the page.
 */

const PW = 1920;   // plate, native pixels
const PH = 1280;

interface Seat {
  readonly id: string;
  readonly name: string;
  /** Head centre and half-size in plate pixels. Measured off a 40px grid laid over the plate;
   *  the half-size includes a margin of background for the feather to fade through. */
  readonly x: number;
  readonly y: number;
  readonly rx: number;
  readonly ry: number;
}

const SEATS: readonly Seat[] = [
  { id: "bone",  name: "The Spiral Bone",    x: 462,  y: 675, rx: 46, ry: 56 },
  { id: "hare",  name: "The Moon Hare",      x: 587,  y: 628, rx: 48, ry: 66 },
  { id: "stag",  name: "The Stag",           x: 722,  y: 618, rx: 56, ry: 60 },
  { id: "pale",  name: "The Pale Mask",      x: 892,  y: 638, rx: 40, ry: 46 },
  { id: "grin",  name: "The Grinning Mask",  x: 1055, y: 632, rx: 40, ry: 46 },
  { id: "hood",  name: "The Red Hood",       x: 1185, y: 630, rx: 40, ry: 56 },
  { id: "ram",   name: "The Straw Ram",      x: 1310, y: 645, rx: 66, ry: 56 },
  { id: "sun",   name: "The Gilded Sun",     x: 1450, y: 662, rx: 66, ry: 64 },
  { id: "crown", name: "The Crowned",        x: 620,  y: 768, rx: 52, ry: 54 },
  { id: "near",  name: "The Hood Nearest You", x: 812, y: 810, rx: 54, ry: 48 },
  // The one in the front row with its back to us has two pointed ears under its hood. It is in
  // the painting; the script only notices it.
  { id: "ears",  name: "The One With Ears",  x: 1027, y: 811, rx: 50, ry: 46 },
  { id: "lamp",  name: "The Lamplighter",    x: 1242, y: 765, rx: 46, ry: 52 },
];

/** Who says what to whom. Read in order, skipping anyone the layout is currently covering. */
const SCRIPT: readonly { who: string; to: string; line: string }[] = [
  { who: "stag",  to: "hare",  line: "Where were you when the moon rose?" },
  { who: "hare",  to: "stag",  line: "Here. By the fire. Ask anyone." },
  { who: "pale",  to: "grin",  line: "Two of us are lying. That is all we know." },
  { who: "ears",  to: "pale",  line: "So vote. Dawn will tell." },
  { who: "grin",  to: "ears",  line: "That is exactly what a wolf would say." },
  { who: "ram",   to: "grin",  line: "I was watching the Sun, not you." },
  { who: "sun",   to: "ram",   line: "Then nobody was watching the Stag." },
  { who: "hood",  to: "pale",  line: "Quiet. The Owl is listening." },
  { who: "bone",  to: "stag",  line: "Name one, then. Go on." },
  { who: "lamp",  to: "bone",  line: "Not yet. Not until the second moon." },
  { who: "crown", to: "lamp",  line: "Wait, and naming them is worth less." },
  { who: "near",  to: "ears",  line: "Why do you sit so close to the fire?" },
];

const FIRE = { x: 965, y: 760 };   // the base of the flames, plate pixels

interface Ember { x: number; y: number; vx: number; vy: number; age: number; life: number; r: number; seed: number }

const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

export function Village({ avoid = [] }: {
  /** Elements laid over the canvas (the copy, the owl). A villager whose head is under one of
   *  them still breathes, but is never given a line -- a subtitle under the headline is noise. */
  avoid?: readonly RefObject<HTMLElement | null>[];
}) {
  const ref = useRef<HTMLCanvasElement | null>(null);
  // Kept in a ref so a parent re-render cannot restart the canvas loop.
  const avoidRef = useRef(avoid);
  avoidRef.current = avoid;

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d", { alpha: false });
    if (!ctx) return;

    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const img = new Image();
    img.decoding = "async";
    img.src = ART.scene.village;

    let ready = false;
    let sprites: HTMLCanvasElement[] = [];
    let alive = true;
    let running = false;
    let frame = 0;

    // One sprite per head: the patch of plate under the head, faded to nothing at its rim.
    const cut = () => {
      sprites = SEATS.map((s) => {
        const w = s.rx * 2, h = s.ry * 2;
        const c = document.createElement("canvas");
        c.width = w; c.height = h;
        const g = c.getContext("2d");
        if (!g) return c;
        g.drawImage(img, s.x - s.rx, s.y - s.ry, w, h, 0, 0, w, h);
        g.globalCompositeOperation = "destination-in";
        g.save();
        g.translate(s.rx, s.ry);
        g.scale(1, s.ry / s.rx);
        const f = g.createRadialGradient(0, 0, 0, 0, 0, s.rx);
        f.addColorStop(0, "rgba(0,0,0,1)");
        f.addColorStop(0.58, "rgba(0,0,0,1)");
        f.addColorStop(1, "rgba(0,0,0,0)");
        g.fillStyle = f;
        g.fillRect(-s.rx, -s.rx, w, w);
        g.restore();
        return c;
      });
    };
    img.onload = () => { cut(); ready = true; if (still) paint(performance.now()); };

    // --- sizing ---
    let dpr = 1, W = 0, H = 0;
    const size = () => {
      // 2x on a laptop, 1.5x on a phone: the plate is soft painted art, and the difference
      // between 1.5 and 3 on a 390px screen is a hot phone, not a sharper picture.
      dpr = Math.min(window.devicePixelRatio || 1, window.innerWidth < 720 ? 1.5 : 2);
      W = Math.round(canvas.clientWidth * dpr);
      H = Math.round(canvas.clientHeight * dpr);
      canvas.width = W;
      canvas.height = H;
      if (still) paint(performance.now());
    };
    const ro = new ResizeObserver(size);
    ro.observe(canvas);

    // --- pointer parallax (fine pointers only; a phone has nothing to hover with) ---
    const fine = window.matchMedia("(hover: hover) and (pointer: fine)").matches;
    let pxT = 0, pyT = 0, px = 0, py = 0;
    const onMove = (e: PointerEvent) => {
      pxT = (e.clientX / window.innerWidth - 0.5) * 2;
      pyT = (e.clientY / window.innerHeight - 0.5) * 2;
    };
    if (fine && !still) window.addEventListener("pointermove", onMove, { passive: true });

    // --- per-head state ---
    const ang = new Float32Array(SEATS.length);     // smoothed look angle
    const talk = new Float32Array(SEATS.length);    // 0..1, how much this head is speaking
    const phase = SEATS.map((_, i) => i * 1.7 + 0.4);
    const idx = new Map(SEATS.map((s, i) => [s.id, i]));

    // --- the conversation ---
    let line = -1;
    let lineStart = 0;
    let lineEnd = 0;
    let speaker = -1;
    let addressee = -1;
    let lineDx = 0;   // the subtitle centre's offset from the speaker's head, fixed per line

    // Plate transform for the current frame, shared by the heads, the fire and the subtitles.
    let s = 1, ox = 0, oy = 0;

    // Where line n would be written if seat i said it, as the subtitle centre's offset from the
    // head in canvas pixels, or null if there is nowhere clear to write it.
    //
    // The whole measured box is tested -- name tag, the line, the hairline down to the head --
    // not just the head. A centred line runs a long way past its speaker, and testing only the
    // head is how "That is exactly what a wolf would say" ended up written under the Owl. If the
    // centred box is blocked the line is tried hanging off to either side of the head instead,
    // and the speaker is only skipped when all three are blocked.
    //
    // Measured once, when the line starts; the paint keeps the same offset from the head, so the
    // page is never asked for a layout from inside the animation loop.
    const place = (i: number, n: number): number | null => {
      const seat = SEATS[i], l = SCRIPT[n];
      if (!seat || !l) return null;
      const hx = ox + seat.x * s;
      const hy = oy + seat.y * s;
      const top = oy + (seat.y - seat.ry * 0.85) * s;
      const small = W / dpr < 720;
      const q = (small ? 13 : 15) * dpr;
      const tag = (small ? 9 : 10) * dpr;
      const pad = 14 * dpr;
      ctx.font = `500 ${q}px "DM Sans Variable", system-ui, sans-serif`;
      const w = ctx.measureText(`“${l.line}”`).width;
      const baseY = top - 26 * dpr;
      const y0 = baseY - q - tag - 10 * dpr;      // top of the name tag
      const y1 = baseY + 8 * dpr;                  // below the descenders
      if (hx < 24 * dpr || hx > W - 24 * dpr || y0 < 16 * dpr || hy > H - 20 * dpr) return null;
      if (w > W - pad * 2) return null;

      const box = canvas.getBoundingClientRect();
      const m = 18;
      const rects: [number, number, number, number][] = [];
      for (const r of avoidRef.current) {
        const el = r.current;
        if (!el) continue;
        const b = el.getBoundingClientRect();
        rects.push([
          (b.left - box.left - m) * dpr, (b.top - box.top - m) * dpr,
          (b.right - box.left + m) * dpr, (b.bottom - box.top + m) * dpr,
        ]);
      }
      const hit = (l0: number, r0: number, t0: number, b0: number) =>
        rects.some(([L, T, R, B]) => r0 > L && l0 < R && b0 > T && t0 < B);

      // The face and the hairline down to it are fixed by the plate; if they are covered, no
      // placement of the words can help.
      if (hit(hx - 6 * dpr, hx + 6 * dpr, baseY, hy)) return null;

      const lip = 22 * dpr;   // how far past the head a hanging line starts
      for (const want of [hx, hx + w / 2 - lip, hx - w / 2 + lip]) {
        const cx = Math.max(pad + w / 2, Math.min(W - pad - w / 2, want));
        if (!hit(cx - w / 2, cx + w / 2, y0, y1)) return cx - hx;
      }
      return null;
    };

    const nextLine = (t: number) => {
      for (let k = 1; k <= SCRIPT.length; k++) {
        const n = (line + k) % SCRIPT.length;
        const l = SCRIPT[n];
        if (!l) continue;
        const who = idx.get(l.who) ?? -1;
        const dx = who >= 0 ? place(who, n) : null;
        if (dx !== null) {
          line = n;
          lineDx = dx;
          speaker = who;
          addressee = idx.get(l.to) ?? -1;
          lineStart = t;
          // Long enough to read at a glance, scaled by length the way speech is.
          lineEnd = t + 1.6 + l.line.length * 0.055;
          return;
        }
      }
      speaker = -1;
      lineStart = t;
      lineEnd = t + 2;   // nobody visible: wait, and look again
    };

    // --- embers off the fire ---
    const embers: Ember[] = [];
    const maxEmbers = window.innerWidth < 720 ? 26 : 54;
    let spawnAcc = 0;
    const spawn = () => {
      embers.push({
        x: FIRE.x + (Math.random() - 0.5) * 120,
        y: FIRE.y - 40 - Math.random() * 90,
        vx: (Math.random() - 0.5) * 26,
        vy: -(48 + Math.random() * 70),
        age: 0,
        life: 2.4 + Math.random() * 3.2,
        r: 0.7 + Math.random() * 1.6,
        seed: Math.random() * 10,
      });
    };

    const start = performance.now();
    let last = start;
    // Fonts for the subtitles. Canvas falls back silently until a face is loaded, so ask for
    // them up front; until they land the subtitle draws in the fallback, which is fine.
    document.fonts?.load(`500 15px "DM Sans Variable"`).catch(() => {});
    document.fonts?.load(`400 10px "JetBrains Mono"`).catch(() => {});

    const paint = (now: number) => {
      const t = (now - start) / 1000;
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      if (!W || !H) return;

      ctx.fillStyle = "#0c0d10";
      ctx.fillRect(0, 0, W, H);
      if (!ready) return;

      // Plate placement: cover the canvas, then put the fire circle where the layout wants it.
      // Portrait screens are much narrower than the plate, so the circle is centred; landscape
      // screens see nearly all of it and only need the heads a touch below the middle.
      px += (pxT - px) * (1 - Math.exp(-dt * 3));
      py += (pyT - py) * (1 - Math.exp(-dt * 3));
      const breathe = still ? 0 : Math.sin(t * 0.09) * 0.008 + Math.sin(t * 0.041) * 0.006;
      const portrait = H > W;
      // Landscape: overscaled enough that there is plate to spare on the left, so the circle can
      // be slid right, out from under the headline. Portrait: the circle centred and high, above
      // the copy that fills the bottom of a phone.
      s = Math.max(W / PW, H / PH) * ((portrait ? 1.2 : 1.15) + breathe);
      const tx = portrait ? 0.5 : 0.6, ty = portrait ? 0.36 : 0.53;
      ox = tx * W - 960 * s - px * 14 * dpr;
      oy = ty * H - 690 * s - py * 9 * dpr;
      ox = Math.min(0, Math.max(W - PW * s, ox));
      oy = Math.min(0, Math.max(H - PH * s, oy));
      ctx.drawImage(img, ox, oy, PW * s, PH * s);

      // --- who is talking ---
      if (!still && t >= lineEnd + 0.55) nextLine(t);
      const speaking = !still && speaker >= 0 && t < lineEnd;

      // --- the heads ---
      for (let i = 0; i < SEATS.length; i++) {
        const seat = SEATS[i];
        const spr = sprites[i];
        if (!seat || !spr) continue;
        const ph = phase[i] ?? 0;
        const isSpeaker = speaking && i === speaker;
        // How much this head is talking, eased in and out so nobody snaps into a gesture.
        const tk = (talk[i] ?? 0) + ((isSpeaker ? 1 : 0) - (talk[i] ?? 0)) * (1 - Math.exp(-dt * 5));
        talk[i] = tk;

        // Everyone else turns towards the speaker; the one being spoken to turns further.
        let look = 0;
        if (speaking && !isSpeaker) {
          const sp = SEATS[speaker];
          if (sp) look = Math.sign(sp.x - seat.x) * (i === addressee ? 0.06 : 0.034);
        }
        if (isSpeaker && addressee >= 0) {
          const to = SEATS[addressee];
          if (to) look = Math.sign(to.x - seat.x) * 0.03;
        }
        const a0 = (ang[i] ?? 0) + (look - (ang[i] ?? 0)) * (1 - Math.exp(-dt * 2.6));
        ang[i] = a0;

        let a = a0;
        let dy = 0;
        if (!still) {
          // Breathing: everyone, all the time, never in step with each other.
          a += Math.sin(t * 0.62 + ph) * 0.007;
          dy += Math.sin(t * 0.9 + ph) * 0.9;
          // Speech: a fast irregular nod and a little bob, like a head that is making a point.
          a += tk * (Math.sin(t * 6.3 + ph) * 0.03 + Math.sin(t * 10.7 + ph * 2) * 0.016);
          dy -= tk * Math.abs(Math.sin(t * 5.1 + ph)) * 2.6;
        }

        // Pivot at the neck: the bottom of the patch, slightly inside it.
        const nx = ox + seat.x * s;
        const ny = oy + (seat.y + seat.ry * 0.78) * s;
        ctx.save();
        ctx.translate(nx, ny);
        ctx.rotate(a);
        ctx.translate(0, dy * s);
        ctx.drawImage(spr, -seat.rx * s, (-seat.ry - seat.ry * 0.78) * s, seat.rx * 2 * s, seat.ry * 2 * s);
        ctx.restore();

        // Firelight catches whoever is speaking.
        if (tk > 0.02) {
          const hx = ox + seat.x * s, hy = oy + seat.y * s;
          const g = ctx.createRadialGradient(hx, hy, 0, hx, hy, seat.rx * 1.7 * s);
          g.addColorStop(0, `rgba(242, 180, 67, ${0.17 * tk * (0.85 + 0.15 * Math.sin(t * 9))})`);
          g.addColorStop(1, "rgba(242, 180, 67, 0)");
          ctx.globalCompositeOperation = "lighter";
          ctx.fillStyle = g;
          ctx.fillRect(hx - seat.rx * 2 * s, hy - seat.rx * 2 * s, seat.rx * 4 * s, seat.rx * 4 * s);
          ctx.globalCompositeOperation = "source-over";
        }
      }

      // --- the fire breathes ---
      if (!still) {
        const flick = 0.55 + 0.25 * Math.sin(t * 2.3) + 0.12 * Math.sin(t * 5.7 + 1.3) + 0.08 * Math.sin(t * 11.1 + 2.7);
        const fx = ox + FIRE.x * s, fy = oy + FIRE.y * s;
        const g = ctx.createRadialGradient(fx, fy - 60 * s, 0, fx, fy - 60 * s, 520 * s);
        g.addColorStop(0, `rgba(255, 150, 60, ${0.16 * flick})`);
        g.addColorStop(0.5, `rgba(242, 120, 50, ${0.05 * flick})`);
        g.addColorStop(1, "rgba(242, 120, 50, 0)");
        ctx.globalCompositeOperation = "lighter";
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, W, H);

        // Embers: buoyant, wandering, and fading from gold to red as they cool.
        spawnAcc += dt * 16;
        while (spawnAcc > 1) { spawnAcc -= 1; if (embers.length < maxEmbers) spawn(); }
        for (let k = embers.length - 1; k >= 0; k--) {
          const e = embers[k];
          if (!e) continue;
          e.age += dt;
          if (e.age > e.life) { embers.splice(k, 1); continue; }
          e.vy -= 9 * dt;
          e.vx += Math.sin(e.age * 2.1 + e.seed) * 30 * dt;
          e.x += e.vx * dt;
          e.y += e.vy * dt;
          const life = e.age / e.life;
          const alpha = (1 - life) * Math.min(1, e.age * 4) * (0.7 + 0.3 * Math.sin(e.age * 13 + e.seed));
          const r = 255, gg = Math.round(200 - life * 120), b = Math.round(90 - life * 60);
          ctx.fillStyle = `rgba(${r}, ${gg}, ${b}, ${alpha})`;
          ctx.beginPath();
          ctx.arc(ox + e.x * s, oy + e.y * s, e.r * dpr, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.globalCompositeOperation = "source-over";
      }

      // --- the subtitle ---
      const l = SCRIPT[line];
      const sp = SEATS[speaker];
      if (!still && l && sp && speaker >= 0 && t < lineEnd + 0.5) {
        const fade = smooth(lineStart, lineStart + 0.35, t) * (1 - smooth(lineEnd, lineEnd + 0.5, t));
        const typed = Math.max(1, Math.floor(l.line.length * smooth(lineStart + 0.1, lineStart + 0.1 + l.line.length * 0.038, t)));
        const small = W / dpr < 720;
        const q = (small ? 13 : 15) * dpr;
        const tag = (small ? 9 : 10) * dpr;
        const hx = ox + sp.x * s;
        const top = oy + (sp.y - sp.ry * 0.85) * s;

        ctx.font = `500 ${q}px "DM Sans Variable", system-ui, sans-serif`;
        const full = `“${l.line}”`;
        const wFull = ctx.measureText(full).width;
        const pad = 14 * dpr;
        const cx = Math.max(pad + wFull / 2, Math.min(W - pad - wFull / 2, hx + lineDx));
        const baseY = top - 26 * dpr;

        ctx.globalAlpha = fade;
        // Hairline down to the speaker, so it is unambiguous which head the line belongs to.
        ctx.strokeStyle = "rgba(242, 180, 67, 0.55)";
        ctx.lineWidth = Math.max(1, dpr);
        ctx.beginPath();
        ctx.moveTo(hx, baseY + 8 * dpr);
        ctx.lineTo(hx, top - 4 * dpr);
        ctx.stroke();

        ctx.shadowColor = "rgba(0, 0, 0, 0.85)";
        ctx.shadowBlur = 14 * dpr;
        ctx.textBaseline = "alphabetic";
        ctx.textAlign = "left";
        ctx.fillStyle = "rgba(239, 232, 216, 0.96)";
        ctx.fillText(full.slice(0, typed + 1), cx - wFull / 2, baseY);

        ctx.font = `400 ${tag}px "JetBrains Mono", ui-monospace, monospace`;
        const name = sp.name.toUpperCase();
        // letterSpacing on a canvas context is recent; spaced by hand so it reads the same in
        // every browser that can run the rest of this.
        const spaced = name.split("").join(" ");
        const wName = ctx.measureText(spaced).width;
        ctx.fillStyle = "rgba(242, 180, 67, 0.95)";
        ctx.fillText(spaced, Math.max(pad, Math.min(W - pad - wName, cx - wFull / 2)), baseY - q - 4 * dpr);
        ctx.shadowBlur = 0;
        ctx.globalAlpha = 1;
      }
    };

    const loop = (now: number) => {
      if (!alive || !running) return;
      paint(now);
      frame = requestAnimationFrame(loop);
    };
    const play = () => { if (running || still) return; running = true; last = performance.now(); frame = requestAnimationFrame(loop); };
    const pause = () => { running = false; cancelAnimationFrame(frame); };

    // Only run while the hero is on screen and the tab is visible. A full-screen canvas left
    // animating under the rest of the page is the commonest reason a "premium" site runs hot.
    let visible = true;
    const io = new IntersectionObserver(([e]) => {
      visible = !!e?.isIntersecting;
      if (visible && !document.hidden) play(); else pause();
    });
    io.observe(canvas);
    const onVis = () => { if (document.hidden) pause(); else if (visible) play(); };
    document.addEventListener("visibilitychange", onVis);

    size();
    play();

    return () => {
      alive = false;
      pause();
      io.disconnect();
      ro.disconnect();
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener("pointermove", onMove);
    };
  }, []);

  return <canvas className="village" ref={ref} aria-hidden="true" />;
}

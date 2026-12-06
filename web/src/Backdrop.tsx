import { useEffect, useRef } from "react";

/* The motion background.
 *
 * Star Atlas runs video loops behind its sections. Video is the honest way to do it when you
 * have a render farm; we have stills, so the movement is made here instead: each plate drifts
 * and breathes on its own slow cycle, and a lantern-coloured pool flickers over it. The point
 * is that the frame is never completely still, which is what separates "a website with a big
 * picture" from "a website that is somewhere".
 *
 * It is canvas rather than CSS animation for one reason: the flicker has to be irregular. A CSS
 * keyframe loop is perfectly periodic and the eye locks onto the period within a few seconds,
 * at which point the whole thing reads as a GIF. Summed sines at incommensurable frequencies
 * never repeat.
 */
export function Backdrop({ src, intensity = 1, dim = 0 }: {
  src: string;
  intensity?: number;
  /** 0 to 1: extra darkness laid over the plate, for a section whose copy has to win. Separate
   *  from `intensity`, which governs movement -- a plate can be busy and bright, or still and
   *  bright, and those want different dials. */
  dim?: number;
}) {
  const ref = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d", { alpha: false });
    if (!ctx) return;

    // Honour the OS setting by drawing one frame and stopping, rather than by not drawing: the
    // picture still belongs there, it just holds still.
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    const img = new Image();
    img.decoding = "async";
    let frame = 0;
    let alive = true;
    let ready = false;
    img.onload = () => { ready = true; };
    img.src = src;

    // Capped at 2: beyond that a full-screen backdrop costs more pixels than it is worth, and
    // on a 3x phone it is the difference between a smooth page and a hot one.
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    const size = () => {
      const w = canvas.clientWidth || window.innerWidth;
      const h = canvas.clientHeight || window.innerHeight;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    };
    size();
    window.addEventListener("resize", size);

    const start = performance.now();

    // Only animate while the plate is on screen and the tab is visible. Every section has one of
    // these, and five full-screen canvases repainting under a page you are reading two screens
    // further down is exactly the "premium site that makes the laptop fan spin" failure.
    let visible = true;
    let running = false;
    const kick = () => {
      if (!alive || running || still) return;
      running = true;
      frame = requestAnimationFrame(draw);
    };

    const draw = (now: number) => {
      if (!alive) return;
      const t = (now - start) / 1000;
      const W = canvas.width;
      const H = canvas.height;

      ctx.fillStyle = "#0c0d10";
      ctx.fillRect(0, 0, W, H);

      if (ready) {
        // A slow push-in plus a little lateral sway. The 1.12 base scale is the headroom that
        // lets the plate move at all without exposing an edge of the canvas.
        const breathe = still ? 0 : Math.sin(t * 0.11) * 0.018 + Math.sin(t * 0.047) * 0.012;
        const scale = 1.12 + breathe * intensity;
        const driftX = still ? 0 : (Math.sin(t * 0.063) * 0.012 + Math.sin(t * 0.021) * 0.008) * intensity;
        const driftY = still ? 0 : Math.sin(t * 0.038) * 0.009 * intensity;

        // cover: fill the canvas whatever the plate's aspect ratio is, then apply the drift.
        const ar = img.width / img.height;
        const canvasAr = W / H;
        let dw = W * scale;
        let dh = H * scale;
        if (ar > canvasAr) dw = dh * ar; else dh = dw / ar;
        const dx = (W - dw) / 2 + driftX * W;
        const dy = (H - dh) / 2 + driftY * H;
        ctx.drawImage(img, dx, dy, dw, dh);
      }

      // Lantern flicker: three sines whose frequencies share no common period, so the pattern
      // never comes back round. Warm light, low in the frame, where the lanterns are.
      if (!still) {
        const flick =
          0.5 + 0.28 * Math.sin(t * 2.3) + 0.14 * Math.sin(t * 5.7 + 1.3) + 0.08 * Math.sin(t * 11.1 + 2.7);
        const g = ctx.createRadialGradient(W * 0.5, H * 0.78, 0, W * 0.5, H * 0.78, W * 0.62);
        g.addColorStop(0, `rgba(242, 180, 67, ${0.085 * flick * intensity})`);
        g.addColorStop(1, "rgba(242, 180, 67, 0)");
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, W, H);
      }

      // Cool moonlight from the top, always. This is the counter-light the art was drawn with.
      const moon = ctx.createLinearGradient(0, 0, 0, H);
      moon.addColorStop(0, "rgba(159, 180, 224, 0.10)");
      moon.addColorStop(0.45, "rgba(159, 180, 224, 0)");
      ctx.fillStyle = moon;
      ctx.fillRect(0, 0, W, H);

      // The floor the text sits on. Without this the copy fights the picture for contrast and
      // loses on whichever plate happens to be bright that day.
      const veil = ctx.createLinearGradient(0, 0, 0, H);
      veil.addColorStop(0, "rgba(12, 13, 16, 0.55)");
      veil.addColorStop(0.5, "rgba(12, 13, 16, 0.35)");
      veil.addColorStop(1, "rgba(12, 13, 16, 0.92)");
      ctx.fillStyle = veil;
      ctx.fillRect(0, 0, W, H);

      // Flat, on top of the graded veil: this one is about readable contrast, not mood, and a
      // gradient would leave the bright middle of a plate exactly as bright as it was.
      if (dim > 0) {
        ctx.fillStyle = `rgba(12, 13, 16, ${Math.min(dim, 1)})`;
        ctx.fillRect(0, 0, W, H);
      }

      if (still) return;           // one frame, then stop: no rAF loop left running
      if (!visible || document.hidden) { running = false; return; }
      frame = requestAnimationFrame(draw);
    };

    const io = new IntersectionObserver(([e]) => {
      visible = !!e?.isIntersecting;
      if (visible) kick();
    });
    io.observe(canvas);
    const onVis = () => { if (!document.hidden && visible) kick(); };
    document.addEventListener("visibilitychange", onVis);

    // Kick immediately so the veil and gradients are painted before the plate decodes; the
    // first frame then shows a lit, deliberate black rather than a white canvas flash.
    running = true;
    frame = requestAnimationFrame(draw);
    // And once the image lands, draw again -- otherwise a still-mode backdrop that finished its
    // single frame before the decode would stay empty forever.
    img.addEventListener("load", () => { if (still && alive) requestAnimationFrame(draw); });

    return () => {
      alive = false;
      cancelAnimationFrame(frame);
      io.disconnect();
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener("resize", size);
    };
  }, [src, intensity, dim]);

  return <canvas className="backdrop" ref={ref} aria-hidden="true" />;
}

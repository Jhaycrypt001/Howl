import { useEffect, useRef } from "react";
import "./3d-marquee.css";

/* 3D marquee -- a port of the 21st.dev / Aceternity `ThreeDMarquee`.
 *
 * Same file location (`components/ui`), same props, same geometry: three columns on a plane
 * tipped back 45deg and turned 45deg, pushed 55% to the right so the plane runs off the edge,
 * alternate columns drifting 60px up and down on 10s and 15s cycles, the same breakpoints.
 *
 * What is different, and why:
 *
 *   - No Tailwind, framer-motion, clsx or tailwind-merge. This site is plain CSS, and bringing
 *     in a CSS framework and an animation runtime for one section would be the biggest
 *     dependency on the page. framer-motion's job here was a looping `y` tween, which is exactly
 *     what a CSS keyframe with `alternate` is, and that runs on the compositor besides.
 *   - The tiles hold the seat masks, which are cut-outs on transparency, so they are shown whole
 *     (`contain`) on a lit tile with their name, instead of cropped edge to edge like photos.
 *   - It stops animating while it is off screen.
 */

export interface MarqueeItem {
  readonly src: string;
  readonly alt: string;
  /** Shown on the tile. Masks have names; that is the point of them. */
  readonly label?: string;
  /** A repeat used only to fill the plane: hidden from screen readers so the set is read once. */
  readonly repeat?: boolean;
}

export interface ThreeDMarqueeProps {
  images: readonly (string | MarqueeItem)[];
  className?: string;
}

export function ThreeDMarquee({ images, className = "" }: ThreeDMarqueeProps) {
  const ref = useRef<HTMLDivElement | null>(null);

  const items: MarqueeItem[] = images.map((im, i) =>
    typeof im === "string" ? { src: im, alt: `Image ${i + 1}` } : im,
  );
  const chunkSize = Math.ceil(items.length / 3);
  const chunks = Array.from({ length: 3 }, (_, col) => items.slice(col * chunkSize, col * chunkSize + chunkSize));

  useEffect(() => {
    const el = ref.current;
    if (!el || !("IntersectionObserver" in window)) return;
    const io = new IntersectionObserver(([e]) => el.classList.toggle("tdm-paused", !e?.isIntersecting));
    io.observe(el);
    return () => io.disconnect();
  }, []);

  return (
    <div ref={ref} className={`tdm ${className}`.trim()}>
      <div className="tdm-center">
        <div className="tdm-stage">
          <div className="tdm-grid">
            {chunks.map((col, c) => (
              <figure className="tdm-col" key={`col-${c}`}>
                {col.map((im, i) => (
                  <div className="tdm-card" key={`${c}-${i}-${im.src}`} aria-hidden={im.repeat ? true : undefined}>
                    <img src={im.src} alt={im.repeat ? "" : im.alt} draggable={false} loading="lazy" decoding="async" />
                    {im.label && <span className="tdm-label">{im.label}</span>}
                  </div>
                ))}
              </figure>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

export default ThreeDMarquee;

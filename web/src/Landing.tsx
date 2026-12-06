import {
  Fragment, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode,
} from "react";
import {
  SEATS, WOLVES, VILLAGERS, MOONS, STAKE, POT, HOUSE_BPS, VILLAGER_SHARE_PCT, UNIT, formatCusdt,
} from "@howl/shared/rules.ts";
import { ART, MASKS } from "./art.ts";
import { Backdrop } from "./Backdrop.tsx";
import { Village } from "./Village.tsx";
import { HeroOwl } from "./HeroOwl.tsx";
import { Fight } from "./Fight.tsx";
import { ThreeDMarquee, type MarqueeItem } from "./components/ui/3d-marquee.tsx";

/* The landing page.
 *
 * Every number below is imported, never typed. "150 cUSDT on the table" is `formatCusdt(POT)`
 * out of the same rules.ts the contract tests assert against, so if the stake ever changes the
 * marketing copy changes with it instead of quietly becoming a lie. That is worth the import.
 *
 * Layout is the Arcane reference: the hero is a framed panel inset from the edges of the window,
 * with HUD corner marks, one giant outlined word behind the character, and the character -- the
 * Owl -- standing in front of the frame rather than inside it. Motion follows atto.namite.xyz:
 * no animation library, just IntersectionObserver arrivals, a handful of requestAnimationFrame
 * loops that stop when they are off screen, and three easing curves.
 */

const houseCut = Number(HOUSE_BPS) / 100;                       // bps -> percent
const prize = POT - (POT * HOUSE_BPS) / 10_000n;

// The two pools are paid out of the SAME prize at the same time -- villagers share 75% by points
// scored, wolves share the other 25% by villagers fooled. They are not two outcomes of a coin
// flip, so the page must never present them as "this much if you win, that much if they do":
// those two numbers added together have to come to the prize, and a reader will check.
const villagerPool = (prize * VILLAGER_SHARE_PCT) / 100n;
const wolfPool = prize - villagerPool;

const NAV = [
  ["#game", "The game"],
  ["#secret", "The secret"],
  ["#pot", "The pot"],
  ["#masks", "The masks"],
] as const;

// Seventeen masks, twice over, to fill three columns of the marquee. The second pass is marked
// as a repeat so a screen reader hears the set once.
const MARQUEE: MarqueeItem[] = [...MASKS, ...MASKS].map((m, i) => ({
  src: m.src,
  alt: m.name,
  label: m.name,
  repeat: i >= MASKS.length,
}));

const reduced = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;
const finePointer = () => window.matchMedia("(hover: hover) and (pointer: fine)").matches;

/** Stagger index for CSS: `transition-delay: calc(var(--i) * 70ms)`. */
const order = (i: number) => ({ "--i": i }) as CSSProperties;

/** A count-up value in cUSDT at fraction `k` of the way there. Whole units while it runs, so the
 *  digits tick like a counter rather than spraying six decimals; the exact figure on arrival. */
const cusdtAt = (v: bigint, k: number) =>
  k >= 1 ? formatCusdt(v) : formatCusdt(((v * BigInt(Math.round(k * 10_000))) / 10_000n / UNIT) * UNIT);

/* --- hooks --------------------------------------------------------------------------------- */

/** Fires once when a section first reaches the viewport, so each one arrives rather than being
 *  already there. The observer is disconnected on the first hit: a section that has arrived has
 *  no further use for one. */
function useArrival<T extends HTMLElement>() {
  const ref = useRef<T | null>(null);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (!("IntersectionObserver" in window)) { setSeen(true); return; }
    const io = new IntersectionObserver(
      ([e]) => { if (e?.isIntersecting) { setSeen(true); io.disconnect(); } },
      { rootMargin: "0px 0px -18% 0px" },
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);
  return [ref, seen] as const;
}

/** A card that tips towards the cursor in 3D, with a sheen that follows it. Mouse only: on a
 *  phone there is no hover to follow, and tilting on touch fights the scroll. */
function useTilt<T extends HTMLElement>() {
  const ref = useRef<T | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || !finePointer() || reduced()) return;
    let raf = 0;
    const move = (e: PointerEvent) => {
      const r = el.getBoundingClientRect();
      const x = (e.clientX - r.left) / r.width;
      const y = (e.clientY - r.top) / r.height;
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        el.style.setProperty("--rx", `${((0.5 - y) * 9).toFixed(2)}deg`);
        el.style.setProperty("--ry", `${((x - 0.5) * 11).toFixed(2)}deg`);
        el.style.setProperty("--mx", `${(x * 100).toFixed(1)}%`);
        el.style.setProperty("--my", `${(y * 100).toFixed(1)}%`);
        el.classList.add("tilting");
      });
    };
    const leave = () => {
      cancelAnimationFrame(raf);
      el.style.setProperty("--rx", "0deg");
      el.style.setProperty("--ry", "0deg");
      el.classList.remove("tilting");
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerleave", leave);
    return () => {
      cancelAnimationFrame(raf);
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerleave", leave);
    };
  }, []);
  return ref;
}

/** Scroll-linked motion for the whole page, in one listener:
 *    --p on the hero  -- 0 at the top, 1 once it has scrolled away; the CSS eases the frame back
 *                        and lifts the copy off as you leave
 *    --py on [data-speed] elements -- parallax, as a fraction of distance from screen centre
 *  Every rect is read before any property is written, so a scroll costs one layout, not one
 *  per element. */
function useScrollFx(hero: React.RefObject<HTMLElement | null>) {
  useEffect(() => {
    if (reduced()) return;
    const els = Array.from(document.querySelectorAll<HTMLElement>("[data-speed]"));
    let raf = 0;
    const run = () => {
      raf = 0;
      const vh = window.innerHeight;
      const h = hero.current;
      const p = h ? Math.min(1, Math.max(0, window.scrollY / h.offsetHeight)) : 0;
      const shifts = els.map((el) => {
        const r = el.getBoundingClientRect();
        if (r.bottom < -vh * 0.5 || r.top > vh * 1.5) return null;
        const speed = Number(el.dataset.speed) || 0;
        return (r.top + r.height / 2 - vh / 2) * -speed;
      });
      h?.style.setProperty("--p", p.toFixed(4));
      els.forEach((el, i) => {
        const s = shifts[i];
        if (s != null) el.style.setProperty("--py", `${s.toFixed(1)}px`);
      });
    };
    const onScroll = () => { if (!raf) raf = requestAnimationFrame(run); };
    run();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
    };
  }, [hero]);
}

/** Fits the outlined HOWL into the room the hero actually has, so it can never sit behind text.
 *
 *  It used to be a fixed 20vw word pinned to the top of the frame. On a tall window that is the
 *  Arcane look. On a 1400x760 laptop the copy is taller than the room under it, and the word ran
 *  straight through the eyebrow and the headline. Now two placements are tried, in order:
 *    "top"  -- centred, in the band between the frame's top edge and the top of the copy;
 *    "side" -- in the column to the right of the copy, behind the Owl;
 *  and if neither leaves the letters at least MIN_INK px tall, it is not drawn at all.
 *
 *  The ink is measured from the font itself (canvas measureText), not guessed from the line box,
 *  so "fits" means the letters fit, with GAP px to spare above the copy. */
const GHOST = { MIN_INK: 64, GAP: 30 } as const;

function useGhostFit(
  frame: React.RefObject<HTMLElement | null>,
  ghost: React.RefObject<HTMLElement | null>,
  copy: React.RefObject<HTMLElement | null>,
) {
  useLayoutEffect(() => {
    const F = frame.current, G = ghost.current, C = copy.current;
    if (!F || !G || !C) return;
    const probe = document.createElement("canvas").getContext("2d");

    const fit = () => {
      // The ceiling is whatever --fs-giant resolves to at this width.
      G.style.removeProperty("font-size");
      const cs = getComputedStyle(G);
      const maxFs = parseFloat(cs.fontSize);
      if (!maxFs) return;
      const wEm = G.offsetWidth / maxFs;                 // advance width, letter-spacing included
      const lhEm = parseFloat(cs.lineHeight) / maxFs;     // line-height: 0.8
      // Where the ink sits inside the line box, in em: half-leading, then ascent minus cap height.
      let inkTop = 0.07, inkH = 0.71;
      if (probe) {
        probe.font = `${cs.fontWeight} 100px ${cs.fontFamily}`;
        const m = probe.measureText("HOWL");
        const fA = m.fontBoundingBoxAscent, fD = m.fontBoundingBoxDescent;
        const aA = m.actualBoundingBoxAscent, aD = m.actualBoundingBoxDescent;
        if (fA > 0 && aA > 0) {
          inkTop = ((lhEm * 100 - (fA + fD)) / 2 + (fA - aA)) / 100;
          inkH = (aA + Math.max(0, aD)) / 100;
        }
      }

      const fw = F.clientWidth, fh = F.clientHeight;
      const padTop = Math.min(72, Math.max(42, fh * 0.06));  // clear of the HUD label row
      const copyTop = C.offsetTop;                           // untransformed: the resting layout
      const copyRight = C.offsetLeft + C.offsetWidth;

      const fsTop = Math.min(maxFs, (copyTop - GHOST.GAP - padTop) / inkH, (fw * 0.92) / wEm);
      const colL = copyRight + 32, colR = fw - 28;
      const fsSide = Math.min(maxFs, (colR - colL) / wEm, (fh * 0.42) / inkH);

      let mode: "top" | "side" | "none" = "none", fs = 0, cx = fw / 2;
      if (fsTop * inkH >= GHOST.MIN_INK && (fsTop >= maxFs * 0.75 || fsTop >= fsSide)) {
        mode = "top"; fs = fsTop;
      } else if (fsSide * inkH >= GHOST.MIN_INK) {
        mode = "side"; fs = fsSide; cx = (colL + colR) / 2;
      }
      G.dataset.fit = mode;
      if (mode === "none") return;
      G.style.fontSize = `${fs.toFixed(1)}px`;
      G.style.left = `${cx.toFixed(1)}px`;
      G.style.top = `${(padTop - inkTop * fs).toFixed(1)}px`;
    };

    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(F);
    ro.observe(C);
    // The display face changes the measurements when it lands.
    document.fonts?.ready.then(fit).catch(() => {});
    return () => ro.disconnect();
  }, [frame, ghost, copy]);
}

/* --- small pieces -------------------------------------------------------------------------- */

/** A heading that rises into place word by word, each word out of its own slot. */
function Words({ text, from = 0 }: { text: string; from?: number }) {
  const words = text.split(" ");
  return (
    <>
      {words.map((w, i) => (
        <Fragment key={i}>
          <span className="w"><span style={order(from + i)}>{w}</span></span>
          {i < words.length - 1 ? " " : null}
        </Fragment>
      ))}
    </>
  );
}

/** A figure that counts up from nothing the first time it is seen. The final value is written
 *  on mount, so with motion off, or before arrival, the number is simply correct. */
function CountUp({ on, to }: { on: boolean; to: (k: number) => string }) {
  const ref = useRef<HTMLSpanElement | null>(null);
  const fn = useRef(to);
  fn.current = to;
  useLayoutEffect(() => {
    if (ref.current) ref.current.textContent = fn.current(1);
  }, []);
  useEffect(() => {
    const el = ref.current;
    if (!el || !on || reduced()) return;
    const t0 = performance.now();
    let raf = 0;
    const tick = (now: number) => {
      const k = Math.min(1, (now - t0) / 1400);
      el.textContent = fn.current(k >= 1 ? 1 : 1 - Math.pow(1 - k, 4));
      if (k < 1) raf = requestAnimationFrame(tick);
    };
    el.textContent = fn.current(0);
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      el.textContent = fn.current(1);
    };
  }, [on]);
  return <span ref={ref} />;
}

function Section({ id, className = "", children }: {
  id?: string;
  className?: string;
  children: (seen: boolean) => ReactNode;
}) {
  const [ref, seen] = useArrival<HTMLElement>();
  return (
    <section id={id} ref={ref} className={`sec ${className} ${seen ? "in" : ""}`}>
      {children(seen)}
    </section>
  );
}

function Step({ n, title, children }: { n: number; title: string; children: ReactNode }) {
  const ref = useTilt<HTMLLIElement>();
  return (
    <li className="card step tilt" ref={ref} data-reveal style={order(n + 1)}>
      <span className="step-n num">{String(n).padStart(2, "0")}</span>
      <h3 className="card-h">{title}</h3>
      <p>{children}</p>
    </li>
  );
}

function PotCard({ i, wolf = false, figure, label, children }: {
  i: number;
  wolf?: boolean;
  figure: ReactNode;
  label: string;
  children: ReactNode;
}) {
  const ref = useTilt<HTMLDivElement>();
  return (
    <div className={`card pot-card tilt ${wolf ? "wolf" : ""}`} ref={ref} data-reveal style={order(i + 1)}>
      <div className="pot-n num">{figure}</div>
      <div className="pot-l">{label}</div>
      <p>{children}</p>
    </div>
  );
}

/* --- the page ------------------------------------------------------------------------------ */

export function Landing({ onPlay }: { onPlay: () => void }) {
  const heroRef = useRef<HTMLElement | null>(null);
  const copyRef = useRef<HTMLDivElement | null>(null);
  const owlRef = useRef<HTMLElement | null>(null);
  const frameRef = useRef<HTMLDivElement | null>(null);
  const ghostRef = useRef<HTMLDivElement | null>(null);

  const [stuck, setStuck] = useState(false);
  const [menu, setMenu] = useState(false);
  const [on, setOn] = useState(false);

  useScrollFx(heroRef);
  useGhostFit(frameRef, ghostRef, copyRef);

  useEffect(() => {
    const onScroll = () => setStuck(window.scrollY > 24);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    // A beat after mount, so the hero's resting state is painted once and the arrival has
    // something to arrive from.
    const t = window.setTimeout(() => setOn(true), 80);
    return () => {
      window.removeEventListener("scroll", onScroll);
      window.clearTimeout(t);
    };
  }, []);

  // The open menu owns the screen: the page under it does not scroll, and Escape closes it.
  useEffect(() => {
    if (!menu) return;
    const root = document.documentElement;
    const prev = root.style.overflow;
    root.style.overflow = "hidden";
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setMenu(false); };
    window.addEventListener("keydown", onKey);
    return () => {
      root.style.overflow = prev;
      window.removeEventListener("keydown", onKey);
    };
  }, [menu]);

  const play = () => { setMenu(false); onPlay(); };

  return (
    <div className="landing">
      {/* The header sits ABOVE the hero frame, never over it, so it can never collide with the
        * hero copy whatever the screen size. It carries the way in on every screen. */}
      <header className={`top ${stuck ? "stuck" : ""} ${menu ? "menu-open" : ""}`}>
        <a className="brand" href="#top" onClick={() => setMenu(false)}>
          <img src={ART.owl} alt="" className="brand-owl" />
          <span>HOWL</span>
        </a>
        <nav className="top-nav" aria-label="Sections">
          {NAV.map(([href, label]) => <a key={href} href={href}>{label}</a>)}
        </nav>
        <div className="top-end">
          <button className="btn btn-line top-play" onClick={play}>Play game</button>
          <button
            className="burger"
            aria-label={menu ? "Close menu" : "Open menu"}
            aria-expanded={menu}
            aria-controls="menu"
            onClick={() => setMenu((m) => !m)}
          >
            <span /><span />
          </button>
        </div>
      </header>

      <div id="menu" className={`menu ${menu ? "open" : ""}`}>
        <nav aria-label="Sections">
          {NAV.map(([href, label], i) => (
            <a key={href} href={href} style={order(i)} onClick={() => setMenu(false)}>
              <span className="num">{String(i + 1).padStart(2, "0")}</span>{label}
            </a>
          ))}
        </nav>
        <button className="btn btn-play btn-lg" style={order(NAV.length)} onClick={play}>Play game</button>
        <p className="menu-foot num">Zama FHEVM · Sepolia testnet</p>
      </div>

      {/* --- hero --- */}
      <section id="top" ref={heroRef} className={`hero ${on ? "on" : ""}`}>
        <div className="hero-frame" ref={frameRef}>
          <Village avoid={[copyRef, owlRef]} />
          <div className="hero-veil" aria-hidden="true" />
          <div className="hero-ghost" ref={ghostRef} aria-hidden="true"><span>HOWL</span></div>

          <span className="hud hud-tl" aria-hidden="true" />
          <span className="hud hud-tr" aria-hidden="true" />
          <span className="hud hud-bl" aria-hidden="true" />
          <span className="hud hud-br" aria-hidden="true" />
          <p className="hud-label num" aria-hidden="true">
            {SEATS} seats <i>/</i> {WOLVES} wolves <i>/</i> {MOONS} moons
          </p>

          <div className="hero-copy" ref={copyRef}>
            <p className="eyebrow" style={order(0)}>Fifteen seats · Two wolves · Nobody can see the cards</p>
            <h1 className="hero-h">
              <Words text="The village keeps a secret" from={1} />{" "}
              <em><Words text="from itself." from={6} /></em>
            </h1>
            <p className="hero-lede" style={order(8)}>
              A werewolf game where the roles are encrypted on chain. Not hidden by a server you
              have to trust — hidden by maths. The house cannot see who the wolves are. Neither
              can we.
            </p>
            <div className="hero-act" style={order(9)}>
              <button className="btn btn-play btn-lg" onClick={onPlay}>
                Play game <span className="arrow" aria-hidden="true">→</span>
              </button>
              <a className="btn btn-ghost btn-lg" href="#game">How it works</a>
            </div>
          </div>

          <p className="hero-meta num" style={order(10)}>
            <span>{formatCusdt(STAKE)} cUSDT a seat · {formatCusdt(POT)} on the table</span>
            <span>Zama FHEVM · Sepolia testnet</span>
          </p>

          <a className="scroll-cue" href="#fight" aria-label="Scroll to the fight">
            <span>Scroll</span><i aria-hidden="true" />
          </a>
        </div>

        <HeroOwl boxRef={owlRef} />
      </section>

      {/* --- the fight: five moves, five rules --- */}
      <Fight />

      {/* --- the game --- */}
      <Section id="game" className="sec-game">
        {() => (
          <>
            {/* 0.45, not 0.7. The lantern plate is the brightest of the three -- a lit red robe
              * fills its middle -- and at full strength the step cards are reading against it
              * rather than on it. */}
            <Backdrop src={ART.scene.lantern} intensity={0.45} dim={0.74} />
            <div className="wrap">
              <p className="eyebrow" data-reveal style={order(0)}>How a night goes</p>
              <h2><Words text="Three moons to find them." /></h2>
              <p className="sec-lede" data-reveal style={order(2)}>
                Fifteen players take a seat. The chain deals {WOLVES} wolf cards and {VILLAGERS}{" "}
                villager cards, and no one — not the other players, not the house, not the person
                who wrote this — can read a card that is not theirs.
              </p>
              <ol className="steps">
                <Step n={1} title="Take a seat">
                  Sign in, put {formatCusdt(STAKE)} cUSDT down, and wait for the table to fill. When
                  the fifteenth seat confirms, the chain deals in the same transaction.
                </Step>
                <Step n={2} title="Read your own card">
                  Only you can decrypt it. The wolves learn each other; the villagers learn nothing
                  but their own innocence.
                </Step>
                <Step n={3} title="Talk, and accuse">
                  {MOONS} moons, each one a round of talking and a sealed vote. Your accusation is
                  encrypted too — nobody sees the count until the night ends.
                </Step>
                <Step n={4} title="The reveal">
                  Dawn. The chain opens the cards it has been holding, and everyone finds out at
                  exactly the same moment whether they were right.
                </Step>
              </ol>
            </div>
          </>
        )}
      </Section>

      {/* --- the secret --- */}
      <Section id="secret" className="sec-secret">
        {() => (
          <div className="wrap split">
            {/* The Owl that left the hero arrives here: it comes in on its wings from the top
              * right and settles into the perched drawing. */}
            <div className="split-art" data-speed="0.06">
              <div className="perch">
                <div className="perch-glow" aria-hidden="true" />
                <img className="perch-fly" src={ART.char.owlFly} alt="" aria-hidden="true" />
                <img className="perch-owl" src={ART.char.owlPerch} alt="The Owl, with a keyhole in its chest" />
                <span className="perch-key" aria-hidden="true" />
              </div>
            </div>
            <div className="split-copy">
              <p className="eyebrow" data-reveal style={order(0)}>Why this could not be built before</p>
              <h2><Words text="The Owl knows every role, and never tells." /></h2>
              <p data-reveal style={order(3)}>
                Every online werewolf game you have played kept its secrets on a server. Somebody,
                somewhere, could read the table — and you simply had to believe they did not.
              </p>
              <p data-reveal style={order(4)}>
                Howl keeps them in <strong>fully homomorphic encryption</strong> on the Zama FHEVM.
                The contract compares your vote to a wolf card without ever decrypting either one.
                It computes on ciphertext. The secret is kept by arithmetic, not by a promise.
              </p>
              <p className="aside" data-reveal style={order(5)}>
                That is the keyhole in the Owl&rsquo;s chest. There is a lock, and there is light
                behind it, and there is no key anywhere in the world.
              </p>
            </div>
          </div>
        )}
      </Section>

      {/* --- the pot --- */}
      <Section id="pot" className="sec-pot">
        {(seen) => (
          <div className="wrap">
            <p className="eyebrow" data-reveal style={order(0)}>Real stakes</p>
            <h2><Words text={`${formatCusdt(POT)} cUSDT on the table.`} /></h2>
            <div className="pot-grid">
              <PotCard i={0} figure={<CountUp on={seen} to={(k) => cusdtAt(STAKE, k)} />} label="a seat">
                Confidential USDT. The faucet gives you enough to play on Sepolia for free.
              </PotCard>
              <PotCard i={1} figure={<CountUp on={seen} to={(k) => cusdtAt(villagerPool, k)} />} label="to the village">
                Shared by points. Naming a wolf on the first moon is worth three times naming one at
                dawn, so the brave get paid more than the careful.
              </PotCard>
              <PotCard i={2} wolf figure={<CountUp on={seen} to={(k) => cusdtAt(wolfPool, k)} />} label="to the wolves">
                Shared by villagers fooled. Stay unnamed all night and the village scores nothing —
                then this pool is the whole {formatCusdt(prize)}.
              </PotCard>
              <PotCard i={3} figure={<CountUp on={seen} to={(k) => `${Math.round(houseCut * k)}%`} />} label="the house">
                Taken on settlement, in the open, by a contract anybody can read.
              </PotCard>
            </div>
          </div>
        )}
      </Section>

      {/* --- masks --- */}
      <Section id="masks" className="sec-masks">
        {() => (
          <>
            <div className="masks-in">
              <div className="masks-copy">
                <p className="eyebrow" data-reveal style={order(0)}>{SEATS} seats · {MASKS.length} masks</p>
                <h2><Words text="Pick a face to hide behind." /></h2>
                <p className="sec-lede" data-reveal style={order(2)}>
                  Nobody at the table knows your name. They know you as the Raven, or the Stag, or
                  the Button Doll — and by the end of the night, they will have an opinion about you.
                </p>
              </div>
              <div className="masks-plane" data-reveal style={order(3)}>
                <ThreeDMarquee images={MARQUEE} />
              </div>
            </div>
            <div className="wrap">
              <div className="wolf-note" data-reveal style={order(1)}>
                <div className="wolf-face" data-speed="0.05">
                  <img src={ART.char.wolfFace} alt="" />
                </div>
                <div>
                  <h3 className="card-h">And one face that is not a mask.</h3>
                  <p>
                    The wolf wears the same robe as everyone else. Torn, by the end — but the same
                    robe. That is rather the problem.
                  </p>
                </div>
              </div>
            </div>
          </>
        )}
      </Section>

      {/* --- close --- */}
      <Section className="sec-close">
        {() => (
          <>
            <Backdrop src={ART.scene.triptych} intensity={0.8} />
            <div className="wrap center">
              <h2><Words text="The table is filling." /></h2>
              <p className="sec-lede" data-reveal style={order(2)}>
                Sign in with X, take a seat, and find out what you are willing to say about people
                you cannot see.
              </p>
              <div data-reveal style={order(3)}>
                <button className="btn btn-play btn-lg" onClick={onPlay}>
                  Play game <span className="arrow" aria-hidden="true">→</span>
                </button>
              </div>
            </div>
          </>
        )}
      </Section>

      <footer className="foot">
        <div className="wrap foot-in">
          <span className="foot-brand">HOWL</span>
          <span className="foot-mid">Built on the Zama FHEVM · Sepolia testnet · Play money, real cryptography</span>
          <a href="#top">Back to the top</a>
        </div>
      </footer>
    </div>
  );
}

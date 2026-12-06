// The Hollow's landmarks, as panels over the scene. Walk up to one and press E (or tap its prompt)
// and its panel opens here, over the canvas.
//
// Nothing here is new information: the board is the page's own list of tables, the well is the same
// checklist, the Owl is the same rules. The panels only put them where you're standing. The Hall of
// Records says plainly that it isn't built.
import { useEffect, useRef, type KeyboardEvent, type ReactNode } from "react";
import { MASKS, SEAT_MASKS } from "../art.ts";
import { patchStage, setMask, useStage } from "../scene/stage.ts";

export function closePanel(): void {
  patchStage({ panel: null });
}

/** Out of the scene and back to the page: the panel shuts, the walk ends, the keys come back. */
export function leaveHollow(): void {
  const a = document.activeElement;
  if (a instanceof HTMLElement && a.closest(".st, .hp")) a.blur();
  patchStage({ panel: null, walking: false });
}

function Shell({ title, sub, children }: { title: string; sub?: ReactNode; children: ReactNode }) {
  const close = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    close.current?.focus({ preventScroll: true });
  }, []);
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== "Escape") return;
    e.stopPropagation();
    closePanel();
  };
  return (
    <section className="hp" role="dialog" aria-label={title} onKeyDown={onKey}>
      <header className="hp-head">
        <div>
          <h2>{title}</h2>
          {sub && <p>{sub}</p>}
        </div>
        <button ref={close} type="button" className="hp-close" onClick={closePanel}>
          <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true">
            <path d="M2.5 2.5l7 7M9.5 2.5l-7 7" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          </svg>
          <span className="l-sr">Close</span>
        </button>
      </header>
      <div className="hp-body">{children}</div>
    </section>
  );
}

function MaskPicker() {
  const s = useStage();
  return (
    <>
      <ul className="hp-masks">
        {MASKS.slice(0, SEAT_MASKS).map((m, i) => (
          <li key={m.id}>
            <button type="button" className={i === s.mask ? "on" : ""} aria-pressed={i === s.mask} onClick={() => setMask(i)}>
              <img src={m.src} alt="" loading="lazy" decoding="async" />
              <span>{m.name}</span>
            </button>
          </li>
        ))}
      </ul>
      <p className="g-fine">
        Your face while you walk the Hollow, and how the other players see you there.{" "}
        {s.crowd?.kept === "account"
          ? "Kept on your X account, so it's yours in any browser."
          : s.crowd?.kept === "browser"
            ? "Kept in this browser only. Log in with X to keep it on your account."
            : "Kept in this browser, and on your X account when you're logged in."}{" "}
        At a table each seat still wears its own mask, so everyone reads the same seat numbers.
      </p>
    </>
  );
}

/** Whichever landmark's panel is open, or nothing. The screen hands in the parts only it can draw. */
export function HollowPanel({ board, well, owl }: { board: ReactNode; well: ReactNode; owl: ReactNode }) {
  const s = useStage();
  switch (s.panel) {
    case "board":
      return (
        <Shell key="board" title="Notice board" sub={`${s.tablesOpen} ${s.tablesOpen === 1 ? "table" : "tables"} taking seats`}>
          {board}
        </Shell>
      );
    case "well":
      return (
        <Shell key="well" title="The well" sub="Test cUSDT and Sepolia gas, free">
          {well}
        </Shell>
      );
    case "stall":
      return (
        <Shell key="stall" title="Mask stall" sub="Choose the mask your figure wears">
          <MaskPicker />
        </Shell>
      );
    case "hall":
      return (
        <Shell key="hall" title="Hall of Records" sub="Not built yet">
          <p className="hp-say">
            The hall will keep the leaderboard and the proof behind every settled table. Neither is built yet, so its door is
            boarded shut. Every table's result is already public on Sepolia.
          </p>
        </Shell>
      );
    case "owl":
      return (
        <Shell key="owl" title="The Owl" sub="How Howl plays">
          {owl}
        </Shell>
      );
    default:
      return null;
  }
}

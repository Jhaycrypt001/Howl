// The role card, and the clock the Night runs by. The game room (room.tsx) is built around them.
//
// The card's handle is shown as it is on chain, sealed. "Decrypt my role" asks Zama's relayer to
// re-encrypt the card for this browser's key (after one free signature, if no permit covers it
// yet), and the card flips: amber for a villager, wolf red with the partner's seat for a wolf.
// Nothing here is sent anywhere: the role exists in this tab and in Zama's own store only.
import { useState } from "react";
import { moonAt } from "@howl/shared/clock.ts";
import type { LobbyTable } from "@howl/shared/lobby.ts";
import { MOONS, SEATS, WOLVES } from "@howl/shared/rules.ts";
import { useVisibleInterval } from "../lib/chain.ts";
import { serverNow } from "../lib/lobby.ts";
import type { OpenStep, useCard } from "../lib/role.ts";

export type Card = ReturnType<typeof useCard>;

/** "00:58", "14:59": a countdown, to the second. */
export function clock(secs: number): string {
  const s = Math.max(0, Math.floor(secs));
  const m = Math.floor(s / 60);
  return `${String(m).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

/** The server's clock, now, ticking every second while the tab is visible. */
export function useNow(skew: number): number {
  const [now, setNow] = useState(() => serverNow(skew));
  useVisibleInterval(() => setNow(serverNow(skew)), 1_000, [skew]);
  return now;
}

/** The table's place in the Night, by the same clock the contract keeps. */
export function MoonPill({ t, skew }: { t: LobbyTable; skew: number }) {
  const now = useNow(skew);
  if (!t.dealtAt) return <li className="l-pill live">In play</li>;
  const c = moonAt(t.dealtAt, t.moonSecs, now);
  if (c.moon === 0) {
    return (
      <li className="l-pill live" role="timer">
        <span className="num">{SEATS} / {SEATS}</span> · Moon 1 rises in <span className="num">{clock(c.secsLeft)}</span>
      </li>
    );
  }
  if (c.moon > MOONS) return <li className="l-pill">All {MOONS} Moons have set · the reveal is next</li>;
  return (
    <li className="l-pill live" role="timer">
      Moon {c.moon} of {MOONS} · <span className="num">{clock(c.secsLeft)}</span> left
    </li>
  );
}

export function LockIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <rect x="5" y="10.5" width="14" height="10" rx="2.2" />
      <path d="M8.5 10.5V7.8a3.5 3.5 0 0 1 7 0v2.7" />
      <path d="M12 14.6v2.2" />
    </svg>
  );
}

/** A cottage with a lit window: the village. */
export function VillagerIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M4 11.2 12 4.5l8 6.7" />
      <path d="M6.2 9.6V19.5h11.6V9.6" />
      <rect x="10" y="12.5" width="4" height="4" rx="0.6" className="lit" />
    </svg>
  );
}

/** A moon with a bite out of it. */
export function WolfIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M15.8 4.6A8 8 0 1 0 19.4 15a6.4 6.4 0 0 1-3.6-10.4Z" />
    </svg>
  );
}

export const shortHandle = (h: string): string => `${h.slice(0, 6)}…${h.slice(-4)}`;

export function stepWords(step: OpenStep, burner: boolean): string {
  switch (step) {
    case "loading":
      return "Loading Zama's decryption kit…";
    case "signing":
      return burner ? "Your Howl wallet is signing the permit…" : "Sign the permit in your wallet. It's free, and moves nothing.";
    case "relayer":
      return "Breaking the seal…";
  }
}

/** The card itself: its sealed back, and the face that only this wallet can turn over. */
export function CardArt({ card, seat }: { card: Card; seat: number }) {
  const { state, step } = card;
  const open = state.kind === "open" ? state : null;
  const wolf = open?.role.kind === "wolf" ? open.role : null;
  const handle = state.kind === "sealed" || state.kind === "open" ? state.handle : null;
  const face = open ? (wolf ? "wolf" : "villager") : "sealed";
  const cls = ["r-card", face, step === "relayer" && !open ? "busy" : "", card.quiet ? "still" : ""].filter(Boolean).join(" ");
  const n = String(seat + 1).padStart(2, "0");

  return (
    <div className={cls}>
      <div className="r-card-in">
        {/* The back of the card: what anyone on Sepolia sees. */}
        <div className="r-face r-front" aria-hidden={open ? "true" : undefined}>
          <span className="r-seat num">Seat {n}</span>
          <span className="r-icon"><LockIcon /></span>
          <span className="r-word">{state.kind === "reading" || state.kind === "unreadable" ? "Being read" : step === "relayer" ? "Breaking the seal" : "Sealed"}</span>
          <span className="r-handle num" title={handle ?? undefined}>
            euint8 · {handle ? shortHandle(handle) : "…"}
          </span>
        </div>
        {/* The face: what only this wallet can see. Rendered only once it's known. */}
        <div className="r-face r-back" aria-hidden={open ? undefined : "true"}>
          {open && (
            <>
              <span className="r-seat num">Seat {n}</span>
              <span className="r-icon">{wolf ? <WolfIcon /> : <VillagerIcon />}</span>
              <span className="r-word">{wolf ? "Wolf" : "Villager"}</span>
              <span className="r-handle num">
                {wolf ? <>Partner · seat {String(wolf.partner + 1).padStart(2, "0")}</> : <>{SEATS - WOLVES} villagers · {WOLVES} wolves</>}
              </span>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

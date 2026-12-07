// The Unmasking Replay: the Night again, with the masks off.
//
// While the Moons were up nobody knew who the wolves were, and nobody could read an accusation
// but its sealer. Now both are public, so the Night can be played back the way an audience watches
// a traitor game: every signed chat line in the order it was said, the wolves' lines marked, and at
// each Moon's end the accusations drawn as arrows across the ring of seats.
//
// Nothing here is new data. The lines are the same signed lines "What was said" checks; the arrows
// are the picks Zama's KMS opened, scored by the contract's rule in this browser (lib/reveal.ts).
import { useEffect, useMemo, useRef, useState } from "react";
import type { SeatView } from "@howl/shared/lobby.ts";
import type { Find, Reveal } from "@howl/shared/reveal.ts";
import { MOON_WEIGHTS, MOONS, SEATS, VILLAGERS } from "@howl/shared/rules.ts";
import type { Chat, ChatLine } from "../lib/chat.ts";
import type { Verdict } from "../lib/reveal.ts";
import { shortAddress } from "../lib/chain.ts";

const seatNo = (i: number): string => String(i + 1).padStart(2, "0");
const nameOf = (s: SeatView | undefined, handle: string | null = null): string => {
  const h = handle ?? s?.handle ?? null;
  if (s?.bot) return h ?? "Bot";
  return h ? `@${h}` : s?.player ? shortAddress(s.player) : "Empty seat";
};

type Step =
  | { kind: "deal" }
  | { kind: "line"; line: ChatLine }
  | { kind: "moon"; moon: number }
  | { kind: "end" };

interface Moment {
  step: number;
  text: string;
  wolf: boolean;
}

/** How long each step holds while playing, in ms. A Moon's arrows get time to be read. */
const HOLD = { deal: 2600, line: 1700, moon: 4200, end: 4000 } as const;

export function UnmaskReplay({ r, v, seats, chat, me }: { r: Reveal; v: Verdict; seats: SeatView[]; chat: Chat; me: number | null }) {
  const wolves = r.wolves;
  const isWolf = (i: number): boolean => i === wolves[0] || i === wolves[1];
  const lines = chat.lines;

  // The Night in order: lines grouped by the Moon they were said under, each Moon closing on its arrows.
  const steps = useMemo<Step[]>(() => {
    const out: Step[] = [{ kind: "deal" }];
    const by = (m: number) => lines.filter((l) => l.moon === m).sort((a, b) => a.recvAt - b.recvAt || a.id - b.id);
    for (let m = 0; m <= MOONS; m++) {
      for (const line of by(m)) out.push({ kind: "line", line });
      if (m >= 1) out.push({ kind: "moon", moon: m });
    }
    for (const line of lines.filter((l) => l.moon > MOONS).sort((a, b) => a.recvAt - b.recvAt || a.id - b.id)) out.push({ kind: "line", line });
    out.push({ kind: "end" });
    return out;
  }, [lines]);

  const [at, setAt] = useState(0);
  const [playing, setPlaying] = useState(false);
  const last = steps.length - 1;
  const step = Math.min(at, last);

  useEffect(() => {
    if (!playing) return;
    if (step >= last) {
      setPlaying(false);
      return;
    }
    const cur = steps[step]!;
    const id = window.setTimeout(() => setAt(step + 1), HOLD[cur.kind]);
    return () => window.clearTimeout(id);
  }, [playing, step, last, steps]);

  // Which Moon's arrows are up: the latest Moon that has set by this step.
  let shownMoon = 0;
  for (let i = 0; i <= step; i++) {
    const s = steps[i]!;
    if (s.kind === "moon") shownMoon = s.moon;
  }
  const cur = steps[step]!;
  const speaking = cur.kind === "line" ? cur.line.seat : null;
  // Points each seat has banked by the Moon shown.
  const banked = seats.map((_, i) => (v.scored.finds[i] ?? []).filter((f) => f.moon <= shownMoon).reduce((a, f) => a + f.points, 0));

  const moments = useMemo(() => momentsOf(r, v, steps, seats), [r, v, steps, seats]);

  // Keep the feed's newest line in view, inside the feed only: never scroll the page under the player.
  const feed = useRef<HTMLOListElement>(null);
  useEffect(() => {
    const el = feed.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [step]);

  const go = (n: number) => {
    setPlaying(false);
    setAt(Math.max(0, Math.min(last, n)));
  };
  const toggle = () => {
    if (step >= last) setAt(0);
    setPlaying((p) => !p);
  };

  return (
    <article className="g-card u-replay" aria-labelledby="u-title">
      <div className="u-head">
        <div>
          <p className="g-eyebrow">Masks off</p>
          <h2 id="u-title">The Unmasking Replay</h2>
        </div>
        <p className="u-lede">
          The Night again, knowing what nobody knew then: who the wolves were. Every line in the order it was said, and each Moon's
          accusations drawn across the ring as it sets.
        </p>
      </div>

      <div className="u-stage">
        <Ring r={r} v={v} seats={seats} moon={shownMoon} speaking={speaking} banked={banked} me={me} />
        <div className="u-feed-wrap">
          <p className="u-now" role="status" aria-live="polite">{caption(cur, r, v, seats)}</p>
          <ol className="u-feed" ref={feed} aria-label="The Night so far">
            {steps.slice(0, step + 1).map((s, i) => (
              <FeedItem key={i} s={s} seats={seats} isWolf={isWolf} me={me} current={i === step} />
            ))}
          </ol>
        </div>
      </div>

      <div className="u-controls">
        <button type="button" className="btn btn-play u-playbtn" onClick={toggle} aria-pressed={playing}>
          {playing ? "Pause" : step >= last ? "Play again" : step === 0 ? "Play the Night" : "Play"}
        </button>
        <button type="button" className="btn btn-line u-stepbtn" onClick={() => go(step - 1)} disabled={step === 0} aria-label="Back one step">←</button>
        <button type="button" className="btn btn-line u-stepbtn" onClick={() => go(step + 1)} disabled={step >= last} aria-label="Forward one step">→</button>
        <input
          className="u-scrub"
          type="range"
          min={0}
          max={last}
          value={step}
          onChange={(e) => go(Number(e.target.value))}
          aria-label="Where in the Night"
          aria-valuetext={caption(cur, r, v, seats)}
        />
        <span className="u-pos num">{step + 1} / {last + 1}</span>
      </div>

      {moments.length > 0 && (
        <div className="u-moments">
          <h3>Moments worth a replay</h3>
          <ul>
            {moments.map((m, i) => (
              <li key={i}>
                <button type="button" className={`u-moment ${m.wolf ? "wolf" : ""}`} onClick={() => go(m.step)}>
                  <span className="u-moment-go" aria-hidden="true">▶</span>
                  <span>{m.text}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      <p className="g-fine">
        The lines are the signed lines checked in "What was said" below; the arrows are the accusations Zama's KMS opened, scored here by the
        contract's own rule. Nobody saw any of this while the Moons were up.
      </p>
    </article>
  );
}

/* --- the ring ------------------------------------------------------------------------------ */

const C = 200;
const R = 150;
const NODE = 19;
const pos = (i: number): [number, number] => {
  const a = -Math.PI / 2 + (i * 2 * Math.PI) / SEATS;
  return [C + R * Math.cos(a), C + R * Math.sin(a)];
};

function Ring(o: { r: Reveal; v: Verdict; seats: SeatView[]; moon: number; speaking: number | null; banked: number[]; me: number | null }) {
  const { r, v, seats, moon, speaking, banked, me } = o;
  const isWolf = (i: number): boolean => i === r.wolves[0] || i === r.wolves[1];
  const arrows: { from: number; f: Find }[] = [];
  if (moon >= 1) {
    for (let i = 0; i < SEATS; i++) {
      const f = v.scored.finds[i]?.[moon - 1];
      if (f && f.target !== null && f.target < SEATS && f.target !== i) arrows.push({ from: i, f });
    }
  }
  const kind = (from: number, f: Find): string =>
    isWolf(from) ? "wolfpick" : f.found ? "found" : f.target !== null && isWolf(f.target) ? "again" : "miss";
  return (
    <svg className="u-ring" viewBox="0 0 400 400" role="img" aria-label={moon ? `The ring of seats, with Moon ${moon}'s accusations` : "The ring of seats"}>
      <defs>
        {["found", "again", "miss", "wolfpick"].map((k) => (
          <marker key={k} id={`u-head-${k}`} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M0 0 10 5 0 10z" className={`u-head ${k}`} />
          </marker>
        ))}
      </defs>
      <circle cx={C} cy={C} r={R} className="u-orbit" />
      {moon >= 1 && (
        <text x={C} y={C - 6} className="u-ring-moon" textAnchor="middle">Moon {moon}</text>
      )}
      {moon >= 1 && (
        <text x={C} y={C + 16} className="u-ring-sub" textAnchor="middle">×{MOON_WEIGHTS[moon - 1]} a find</text>
      )}
      {moon === 0 && (
        <text x={C} y={C + 5} className="u-ring-sub" textAnchor="middle">Two of these are wolves</text>
      )}
      <g key={moon} className="u-arrows">
        {arrows.map(({ from, f }) => {
          const [x1, y1] = pos(from);
          const [x2, y2] = pos(f.target!);
          const d = Math.hypot(x2 - x1, y2 - y1);
          const ux = (x2 - x1) / d;
          const uy = (y2 - y1) / d;
          const k = kind(from, f);
          return (
            <line
              key={from}
              x1={x1 + ux * NODE}
              y1={y1 + uy * NODE}
              x2={x2 - ux * (NODE + 3)}
              y2={y2 - uy * (NODE + 3)}
              className={`u-arrow ${k}`}
              markerEnd={`url(#u-head-${k})`}
            />
          );
        })}
      </g>
      {seats.map((s, i) => {
        const [x, y] = pos(i);
        const wolf = isWolf(i);
        return (
          <g key={i} className={["u-node", wolf ? "wolf" : "", speaking === i ? "talk" : "", me === i ? "me" : ""].filter(Boolean).join(" ")}>
            <title>{`Seat ${seatNo(i)}, ${nameOf(s)}${wolf ? ", a wolf" : ""}`}</title>
            <circle cx={x} cy={y} r={NODE} />
            <text x={x} y={y + 5} textAnchor="middle" className="num">{seatNo(i)}</text>
            {banked[i]! > 0 && (
              <text x={x} y={y + NODE + 15} textAnchor="middle" className="u-pts num">+{banked[i]}</text>
            )}
          </g>
        );
      })}
    </svg>
  );
}

/* --- the feed ------------------------------------------------------------------------------ */

function FeedItem({ s, seats, isWolf, me, current }: { s: Step; seats: SeatView[]; isWolf: (i: number) => boolean; me: number | null; current: boolean }) {
  if (s.kind === "deal") return <li className={`u-mark ${current ? "now" : ""}`}>The cards are dealt. Two seats hold a wolf's card; nobody else can tell which.</li>;
  if (s.kind === "end") return <li className={`u-mark ${current ? "now" : ""}`}>The Moons have set. The masks come off.</li>;
  if (s.kind === "moon") return <li className={`u-mark moon ${current ? "now" : ""}`}>Moon {s.moon} sets. Its accusations, sealed all Moon, are on the ring.</li>;
  const l = s.line;
  const wolf = isWolf(l.seat);
  return (
    <li className={["u-line", wolf ? "wolf" : "", current ? "now" : "", l.check === "bad" ? "bad" : ""].filter(Boolean).join(" ")}>
      <p className="u-line-head">
        <span className="num u-line-seat">{seatNo(l.seat)}</span>
        <span className="u-line-name">{nameOf(seats[l.seat], l.handle)}</span>
        {wolf && <span className="m-tag partner">Wolf</span>}
        {l.seat === me && <span className="m-tag you">You</span>}
      </p>
      <p className="u-line-text">{l.body}</p>
    </li>
  );
}

function caption(s: Step, r: Reveal, v: Verdict, seats: SeatView[]): string {
  const isWolf = (i: number): boolean => i === r.wolves[0] || i === r.wolves[1];
  if (s.kind === "deal") {
    const [a, b] = [...r.wolves].sort((x, y) => x - y);
    return `Seats ${seatNo(a!)} and ${seatNo(b!)} are the wolves. Nobody at the table knows it.`;
  }
  if (s.kind === "end") {
    const unfound = r.wolves.filter((_, k) => r.found[k] === 0).map(seatNo);
    return unfound.length
      ? `${unfound.length === 2 ? "Neither wolf was" : `Seat ${unfound[0]} was never`} found.`
      : `Both wolves were found: seat ${seatNo(r.wolves[0])} by ${r.found[0]}, seat ${seatNo(r.wolves[1])} by ${r.found[1]} of ${VILLAGERS}.`;
  }
  if (s.kind === "moon") {
    const finds = seats.map((_, i) => v.scored.finds[i]?.[s.moon - 1]).filter((f): f is Find => !!f && f.found !== null).length;
    const sealed = seats.map((_, i) => v.scored.finds[i]?.[s.moon - 1]).filter((f) => f && f.target !== null).length;
    return `Moon ${s.moon}: ${sealed} ${sealed === 1 ? "accusation" : "accusations"} sealed, ${finds} found a wolf.`;
  }
  const who = `Seat ${seatNo(s.line.seat)}`;
  return isWolf(s.line.seat) ? `${who}, a wolf, speaks.` : `${who}, a villager, speaks.`;
}

/* --- moments ------------------------------------------------------------------------------- */

function momentsOf(r: Reveal, v: Verdict, steps: Step[], seats: SeatView[]): Moment[] {
  const out: Moment[] = [];
  const moonStep = (m: number): number => steps.findIndex((s) => s.kind === "moon" && s.moon === m);
  const isWolf = (i: number): boolean => i === r.wolves[0] || i === r.wolves[1];

  // The first find.
  for (let m = 1; m <= MOONS; m++) {
    const finders = seats.map((_, i) => i).filter((i) => v.scored.finds[i]?.[m - 1]?.found);
    if (finders.length) {
      const who = finders.map(seatNo);
      out.push({
        step: moonStep(m),
        wolf: false,
        text:
          who.length === 1
            ? `The first find, on Moon ${m}: seat ${who[0]} named a wolf, for +${MOON_WEIGHTS[m - 1]}.`
            : `The first finds, on Moon ${m}: seats ${who.slice(0, -1).join(", ")} and ${who.at(-1)} named a wolf, each for +${MOON_WEIGHTS[m - 1]}.`,
      });
      break;
    }
  }

  // A wolf naming its own partner, to look like a villager.
  for (const [k, w] of r.wolves.entries()) {
    const partner = r.wolves[1 - k]!;
    const f = (v.scored.finds[w] ?? []).find((x) => x.target === partner);
    if (f) out.push({ step: moonStep(f.moon), wolf: true, text: `Moon ${f.moon}: seat ${seatNo(w)}, a wolf, accused its own partner, seat ${seatNo(partner)}.` });
  }

  // The village piling onto one seat.
  for (let m = 1; m <= MOONS; m++) {
    const n = new Map<number, number>();
    for (let i = 0; i < SEATS; i++) {
      const t = v.scored.finds[i]?.[m - 1]?.target;
      if (t !== null && t !== undefined && t < SEATS && !isWolf(i)) n.set(t, (n.get(t) ?? 0) + 1);
    }
    const top = [...n.entries()].sort((a, b) => b[1] - a[1])[0];
    if (top && top[1] >= 3) {
      out.push({
        step: moonStep(m),
        wolf: isWolf(top[0]),
        text: isWolf(top[0])
          ? `Moon ${m}: ${top[1]} villagers named seat ${seatNo(top[0])}, and it was a wolf.`
          : `Moon ${m}: ${top[1]} villagers named seat ${seatNo(top[0])}, an innocent villager.`,
      });
      break;
    }
  }

  // The wolves at the fire: their first line.
  for (const w of r.wolves) {
    const count = steps.filter((s) => s.kind === "line" && s.line.seat === w).length;
    const first = steps.findIndex((s) => s.kind === "line" && s.line.seat === w);
    if (first >= 0) out.push({ step: first, wolf: true, text: `Seat ${seatNo(w)}, a wolf, said ${count} ${count === 1 ? "line" : "lines"}. Here's the first.` });
  }

  // A wolf nobody found.
  for (const [k, w] of r.wolves.entries()) {
    if (r.found[k] === 0) out.push({ step: steps.length - 1, wolf: true, text: `Seat ${seatNo(w)} was never found by any of the ${VILLAGERS} villagers.` });
  }
  // Picked in order of interest, listed in the order the Night ran.
  return out
    .filter((m) => m.step >= 0)
    .slice(0, 6)
    .sort((a, b) => a.step - b.step);
}

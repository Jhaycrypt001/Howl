// Inside a hut: what you see once you've walked through a door.
//
// Two doors open. The elder's hut in the Hollow (the Hall of Records) keeps the week's standings and
// the proof behind the last settled tables, read the same way their full pages read them. Your own
// hut in the square at Night is where your card waits: you break its seal at the table inside, out
// of everyone's sight. Neither shows anything the pages don't: the huts only put it somewhere you go.
import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode, type RefObject } from "react";
import { HOWL_ADDRESS } from "@howl/shared/addresses.ts";
import type { LeaderboardReply, Standing } from "@howl/shared/leaderboard.ts";
import { SEATS, WOLVES } from "@howl/shared/rules.ts";
import { api, isUnreachable } from "../lib/api.ts";
import { EXPLORER, shortAddress } from "../lib/chain.ts";
import { readContract, readGames, type ContractFacts, type Game } from "../lib/proof.ts";
import { patchStage, useStage } from "../scene/stage.ts";
import { closePanel, leaveHollow } from "./hollow.tsx";
import { pathOfRoute, type Route } from "./nav.ts";
import { LockIcon, VillagerIcon, WolfIcon } from "./role.tsx";
import "./hut.css";

type GoTo = (r: Route, how?: "push" | "replace") => void;

const seatNo = (i: number): string => String(i + 1).padStart(2, "0");
const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e)).split("\n")[0]!.slice(0, 200);
const money = (units: bigint): string =>
  (Number(units) / 1e6).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const signed = (units: bigint): string => (units > 0n ? "+" : units < 0n ? "−" : "") + money(units < 0n ? -units : units);

/** The room itself: a lantern-lit wall, the way back out, and whatever the hut keeps. */
function Inside({ title, sub, onLeave, children, first }: { title: string; sub: ReactNode; onLeave: () => void; children: ReactNode; first?: RefObject<HTMLButtonElement | null> }) {
  const out = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    (first?.current ?? out.current)?.focus({ preventScroll: true });
  }, [first]);
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== "Escape") return;
    e.stopPropagation();
    onLeave();
  };
  return (
    <section className="hut" role="dialog" aria-label={title} onKeyDown={onKey} data-hw-ui>
      <div className="hut-room" aria-hidden="true">
        <span className="hut-lamp" />
        <span className="hut-window" />
      </div>
      <div className="hut-in">
        <header className="hut-head">
          <div>
            <h2>{title}</h2>
            <p>{sub}</p>
          </div>
          <button ref={out} type="button" className="hut-out" onClick={onLeave}>
            <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
              <path d="M6 3H3.5v10H6M10 5l3 3-3 3M13 8H6.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            Step outside
          </button>
        </header>
        {children}
      </div>
    </section>
  );
}

/* --- the elder's hut ------------------------------------------------------------------------------ */

type Board = { status: "loading" } | { status: "done"; data: LeaderboardReply } | { status: "error"; message: string };
type Proof = { status: "loading" } | { status: "done"; facts: ContractFacts; games: Game[] } | { status: "error"; message: string };

function name(s: Standing): ReactNode {
  if (s.kind === "x") return s.handle ? `@${s.handle}` : "An X player";
  if (s.kind === "bot") return (
    <>
      {s.handle} <span className="l-bot">Bot</span>
    </>
  );
  return s.address ? shortAddress(s.address) : "A wallet";
}

function Standings({ goTo }: { goTo: GoTo }) {
  const [load, setLoad] = useState<Board>({ status: "loading" });
  useEffect(() => {
    let live = true;
    api<LeaderboardReply>("/leaderboard?period=week&page=1")
      .then((data) => live && setLoad({ status: "done", data }))
      .catch((e: unknown) => live && setLoad({ status: "error", message: isUnreachable(e) ? "Howl's server isn't answering." : errText(e) }));
    return () => {
      live = false;
    };
  }, []);
  const all = (
    <Go to={{ view: "leaderboard" }} goTo={goTo} className="g-link">
      The full leaderboard, by day, week and all time
    </Go>
  );
  if (load.status === "loading") return <p className="hut-say" role="status">The elder is finding this week's page…</p>;
  if (load.status === "error")
    return (
      <>
        <p className="hut-err" role="alert">{load.message}</p>
        {all}
      </>
    );
  const { rows, me, totals } = load.data;
  const top = rows.slice(0, 8);
  const meBelow = me && !top.some((r) => r.me) ? me : null;
  return (
    <>
      <p className="hut-say">
        This week: <span className="num">{totals.players}</span> {totals.players === 1 ? "player" : "players"},{" "}
        <span className="num">{totals.games}</span> settled {totals.games === 1 ? "table" : "tables"},{" "}
        <span className="num">{money(BigInt(totals.paid))}</span> cUSDT paid out by the contract.
      </p>
      {top.length === 0 ? (
        <p className="hut-say">No table has settled this week yet. The first one to finish goes on this page.</p>
      ) : (
        <ol className="hut-rows">
          {[...top, ...(meBelow ? [meBelow] : [])].map((r) => (
            <li key={`${r.kind}:${r.handle ?? r.address}:${r.rank}`} className={r.me ? "me" : ""}>
              <span className="hut-rank num">{r.rank}</span>
              <span className="hut-who">{name(r)}</span>
              <span className="hut-games num">{r.games} {r.games === 1 ? "game" : "games"}</span>
              <span className={`hut-net num ${BigInt(r.net) > 0n ? "up" : ""}`}>{signed(BigInt(r.net))}</span>
            </li>
          ))}
        </ol>
      )}
      {all}
    </>
  );
}

function Records({ goTo }: { goTo: GoTo }) {
  const [load, setLoad] = useState<Proof>({ status: "loading" });
  useEffect(() => {
    let live = true;
    (async () => {
      const facts = await readContract();
      const page = await readGames(facts, { want: 5 });
      return { facts, games: page.games };
    })()
      .then((r) => live && setLoad({ status: "done", ...r }))
      .catch((e: unknown) => live && setLoad({ status: "error", message: errText(e) }));
    return () => {
      live = false;
    };
  }, []);
  const all = (
    <Go to={{ view: "proof" }} goTo={goTo} className="g-link">
      Every claim Howl makes, checked by your browser
    </Go>
  );
  if (load.status === "loading") return <p className="hut-say" role="status">Reading the contract from Sepolia…</p>;
  if (load.status === "error")
    return (
      <>
        <p className="hut-err" role="alert">Sepolia didn't answer: {load.message}</p>
        {all}
      </>
    );
  const { facts, games } = load;
  const proofPath = pathOfRoute({ view: "proof" });
  return (
    <>
      <ul className="hut-facts">
        <li>
          <span className={facts.noProxy ? "pf-ok" : "pf-bad"}>{facts.noProxy ? "✓" : "✗"}</span> Howl{" "}
          <a href={`${EXPLORER}/address/${HOWL_ADDRESS}`} target="_blank" rel="noreferrer" className="num">
            {shortAddress(HOWL_ADDRESS)}
          </a>{" "}
          {facts.noProxy ? "has no proxy: its code can't be swapped out from under a table." : "has a proxy slot set."}
        </li>
        <li>
          <span className="pf-ok">✓</span> <span className="num">{facts.tableCount}</span> tables opened, read at block{" "}
          <span className="num">{facts.block.toString()}</span>.
        </li>
      </ul>
      {games.length === 0 ? (
        <p className="hut-say">No table has settled yet.</p>
      ) : (
        <ol className="hut-rows hut-games-list">
          {games.map((g) => {
            const href = `${proofPath}?table=${g.id}`;
            return (
              <li key={g.id}>
                <span className="hut-rank num">#{g.id}</span>
                <span className="hut-who">{g.name || `Table #${g.id}`}</span>
                <span className="hut-games">
                  wolves <span className="num">{seatNo(g.wolves[0])}</span> &amp; <span className="num">{seatNo(g.wolves[1])}</span>
                </span>
                <a
                  className="hut-check"
                  href={href}
                  onClick={(e) => {
                    if (!plain(e)) return;
                    e.preventDefault();
                    leaveHollow();
                    history.pushState(null, "", href);
                    goTo({ view: "proof" }, "replace");
                    window.scrollTo({ top: 0 });
                  }}
                >
                  Check it
                </a>
              </li>
            );
          })}
        </ol>
      )}
      {all}
    </>
  );
}

const plain = (e: MouseEvent): boolean => !(e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey);

function Go({ to, goTo, className, children }: { to: Route; goTo: GoTo; className?: string; children: ReactNode }) {
  return (
    <a
      href={pathOfRoute(to)}
      className={className}
      onClick={(e) => {
        if (!plain(e)) return;
        e.preventDefault();
        leaveHollow();
        goTo(to);
      }}
    >
      {children}
    </a>
  );
}

export function ElderHut({ goTo }: { goTo: GoTo }) {
  const [tab, setTab] = useState<"standings" | "records">("standings");
  return (
    <Inside title="The elder's hut" sub="The Hall of Records: who's up this week, and the proof behind every settled table" onLeave={closePanel}>
      <div className="hut-tabs" role="tablist" aria-label="The elder keeps">
        {(
          [
            ["standings", "Leaderboard"],
            ["records", "Proof"],
          ] as const
        ).map(([k, label]) => (
          <button key={k} type="button" role="tab" aria-selected={tab === k} className={tab === k ? "on" : ""} onClick={() => setTab(k)}>
            {label}
          </button>
        ))}
      </div>
      <div className="hut-body" role="tabpanel">
        {tab === "standings" ? <Standings goTo={goTo} /> : <Records goTo={goTo} />}
      </div>
    </Inside>
  );
}

/* --- your hut, at Night ------------------------------------------------------------------------- */

export function leaveHut(): void {
  patchStage({ hut: false });
}

/** Your cottage, from the inside: the card on the table, and the seal only this browser can break. */
export function YourHut({ root }: { root: RefObject<HTMLDivElement | null> }) {
  const s = useStage();
  const breakIt = useRef<HTMLButtonElement>(null);
  const inside = s.hut && s.mode === "night" && s.me !== null && s.card !== "none";
  useEffect(() => {
    if (s.hut && !inside) patchStage({ hut: false });
  }, [s.hut, inside]);
  if (!inside || s.me === null) return null;
  const leave = () => {
    leaveHut();
    root.current?.focus({ preventScroll: true });
  };
  const open = s.card === "villager" || s.card === "wolf";
  const wolf = s.card === "wolf";
  const face = open ? s.card : "sealed";
  return (
    <Inside title="Your hut" sub={<>Seat <span className="num">{seatNo(s.me)}</span> · nobody sees in here</>} onLeave={leave} {...(s.card === "sealed" && s.openCard ? { first: breakIt } : {})}>
      <div className="hut-table">
        <div className={`r-card ${face} ${s.card === "opening" ? "busy" : ""}`}>
          <div className="r-card-in">
            <div className="r-face r-front" aria-hidden={open ? "true" : undefined}>
              <span className="r-seat num">Seat {seatNo(s.me)}</span>
              <span className="r-icon"><LockIcon /></span>
              <span className="r-word">{s.card === "opening" ? "Breaking the seal" : "Sealed"}</span>
              <span className="r-handle num">euint8 · on Sepolia</span>
            </div>
            <div className="r-face r-back" aria-hidden={open ? undefined : "true"}>
              {open && (
                <>
                  <span className="r-seat num">Seat {seatNo(s.me)}</span>
                  <span className="r-icon">{wolf ? <WolfIcon /> : <VillagerIcon />}</span>
                  <span className="r-word">{wolf ? "Wolf" : "Villager"}</span>
                  <span className="r-handle num">
                    {wolf && s.partner !== null ? <>Partner · seat {seatNo(s.partner)}</> : <>{SEATS - WOLVES} villagers · {WOLVES} wolves</>}
                  </span>
                </>
              )}
            </div>
          </div>
        </div>
        <div className="hut-card-say">
          {s.card === "sealed" && (
            <>
              <p className="hut-say">
                Your card lies on the table, still sealed. Only this browser can turn it over: Zama's relayer re-encrypts it for your key alone.
              </p>
              {s.openCard ? (
                <button ref={breakIt} type="button" className="btn btn-play" onClick={() => s.openCard?.()}>
                  Break the seal
                </button>
              ) : (
                <p className="hut-say">Connect the wallet that holds this seat to break it.</p>
              )}
            </>
          )}
          {s.card === "opening" && (
            <p className="hut-say" role="status">
              Breaking the seal. Nothing leaves this browser: the role comes back encrypted to your key and is read here.
            </p>
          )}
          {s.card === "villager" && (
            <p className="hut-say">
              You're a villager. {WOLVES} of the other {SEATS - 1} are wolves. Accuse one each Moon: the earlier you find a wolf, the more it pays.
            </p>
          )}
          {wolf && (
            <p className="hut-say">
              You're a wolf{s.partner !== null && <>, and seat <span className="num">{seatNo(s.partner)}</span> is your partner</>}. Stay unfound:
              your pot is shared by how many villagers never name you.
            </p>
          )}
        </div>
      </div>
    </Inside>
  );
}

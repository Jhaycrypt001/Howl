// /proof: every claim Howl makes, checked by this browser against Sepolia and Zama. lib/proof.ts
// does the reading; this only lays it out and runs the per-game checks on request.
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { HOWL_ADDRESS } from "@howl/shared/addresses.ts";
import { formatCusdt, SEATS, type Phase } from "@howl/shared/rules.ts";
import { ZAMA_SEPOLIA } from "@howl/shared/sepolia.ts";
import { EXPLORER, shortAddress } from "../lib/chain.ts";
import {
  blindness,
  picksFromServer,
  picksFromZama,
  readContract,
  readGame,
  readGames,
  GAMES_PER_PAGE,
  recompute,
  samePicks,
  type ContractFacts,
  type Game,
  type GamesPage,
  type Picks,
  type PicksFrom,
  type Recompute,
} from "../lib/proof.ts";
import { pathOfRoute } from "./nav.ts";
import "./proof.css";

type Load =
  | { status: "reading" }
  | { status: "done"; facts: ContractFacts }
  | { status: "error"; message: string };

/** What the games part of the page shows: a page of settled games, or one table looked up by number. */
type Shown = { kind: "page"; page: GamesPage } | { kind: "table"; id: number; game: Game | null; phase: Phase };

const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e)).split("\n")[0]!.slice(0, 240);
const idParam = (k: string): number | null => {
  const v = new URLSearchParams(location.search).get(k);
  return v && /^\d{1,7}$/.test(v) && Number(v) > 0 ? Number(v) : null;
};

const Mark = ({ ok }: { ok: boolean }) => <span className={ok ? "pf-ok" : "pf-bad"}>{ok ? "✓" : "✗"}</span>;

const addr = (a: string) => (
  <a href={`${EXPLORER}/address/${a}`} target="_blank" rel="noreferrer" className="pf-mono">
    {shortAddress(a)}
  </a>
);

const NOT_SETTLED: Partial<Record<Phase, string>> = {
  Filling: "is still filling",
  Night: "is being played right now",
  Revealing: "is being revealed right now",
  Cancelled: "was cancelled before it filled",
  Aborted: "was aborted",
};

export function Proof() {
  const [load, setLoad] = useState<Load>({ status: "reading" });
  const [tick, setTick] = useState(0);
  // Which page: the table id it starts from (null = the newest), the starts of the pages before it
  // (for "Newer"), and a table looked up by number, which sits on top of the page until closed.
  const [from, setFrom] = useState<number | null>(() => idParam("from"));
  const [trail, setTrail] = useState<(number | null)[]>([]);
  const [table, setTable] = useState<number | null>(() => idParam("table"));
  const [shown, setShown] = useState<Shown | null>(null);
  const [busy, setBusy] = useState(false);
  const [gamesErr, setGamesErr] = useState<string | null>(null);
  const [again, setAgain] = useState(0);

  useEffect(() => {
    let live = true;
    setLoad({ status: "reading" });
    readContract()
      .then((facts) => live && setLoad({ status: "done", facts }))
      .catch((e: unknown) => live && setLoad({ status: "error", message: errText(e) }));
    return () => {
      live = false;
    };
  }, [tick]);

  const facts = load.status === "done" ? load.facts : null;
  useEffect(() => {
    if (!facts) return;
    const u = new URL(location.href);
    u.searchParams.delete("from");
    u.searchParams.delete("table");
    if (table !== null) u.searchParams.set("table", String(table));
    else if (from !== null) u.searchParams.set("from", String(from));
    history.replaceState(history.state, "", u);

    let live = true;
    setBusy(true);
    setGamesErr(null);
    (async (): Promise<Shown> => {
      if (table === null) return { kind: "page", page: await readGames(facts, { from }) };
      const one = await readGame(facts, table);
      return "game" in one
        ? { kind: "table", id: table, game: one.game, phase: "Settled" }
        : { kind: "table", id: table, game: null, phase: one.phase };
    })()
      .then((s) => live && setShown(s))
      .catch((e: unknown) => live && setGamesErr(errText(e)))
      .finally(() => live && setBusy(false));
    return () => {
      live = false;
    };
  }, [facts, from, table, again]);

  const nav = {
    older: (page: GamesPage) => {
      if (page.older === null) return;
      setTrail((t) => [...t, from]);
      setFrom(page.older);
    },
    newer: () => {
      setFrom(trail.at(-1) ?? null);
      setTrail((t) => t.slice(0, -1));
    },
    newest: () => {
      setTrail([]);
      setFrom(null);
    },
    find: (id: number) => setTable(id),
    back: () => setTable(null),
    retry: () => setAgain((n) => n + 1),
  };

  return (
    <section className="g-view pf">
      <header className="g-view-head">
        <p className="g-eyebrow">Don't trust us</p>
        <h1>Proof</h1>
        <p className="g-lede">
          Everything below is read from Sepolia by your browser, at one block, through public RPCs and Zama's own ACL
          contract. Howl's server is asked for one thing only: each finished game's accusations. You can open those from
          Zama instead.
        </p>
      </header>

      {load.status === "reading" && (
        <article className="g-card">
          <p className="l-reading">Reading Howl from Sepolia…</p>
        </article>
      )}
      {load.status === "error" && (
        <article className="g-card">
          <p className="g-warn">Couldn't read Sepolia: {load.message}</p>
          <button className="btn btn-line" onClick={() => setTick((t) => t + 1)}>
            Try again
          </button>
        </article>
      )}
      {facts && (
        <>
          <p className="pf-block g-fine">
            Read at Sepolia block #{facts.block.toString()}. {facts.tableCount.toLocaleString()} tables opened so far.
          </p>
          <ContractCard facts={facts} />
          <GamesBar facts={facts} shown={shown} table={table} onFind={nav.find} onBack={nav.back} />
          {gamesErr ? (
            <article className="g-card">
              <p className="g-warn">Couldn't read the games from Sepolia: {gamesErr}</p>
              <button className="btn btn-line" onClick={nav.retry}>
                Try again
              </button>
            </article>
          ) : !shown ? (
            <article className="g-card">
              <p className="l-reading">Reading the newest settled games and every card's permissions…</p>
            </article>
          ) : (
            <div className={busy ? "pf-games-wrap busy" : "pf-games-wrap"} aria-busy={busy}>
              <Games
                shown={shown}
                tableCount={facts.tableCount}
                pager={
                  shown.kind === "page" && (
                    <Pager
                      page={shown.page}
                      busy={busy}
                      canNewer={from !== null}
                      hasTrail={trail.length > 0}
                      onNewer={nav.newer}
                      onNewest={nav.newest}
                      onOlder={() => nav.older(shown.page)}
                    />
                  )
                }
              />
            </div>
          )}
        </>
      )}
    </section>
  );
}

function ContractCard({ facts }: { facts: ContractFacts }) {
  return (
    <article className="g-card">
      <h2>The contract</h2>
      <ul className="pf-list">
        <li>
          <Mark ok={facts.codeBytes > 0} /> Howl lives at{" "}
          <a href={`${EXPLORER}/address/${HOWL_ADDRESS}#code`} target="_blank" rel="noreferrer" className="pf-mono">
            {shortAddress(HOWL_ADDRESS)}
          </a>{" "}
          with {facts.codeBytes.toLocaleString()} bytes of code. Its source is verified on Etherscan, so you can read
          the code that's running.
        </li>
        <li>
          <Mark ok={facts.noProxy} /> Not a proxy: all three EIP-1967 slots (implementation, admin, beacon) are empty.
          Nobody can swap the code out from under a table.
        </li>
        <li>
          <Mark ok={facts.viewsAsDeployed} /> Its read-only helper is still {addr(facts.views)}, the one fixed in Howl's
          bytecode at deploy. It only reads.
        </li>
        <li>
          Owner {addr(facts.owner)} can do four things: take the house's cut (
          {formatCusdt(facts.houseBalance)} cUSDT waiting now), change who signs seat passes (now {addr(facts.passSigner)}
          ), pause new tables (now {facts.newTablesPaused ? "paused" : "open"}; games already open play out), and hand
          ownership on or give it up. No function lets the owner move a seated stake, change a payout or read a card. The card check
          is below.
        </li>
      </ul>
    </article>
  );
}

/** Where you are in the games, and a box to check any table by number. */
function GamesBar({
  facts,
  shown,
  table,
  onFind,
  onBack,
}: {
  facts: ContractFacts;
  shown: Shown | null;
  table: number | null;
  onFind: (id: number) => void;
  onBack: () => void;
}) {
  const [typed, setTyped] = useState("");
  const [bad, setBad] = useState<string | null>(null);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const n = Number(typed.trim().replace(/^#/, ""));
    if (!Number.isInteger(n) || n < 1) return setBad("Type a table number, like 12.");
    if (n > facts.tableCount) return setBad(`There's no table #${n} yet: ${facts.tableCount.toLocaleString()} have opened so far.`);
    setBad(null);
    setTyped("");
    onFind(n);
  };

  let where: ReactNode = "Settled games";
  if (table !== null) where = <>Table #{table}</>;
  else if (shown?.kind === "page" && shown.page.games.length) {
    const g = shown.page.games;
    where = (
      <>
        {g.length} settled {g.length === 1 ? "game" : "games"} · tables #{g[0]!.id}
        {g.length > 1 && <> to #{g.at(-1)!.id}</>}
      </>
    );
  }

  return (
    <div className="pf-bar">
      <div className="pf-where">
        <p className="g-eyebrow">The games</p>
        <p className="pf-range">{where}</p>
        {table !== null && (
          <button type="button" className="g-textbtn" onClick={onBack}>
            ← Back to all games
          </button>
        )}
      </div>
      <form className="pf-find" onSubmit={submit} noValidate>
        <label htmlFor="pf-table">Check one table</label>
        <div className="pf-find-row">
          <input
            id="pf-table"
            inputMode="numeric"
            autoComplete="off"
            placeholder={`Table # (1 to ${facts.tableCount})`}
            value={typed}
            onChange={(e) => setTyped(e.target.value.slice(0, 8))}
          />
          <button className="btn btn-line" type="submit" disabled={!typed.trim()}>
            Check
          </button>
        </div>
        {bad && <p className="g-warn">{bad}</p>}
      </form>
    </div>
  );
}

function Pager(p: {
  page: GamesPage;
  busy: boolean;
  canNewer: boolean;
  hasTrail: boolean;
  onNewer: () => void;
  onNewest: () => void;
  onOlder: () => void;
}) {
  if (!p.canNewer && p.page.older === null) return null;
  return (
    <nav className="pf-pager" aria-label="Pages of settled games">
      {p.hasTrail ? (
        <button className="btn btn-line" disabled={p.busy} onClick={p.onNewer}>
          ← Newer
        </button>
      ) : (
        <button className="btn btn-line" disabled={p.busy || !p.canNewer} onClick={p.onNewest}>
          ← Newest
        </button>
      )}
      <span className="pf-pos">{GAMES_PER_PAGE} games a page, newest first</span>
      <button className="btn btn-line" disabled={p.busy || p.page.older === null} onClick={p.onOlder}>
        Older →
      </button>
    </nav>
  );
}

function Games({ shown, tableCount, pager }: { shown: Shown; tableCount: number; pager: ReactNode }) {
  if (shown.kind === "table" && !shown.game) {
    const why =
      shown.phase === "None"
        ? `There's no table #${shown.id}: ${tableCount.toLocaleString()} tables have opened so far.`
        : `Table #${shown.id} ${NOT_SETTLED[shown.phase] ?? "hasn't settled"}. Only a settled game has payouts and cards to check.`;
    return (
      <article className="g-card">
        <p>{why}</p>
        {shown.phase !== "None" && <a href={pathOfRoute({ view: "table", id: shown.id })}>Open table #{shown.id}</a>}
      </article>
    );
  }
  const games = shown.kind === "table" ? [shown.game!] : shown.page.games;
  const scope =
    shown.kind === "table"
      ? `table #${shown.id}`
      : games.length === 1
        ? "the settled game on this page"
        : `the ${games.length} settled games on this page`;
  return (
    <>
      <BlindCard games={games} scope={scope} />
      <article className="g-card">
        <h2>Every payout, re-scored</h2>
        <p>
          For any settled game, your browser scores the accusations by the contract's rule, splits the pot by its formula
          and compares the result with the payouts the contract wrote. "Ask Zama yourself" opens the accusations straight
          from Zama's relayer, with no Howl server in between. The first time, it loads Zama's SDK (a few MB).
        </p>
        {games.length === 0 ? (
          <p className="g-muted">No game has settled yet.</p>
        ) : (
          <ol className="pf-games">
            {games.map((g) => (
              <GameRow key={g.id} g={g} />
            ))}
          </ol>
        )}
        {pager}
      </article>
    </>
  );
}

function BlindCard({ games, scope }: { games: Game[]; scope: string }) {
  const blind = games.map(blindness);
  const bots = blind.reduce((a, b) => a + b.bots, 0);
  const humans = blind.reduce((a, b) => a + b.humans, 0);
  const botsBlind = blind.every((b) => b.botsBlind);
  const humansSee = blind.every((b) => b.humansSee);
  const ownerSeesNone = blind.every((b) => b.ownerSeesNone);
  const noCardPublic = blind.every((b) => b.noCardPublic);

  return (
    <article className="g-card">
      <h2>Bots are blind</h2>
      {games.length === 0 ? (
        <p>No game has settled yet, so there are no cards to check.</p>
      ) : (
        <ul className="pf-list">
          <li>
            <Mark ok={botsBlind} /> Across {bots} bot seats in {scope}, Zama's ACL says nobody may read a bot's card: not
            the bot's wallet, not Howl's owner, not the public. A bot plays without knowing if it's a wolf.
          </li>
          <li>
            <Mark ok={humansSee} /> The control: each of the {humans} human seats can read its own card, as the game
            needs. So the question really reaches the ACL and gets a real answer.
          </li>
          <li>
            <Mark ok={ownerSeesNone} /> Howl's owner can read nobody's card: checked on all {games.length * SEATS} of them.
          </li>
          <li>
            <Mark ok={noCardPublic} /> No card was ever made public, even after the reveal. Only picks, points and the
            wolves' seats open at the end.
          </li>
        </ul>
      )}
      <p className="g-fine">
        Asked of Zama's ACL at {addr(ZAMA_SEPOLIA.acl)} with <code>isAllowed</code> and{" "}
        <code>isAllowedForDecryption</code>, for every seat of {scope}. Page through for the rest, or check any table by
        number above.
      </p>
    </article>
  );
}

type Check =
  | { status: "idle" }
  | { status: "busy"; from: PicksFrom }
  | { status: "waiting" }
  | { status: "done"; from: PicksFrom; r: Recompute; agrees?: boolean | undefined }
  | { status: "error"; from: PicksFrom; message: string };

function GameRow({ g }: { g: Game }) {
  const [check, setCheck] = useState<Check>({ status: "idle" });
  const [server, setServer] = useState<{ picks: Picks; wolves: [number, number] } | null>(null);
  const humans = g.seats.filter((s) => !s.blind).length;
  const paid = g.seats.filter((s) => s.owed > 0n);

  const run = async (from: PicksFrom) => {
    setCheck({ status: "busy", from });
    try {
      if (from === "server") {
        const got = await picksFromServer(g.id);
        if (!got) return setCheck({ status: "waiting" });
        setServer(got);
        setCheck({ status: "done", from, r: recompute(g, got.picks, got.wolves) });
      } else {
        const picks = await picksFromZama(g);
        // Zama opens picks only; the wolves come from the contract itself, so this compares the
        // payouts alone, and says whether the server's copy (if fetched) said the same.
        const r = recompute(g, picks, g.wolves);
        setCheck({ status: "done", from, r, agrees: server ? samePicks(server.picks, picks) : undefined });
      }
    } catch (e) {
      setCheck({ status: "error", from, message: errText(e) });
    }
  };

  const busy = check.status === "busy";
  return (
    <li className="pf-game">
      <div className="pf-game-head">
        <a href={pathOfRoute({ view: "table", id: g.id })}>
          #{g.id} {g.name || "Unnamed"}
        </a>
        <span className="g-muted">
          {humans} {humans === 1 ? "person" : "people"}, {SEATS - humans} bots · {g.moonSecs} s Moons · wolves in seats{" "}
          {g.wolves[0] + 1} and {g.wolves[1] + 1} · house {formatCusdt(g.house)} · {paid.length} seats paid
        </span>
      </div>
      <div className="pf-game-actions">
        <button className="btn btn-line" disabled={busy} onClick={() => void run("server")}>
          Check the payouts
        </button>
        <button className="btn btn-ghost" disabled={busy} onClick={() => void run("zama")}>
          Ask Zama yourself
        </button>
      </div>
      <Result check={check} />
    </li>
  );
}

function Result({ check }: { check: Check }) {
  if (check.status === "idle") return null;
  if (check.status === "busy")
    return <p className="l-reading">{check.from === "zama" ? "Asking Zama's relayer to open the accusations…" : "Fetching the accusations…"}</p>;
  if (check.status === "waiting") return <p className="g-warn">Howl's server is still opening this game. Try again in a few seconds.</p>;
  if (check.status === "error")
    return (
      <p className="g-warn">
        {check.from === "zama" ? "Zama's relayer" : "Howl's server"} didn't answer: {check.message}
      </p>
    );
  const { r, from, agrees } = check;
  const all = r.wolvesMatch && r.payoutsMatch && r.houseMatch;
  return (
    <div className="pf-result">
      <p>
        <Mark ok={all} /> Scored {r.picks} accusations{from === "zama" ? " opened by Zama for this browser" : ""}.
        Villagers found wolf A {r.found[0]} times and wolf B {r.found[1]} times.
      </p>
      <ul className="pf-list pf-tight">
        {from === "server" && (
          <li>
            <Mark ok={r.wolvesMatch} /> The wolves the KMS opened are the wolves the contract recorded.
          </li>
        )}
        <li>
          <Mark ok={r.payoutsMatch} /> All {SEATS} payouts match what the contract wrote, to the last unit.
        </li>
        <li>
          <Mark ok={r.houseMatch} /> The house's cut matches.
        </li>
        {agrees !== undefined && (
          <li>
            <Mark ok={agrees} /> Zama's answer is the same as the copy Howl's server keeps.
          </li>
        )}
      </ul>
    </div>
  );
}

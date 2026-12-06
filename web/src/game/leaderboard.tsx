// The leaderboard: every player ranked by what settle() paid them, net of their stakes. The server
// reads each settled table from the chain once (server/src/leaderboard); this lays it out, a page
// of 25 at a time, so it stays one screen tall however many people play.
import { useCallback, useEffect, useRef, useState } from "react";
import { PAGE_SIZE, PERIOD_LABEL, PERIODS, type LeaderboardReply, type Period, type Standing } from "@howl/shared/leaderboard.ts";
import { formatCusdt, STAKE } from "@howl/shared/rules.ts";
import { api, isUnreachable } from "../lib/api.ts";
import { EXPLORER, shortAddress, useVisibleInterval } from "../lib/chain.ts";
import type { Session } from "../lib/session.ts";
import "./leaderboard.css";

type Load = { status: "loading" } | { status: "done"; data: LeaderboardReply } | { status: "error"; message: string };

/** Two decimals for reading; the exact amount, to the unit, is in each figure's tooltip. */
const money = (units: bigint): string =>
  (Number(units) / 1e6).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const exact = (units: bigint): string => `${units < 0n ? "−" : ""}${formatCusdt(units < 0n ? -units : units)} cUSDT exactly`;
const signed = (units: bigint): string => (units > 0n ? "+" : units < 0n ? "−" : "") + money(units < 0n ? -units : units);

function ago(secs: number, t: number): string {
  const d = Math.max(0, t - secs);
  if (d < 60) return "just now";
  if (d < 3600) return `${Math.floor(d / 60)} min ago`;
  if (d < 86_400) return `${Math.floor(d / 3600)} h ago`;
  return `${Math.floor(d / 86_400)} d ago`;
}

function until(secs: number, t: number): string {
  const d = Math.max(0, secs - t);
  const days = Math.floor(d / 86_400);
  const h = Math.floor((d % 86_400) / 3600);
  const m = Math.floor((d % 3600) / 60);
  return days ? `${days}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`;
}

/** The period, the bots switch and the page live in the address, so a link shows what you saw. */
function fromUrl(): { period: Period; bots: boolean; page: number } {
  const sp = new URLSearchParams(location.search);
  const p = sp.get("period");
  const page = Number(sp.get("page"));
  return {
    period: (PERIODS as readonly string[]).includes(p ?? "") ? (p as Period) : "week",
    bots: sp.get("bots") === "1",
    page: Number.isInteger(page) && page > 0 ? page : 1,
  };
}

export function Leaderboard({ session, signIn }: { session: Session; signIn: () => void }) {
  const first = useRef(fromUrl()).current;
  const [period, setPeriod] = useState<Period>(first.period);
  const [bots, setBots] = useState(first.bots);
  const [page, setPage] = useState(first.page);
  const [typed, setTyped] = useState("");
  const [q, setQ] = useState("");
  const [load, setLoad] = useState<Load>({ status: "loading" });
  const [busy, setBusy] = useState(false);
  const seq = useRef(0);

  // A search waits for the typing to stop.
  useEffect(() => {
    const t = window.setTimeout(() => {
      const next = typed.trim();
      setQ((old) => {
        if (old !== next) setPage(1);
        return next;
      });
    }, 300);
    return () => window.clearTimeout(t);
  }, [typed]);

  useEffect(() => {
    const sp = new URLSearchParams(location.search);
    sp.set("period", period);
    if (bots) sp.set("bots", "1");
    else sp.delete("bots");
    if (page > 1) sp.set("page", String(page));
    else sp.delete("page");
    history.replaceState(history.state, "", `${location.pathname}?${sp.toString()}`);
  }, [period, bots, page]);

  const fetchNow = useCallback(async () => {
    const mine = ++seq.current;
    setBusy(true);
    const sp = new URLSearchParams({ period, page: String(page) });
    if (bots) sp.set("bots", "1");
    if (q) sp.set("q", q);
    try {
      const data = await api<LeaderboardReply>(`/leaderboard?${sp.toString()}`);
      if (mine !== seq.current) return;
      setLoad({ status: "done", data });
      if (data.page !== page) setPage(data.page);
    } catch (e) {
      if (mine !== seq.current) return;
      setLoad((old) =>
        old.status === "done"
          ? old // a failed refresh keeps the board that was showing
          : { status: "error", message: isUnreachable(e) ? "Howl's server isn't answering." : e instanceof Error ? e.message : String(e) },
      );
    } finally {
      if (mine === seq.current) setBusy(false);
    }
  }, [period, bots, page, q]);

  // Fresh on every change, and every 30 seconds while the page is looked at.
  useVisibleInterval(() => void fetchNow(), 30_000, [fetchNow]);

  const pick = (p: Period) => {
    setPeriod(p);
    setPage(1);
  };

  return (
    <section className="g-view lb">
      <header className="g-view-head">
        <p className="g-eyebrow">The hunt so far</p>
        <h1>Leaderboard</h1>
        <p className="g-lede">
          Every player ranked by what the contract paid them, minus the stakes they put in. Each settled table is read
          from Sepolia, so nothing here is entered by hand.
        </p>
      </header>

      <div className="lb-bar">
        <div className="lb-seg" role="tablist" aria-label="Period">
          {PERIODS.map((p) => (
            <button key={p} role="tab" aria-selected={period === p} className={period === p ? "on" : ""} onClick={() => pick(p)}>
              {PERIOD_LABEL[p]}
            </button>
          ))}
        </div>
        <label className="lb-switch">
          <input
            type="checkbox"
            checked={bots}
            onChange={(e) => {
              setBots(e.target.checked);
              setPage(1);
            }}
          />
          <span>Show bots</span>
        </label>
        <label className="lb-search">
          <span className="l-sr">Find a player</span>
          <input
            type="search"
            value={typed}
            maxLength={42}
            placeholder="Find @handle or 0x…"
            onChange={(e) => setTyped(e.target.value)}
            spellCheck={false}
            autoComplete="off"
          />
        </label>
      </div>

      {load.status === "loading" && (
        <article className="g-card">
          <p className="l-reading">Reading the settled tables…</p>
        </article>
      )}
      {load.status === "error" && (
        <article className="g-card">
          <p className="g-warn">Couldn't load the leaderboard: {load.message}</p>
          <button className="btn btn-line" onClick={() => void fetchNow()}>
            Try again
          </button>
        </article>
      )}
      {load.status === "done" && (
        <Board data={load.data} busy={busy} session={session} signIn={signIn} setPage={setPage} pick={pick} clearSearch={() => setTyped("")} />
      )}
    </section>
  );
}

function Board({
  data,
  busy,
  session,
  signIn,
  setPage,
  pick,
  clearSearch,
}: {
  data: LeaderboardReply;
  busy: boolean;
  session: Session;
  signIn: () => void;
  setPage: (n: number) => void;
  pick: (p: Period) => void;
  clearSearch: () => void;
}) {
  const t = data.at;
  const when = data.period === "all" ? "" : data.period === "week" ? " this week" : " today";
  const first = (data.page - 1) * PAGE_SIZE + 1;
  const last = first + data.rows.length - 1;

  return (
    <>
      <div className="lb-stats">
        <Stat label="Players ranked" value={data.totals.players.toLocaleString()} />
        <Stat label="Games settled" value={data.totals.games.toLocaleString()} />
        <Stat label="Paid out" value={money(BigInt(data.totals.paid))} unit="cUSDT" />
        {data.resetsAt !== null ? (
          <Stat label={data.period === "week" ? "Resets Monday 00:00 UTC" : "Resets 00:00 UTC"} value={until(data.resetsAt, t)} />
        ) : (
          <Stat label="Counted since" value="Table #1" />
        )}
      </div>

      <You me={data.me} session={session} signIn={signIn} when={when} />

      <article className={`g-card lb-card${busy ? " busy" : ""}`}>
        {data.rows.length === 0 ? (
          <div className="lb-empty">
            {data.q ? (
              <>
                <h2>No player matches “{data.q}”</h2>
                <p>Search takes the start of an X handle, a bot's name, or a wallet address.</p>
                <button className="btn btn-line" onClick={clearSearch}>
                  Clear the search
                </button>
              </>
            ) : (
              <>
                <h2>Nobody has finished a game{when} yet</h2>
                <p>
                  A table settles after its third Moon, and its players land here within a minute.
                  {data.bots ? "" : " Bots are hidden: switch them on to see games bots finished."}
                </p>
                {data.period !== "all" && (
                  <button className="btn btn-line" onClick={() => pick("all")}>
                    See all time
                  </button>
                )}
              </>
            )}
          </div>
        ) : (
          <div className="lb-scroll">
            <table className="g-table lb-table">
              <thead>
                <tr>
                  <th className="lb-rank">#</th>
                  <th>Player</th>
                  <th className="r">Games</th>
                  <th className="r lb-opt" title="Games that paid back more than the stake">Up in</th>
                  <th className="r lb-opt" title="Games dealt a wolf's card">Wolf</th>
                  <th className="r lb-opt">Paid</th>
                  <th className="r">Net cUSDT</th>
                </tr>
              </thead>
              <tbody>
                {data.rows.map((s) => (
                  <Row key={`${s.kind}:${s.handle ?? s.address}:${s.rank}`} s={s} t={t} />
                ))}
              </tbody>
            </table>
          </div>
        )}

        {data.total > 0 && (
          <nav className="lb-pager" aria-label="Pages">
            <button className="btn btn-ghost" disabled={data.page <= 1} onClick={() => setPage(data.page - 1)}>
              ← Previous
            </button>
            <span className="lb-pos">
              {first.toLocaleString()}–{last.toLocaleString()} of {data.total.toLocaleString()} · page {data.page} of {data.pages}
            </span>
            <button className="btn btn-ghost" disabled={data.page >= data.pages} onClick={() => setPage(data.page + 1)}>
              Next →
            </button>
          </nav>
        )}

        <p className="g-fine lb-fine">
          Net is everything settle() paid a player, minus {formatCusdt(STAKE)} cUSDT for each seat they took. One row per X
          account, whichever wallet it played from; a wallet no single account held a seat pass for ranks on its own. Ties
          share a rank. Weeks and days are UTC. Re-check any table's payouts on <a href="/play/proof">Proof</a>.
          {data.pending > 0 && ` ${data.pending} newly settled ${data.pending === 1 ? "table is" : "tables are"} still being read in.`}
        </p>
      </article>
    </>
  );
}

function Stat({ label, value, unit }: { label: string; value: string; unit?: string }) {
  return (
    <div className="lb-stat">
      <span className="lb-stat-v">
        {value}
        {unit && <small> {unit}</small>}
      </span>
      <span className="lb-stat-l">{label}</span>
    </div>
  );
}

function You({ me, session, signIn, when }: { me: Standing | null; session: Session; signIn: () => void; when: string }) {
  if (session.status === "out")
    return (
      <div className="lb-you">
        <p>Sign in with X to see where you stand.</p>
        <button className="btn btn-line" onClick={signIn}>
          Sign in with X
        </button>
      </div>
    );
  if (session.status !== "in") return null;
  if (!me)
    return (
      <div className="lb-you">
        <p>You haven't finished a game{when}. Rank comes with your first settled table.</p>
        <a className="btn btn-line" href="/play">
          Find a table
        </a>
      </div>
    );
  const net = BigInt(me.net);
  return (
    <div className="lb-you ranked">
      <span className="lb-you-rank">#{me.rank.toLocaleString()}</span>
      <p>
        That's you{when}: <strong className={net > 0n ? "up" : ""} title={exact(net)}>{signed(net)} cUSDT</strong> over {me.games}{" "}
        {me.games === 1 ? "game" : "games"}, up in {me.up}.
      </p>
    </div>
  );
}

function Who({ s }: { s: Standing }) {
  if (s.kind === "x")
    return (
      <span className="lb-who">
        {s.avatar ? (
          <img className="lb-av" src={s.avatar} alt="" loading="lazy" referrerPolicy="no-referrer" />
        ) : (
          <span className="lb-av lb-av-none" aria-hidden="true">
            {(s.handle ?? "?").slice(0, 1).toUpperCase()}
          </span>
        )}
        <span className="lb-names">
          {s.handle ? (
            <a href={`https://x.com/${s.handle}`} target="_blank" rel="noreferrer">
              @{s.handle}
            </a>
          ) : (
            <span>An X player</span>
          )}
          {s.name && s.name !== s.handle && <small>{s.name}</small>}
        </span>
      </span>
    );
  if (s.kind === "bot")
    return (
      <span className="lb-who">
        <span className="lb-av lb-av-none" aria-hidden="true">
          {(s.handle ?? "B").slice(0, 1)}
        </span>
        <span className="lb-names">
          <span>
            {s.handle} <span className="l-bot">Bot</span>
          </span>
        </span>
      </span>
    );
  return (
    <span className="lb-who">
      <span className="lb-av lb-av-none" aria-hidden="true">
        0x
      </span>
      <span className="lb-names">
        <a href={`${EXPLORER}/address/${s.address}`} target="_blank" rel="noreferrer" className="lb-mono">
          {shortAddress(s.address ?? "")}
        </a>
        <small>Wallet</small>
      </span>
    </span>
  );
}

function Row({ s, t }: { s: Standing; t: number }) {
  const net = BigInt(s.net);
  return (
    <tr className={`${s.me ? "me " : ""}${s.rank <= 3 ? `lb-top lb-top${s.rank}` : ""}`}>
      <td className="lb-rank">
        <span className="lb-badge">{s.rank}</span>
      </td>
      <td>
        <Who s={s} />
      </td>
      <td className="r num">
        {s.games}
        <small className="lb-last">{ago(s.last, t)}</small>
      </td>
      <td className="r num lb-opt">{s.up}</td>
      <td className="r num lb-opt">{s.wolf}</td>
      <td className="r num lb-opt" title={exact(BigInt(s.won))}>{money(BigInt(s.won))}</td>
      <td className={`r num lb-net ${net > 0n ? "up" : net < 0n ? "down" : ""}`} title={exact(net)}>
        {signed(net)}
      </td>
    </tr>
  );
}

// The lobby: every table worth joining, one table's seats with the take-a-seat card, and the
// Create table dialog.
//
// Seats and tables come from Howl's server, which reads them from the chain (one table's seats at
// request time, the list from the keeper's cache of it). A seat is paid for by the player's own
// wallet, straight to cUSDT and Howl: the server only signs the seat pass that lets an X account
// sit, and never sees a key or a stake before it lands.
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type FormEvent, type MouseEvent, type ReactNode } from "react";
import type { Address, Hex } from "viem";
import { HOWL_ADDRESS } from "@howl/shared/addresses.ts";
import { checkTableName, MOON_PRESETS, moonLength, NAME_MAX_BYTES, type FullMoonView, type LobbyTable, type SeatView, type TableDetail } from "@howl/shared/lobby.ts";
import { split } from "@howl/shared/payout.ts";
import { formatCusdt, HOUSE_BPS, MAX_POINTS, MOON_SECS, MOONS, POT, SEATS, STAKE, WOLVES } from "@howl/shared/rules.ts";
import type { useBalance } from "../lib/balance.ts";
import { EXPLORER, shortAddress } from "../lib/chain.ts";
import { callBots, lobbyMessage, openTable, serverNow, useTable, useTables, type TablesState } from "../lib/lobby.ts";
import type { Session } from "../lib/session.ts";
import { leaveSeat, releasePass, stakeMessage, StakeError, takeSeat, type StakeStep } from "../lib/stake.ts";
import { isBurner, onSepolia, playNow, switchToSepolia, useWallet, type WalletState } from "../lib/wallet.ts";
import { keyBytes, loadEncryptor, warmEncryptor } from "../lib/encrypt.ts";
import { BurnerNote, GasLine, WalletChoice } from "./burner.tsx";
import { CoinsLine, useCoins } from "./coins.tsx";
import { closeCreate, openCreate, useCreateOpen } from "./dialog.ts";
import { pathOfRoute, type Route } from "./nav.ts";
import { AddrMark, useCopy, XLogo } from "./parts.tsx";
import { MoonPill } from "./role.tsx";
import { Room } from "./room.tsx";
import { RevealView } from "./reveal.tsx";
import { useHollowGo, useLobbyStage, useRingsStage, useTableStage } from "../scene/feed.ts";
import { StageHole } from "../scene/hole.tsx";
import { HollowPanel, leaveHollow } from "./hollow.tsx";
import { ElderHut } from "./hut.tsx";

type Balance = ReturnType<typeof useBalance>;
type GoTo = (r: Route, how?: "push" | "replace") => void;
type Connected = Extract<WalletState, { status: "connected" }>;

interface Shared {
  session: Session;
  signIn: () => void;
  wallet: WalletState;
  balance: Balance;
  goTo: GoTo;
}

/* ========================================================================================
 * small pieces
 * ======================================================================================== */

/** A real link (it opens in a new tab, it can be copied) that moves within the game without a reload. */
function RouteLink({ to, goTo, className, children }: { to: Route; goTo: GoTo; className?: string; children: ReactNode }) {
  const onClick = (e: MouseEvent<HTMLAnchorElement>) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    goTo(to);
  };
  return (
    <a href={pathOfRoute(to)} className={className} onClick={onClick}>
      {children}
    </a>
  );
}

const txLink = (tx: Hex, label: string) => (
  <a className="g-textbtn" href={`${EXPLORER}/tx/${tx}`} target="_blank" rel="noreferrer">{label}</a>
);

/** "40 min", "23 h 5 min": how long until a deadline, at the minute. */
function until(secs: number): string {
  if (secs <= 0) return "now";
  if (secs < 3600) return `${Math.max(1, Math.ceil(secs / 60))} min`;
  const h = Math.floor(secs / 3600);
  const m = Math.floor((secs % 3600) / 60);
  return m ? `${h} h ${m} min` : `${h} h`;
}

/** A table still Filling past its 24 hours is waiting to be cancelled, not to be joined. */
const lapsed = (t: LobbyTable, now: number): boolean => t.phase === "Filling" && now >= t.fillsBy;

function phaseWord(t: LobbyTable, now: number): string {
  switch (t.phase) {
    case "Filling":
      return lapsed(t, now) ? "Didn't fill" : "Filling";
    case "Night":
      return "In play";
    case "Revealing":
      return "Revealing";
    case "Settled":
      return "Settled";
    case "Cancelled":
      return "Cancelled";
    case "Aborted":
      return "Aborted";
    default:
      return t.phase;
  }
}

/** Seats taken, as a number and a bar: confirmed stakes solid, stakes still being checked faint. */
function Fill({ taken, confirmed }: { taken: number; confirmed: number }) {
  return (
    <span className="l-fill">
      <span className="num">
        {taken}/{SEATS}
      </span>
      <span className="l-fill-bar" aria-hidden="true">
        <i style={{ width: `${(confirmed / SEATS) * 100}%` }} />
        <i className="p" style={{ width: `${(Math.max(0, taken - confirmed) / SEATS) * 100}%` }} />
      </span>
    </span>
  );
}

function CopyButton({ text, label, className = "g-textbtn" }: { text: string; label: string; className?: string }) {
  const [copied, copy] = useCopy();
  return (
    <button type="button" className={className} onClick={() => copy(text)}>
      <span aria-live="polite">{copied ? "Copied" : label}</span>
    </button>
  );
}

const inviteUrl = (code: string): string => `${location.origin}/play/join/${code}`;
const tableUrl = (id: number): string => `${location.origin}/play/table/${id}`;

/* ========================================================================================
 * the money, from the same function the contract mirrors
 * ======================================================================================== */

const WOLF_A = SEATS - 2;
const WOLF_B = SEATS - 1;
/** One villager finds both wolves early and nobody else scores: that villager takes the whole
 *  villagers' pot. Every other villager missed both wolves, so each wolf fooled 12. */
const LONE_HUNTER = split([MAX_POINTS, ...new Array<number>(SEATS - 1).fill(0)], WOLF_A, WOLF_B, 1, 1);
/** Nobody finds either wolf: no villager scores, so the villagers' pot goes to the wolves too. */
const WOLVES_WALK = split(new Array<number>(SEATS).fill(0), WOLF_A, WOLF_B, 0, 0);
const BEST_VILLAGER = LONE_HUNTER.payouts[0]!;
const BEST_WOLF = WOLVES_WALK.payouts[WOLF_A]!;

/** "10.1×", rounded down: a multiple shown never promises more than the maths gives. */
const times = (units: bigint): string => `${Math.floor(Number((units * 10n) / STAKE)) / 10}×`;

function PotMaths() {
  const s = LONE_HUNTER;
  return (
    <>
      <dl className="l-pot">
        <div>
          <dt>Your stake</dt>
          <dd className="num">{formatCusdt(STAKE)}</dd>
        </div>
        <div>
          <dt>Pot, {SEATS} seats</dt>
          <dd className="num">{formatCusdt(POT)}</dd>
        </div>
        <div>
          <dt>House, {Number(HOUSE_BPS) / 100}%</dt>
          <dd className="num">−{formatCusdt(s.fee)}</dd>
        </div>
        <div className="vill">
          <dt><i />Villagers share</dt>
          <dd className="num">{formatCusdt(s.villagerPot)}</dd>
        </div>
        <div className="wolf">
          <dt><i />Wolves share</dt>
          <dd className="num">{formatCusdt(s.wolfPot)}</dd>
        </div>
      </dl>
      <p className="g-fine">
        Best case: the only villager to find a wolf takes all <span className="num">{formatCusdt(BEST_VILLAGER)}</span> cUSDT
        ({times(BEST_VILLAGER)} the stake). Two wolves nobody finds take <span className="num">{formatCusdt(BEST_WOLF)}</span> each.
      </p>
    </>
  );
}

/* ========================================================================================
 * before you sit down: the checklist, shared by the lobby and the table
 * ======================================================================================== */

function Tick({ done, n }: { done: boolean; n: number }) {
  return (
    <span className={`g-tick ${done ? "done" : ""}`} aria-label={done ? "Done" : `Step ${n}`}>
      {done ? <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 8.5l3 3 6-7" /></svg> : <span className="num">{n}</span>}
    </span>
  );
}

function FundsLine({ b, landed }: { b: Balance; landed: boolean }) {
  const v = b.view;
  switch (v.kind) {
    case "none":
      return <p className="g-muted">Connect a wallet to see this.</p>;
    case "reading":
      return <p className="g-muted">Reading your balance…</p>;
    case "unreadable":
      return <p className="g-warn">Sepolia didn't answer. Trying again.</p>;
    case "empty":
      // A wrap just landed but the node read last is a block behind: say so, not "none".
      if (landed) return <p className="g-muted">Reading your new balance…</p>;
      return <p className="g-have">This wallet doesn't hold any cUSDT yet.</p>;
    case "updating":
      return <p className="g-muted" role="status">{v.revealed ? "Decrypting your new balance…" : "Reading your new balance…"}</p>;
    case "sealed":
      return (
        <div className="g-have-row">
          <p className="g-have">You hold some cUSDT. The amount is sealed.</p>
          <button type="button" className="btn btn-line" disabled={v.busy} onClick={() => void b.reveal()}>
            {v.busy ? "Decrypting…" : "Reveal my balance"}
          </button>
        </div>
      );
    case "open":
      return (
        <p className="g-have">
          You hold <span className="num">{formatCusdt(v.value)}</span> cUSDT
          {v.value >= STAKE ? ", enough for a seat." : `. A seat needs ${formatCusdt(STAKE)}.`}
        </p>
      );
  }
}

/** Known to be short of a stake. A sealed balance isn't: the player may hold plenty. */
function short(b: Balance): boolean {
  const v = b.view;
  return v.kind === "empty" || (v.kind === "open" && v.value < STAKE);
}

/** Sign in, pick a wallet, hold 10 cUSDT; and, at a table, a fourth step: the stake itself. */
function Checklist({
  session,
  signIn,
  wallet,
  balance,
  last,
  tiles = false,
}: Omit<Shared, "goTo"> & { last?: { done: boolean; title: string; body: ReactNode }; tiles?: boolean }) {
  const signed = session.status === "in";
  const connected = wallet.status === "connected";
  const b = balance.view;
  // While a new balance is read, the tick keeps what the last number said rather than flicker.
  const funded = (b.kind === "open" && b.value >= STAKE) || (b.kind === "updating" && b.was !== null && b.was >= STAKE);
  const coins = useCoins(connected ? wallet.address : null);

  return (
    // tiles: the steps side by side on a wide page. A done step drops its explanation either way.
    <ol className={`g-steps${tiles ? " tiles" : ""}`}>
      <li className={signed ? "done" : ""}>
        <Tick done={signed} n={1} />
        <div>
          <h3>Sign in with X</h3>
          <p className="g-step-why">One seat per X account at each table. The contract checks it, not a server.</p>
          {session.status === "in" && <p className="g-have">Signed in as @{session.account.handle}</p>}
          {session.status === "out" && (
            <button type="button" className="btn btn-line" onClick={signIn}><XLogo /> Sign in with X</button>
          )}
          {session.status === "offline" && <p className="g-warn">Howl's server isn't answering right now, so sign-in is unavailable.</p>}
        </div>
      </li>

      <li className={connected && onSepolia(wallet) ? "done" : ""}>
        <Tick done={connected && onSepolia(wallet)} n={2} />
        <div>
          <h3>Pick a wallet</h3>
          <p className="g-step-why">Your stake leaves from it and your winnings land in it.</p>
          {wallet.status === "connected" ? (
            <>
              <p className="g-have"><AddrMark address={wallet.address} /> <span className="num">{shortAddress(wallet.address)}</span> via {wallet.via.name}</p>
              {isBurner(wallet) && <BurnerNote />}
              {onSepolia(wallet) ? (
                <GasLine address={wallet.address} session={session} signIn={signIn} />
              ) : (
                <button type="button" className="btn btn-play" onClick={() => void switchToSepolia().catch(() => undefined)}>Switch to Sepolia</button>
              )}
            </>
          ) : (
            <WalletChoice />
          )}
        </div>
      </li>

      <li className={funded ? "done" : ""}>
        <Tick done={funded} n={3} />
        <div>
          <h3>Hold {formatCusdt(STAKE)} cUSDT</h3>
          <p className="g-step-why">cUSDT is confidential USDT: the amount you hold is encrypted on chain.</p>
          <FundsLine b={balance} landed={coins?.kind === "done"} />
          <CoinsLine wallet={wallet} balance={balance} />
        </div>
      </li>

      {last && (
        <li className={last.done ? "done" : ""}>
          <Tick done={last.done} n={4} />
          <div>
            <h3>{last.title}</h3>
            {last.body}
          </div>
        </li>
      )}
    </ol>
  );
}

/* ========================================================================================
 * the Hollow's landmarks: the page's own lists, checklist and rules, where you're standing
 * ======================================================================================== */

/** Tables still taking seats, the player's own first, each once. */
function takingSeats(tables: TablesState): LobbyTable[] {
  if (tables.kind !== "ok") return [];
  const now = serverNow(tables.skew);
  const seen = new Set<number>();
  return [...tables.list.mine, ...tables.list.open].filter((t) => {
    if (t.phase !== "Filling" || lapsed(t, now) || seen.has(t.id)) return false;
    seen.add(t.id);
    return true;
  });
}

function HollowParts({
  tables,
  here,
  toHere,
  session,
  signIn,
  wallet,
  balance,
  goTo,
}: Shared & { tables: TablesState; here?: number; toHere?: () => void }) {
  const rows = takingSeats(tables);
  const now = tables.kind === "ok" ? serverNow(tables.skew) : 0;
  const board = (
    <>
      {tables.kind === "loading" && <p className="g-muted l-reading" role="status">Reading the tables from Sepolia…</p>}
      {tables.kind === "failed" && <p className="g-warn">{tables.message}</p>}
      {tables.kind === "ok" && rows.length === 0 && (
        <p className="hp-say">
          No table is taking seats right now. Open one and share its link: it takes about fifteen seconds, and Howl pays the gas
          to put it on Sepolia.
        </p>
      )}
      {rows.length > 0 && (
        <ul className="hp-tables">
          {rows.map((t) => (
            <li key={t.id}>
              <div className="hp-t-name">
                <span>{t.name}</span>
                <span className="l-sub">
                  <span className="num">#{t.id}</span>
                  {t.private && <span className="l-badge">Private</span>}
                  <span>
                    <span className="num">{moonLength(t.moonSecs)}</span> a Moon · <span className="num">{until(t.fillsBy - now)}</span> left
                  </span>
                </span>
              </div>
              <Fill taken={t.taken} confirmed={t.confirmed} />
              {t.id === here && toHere ? (
                <button type="button" className="btn btn-play" onClick={toHere}>This table</button>
              ) : (
                <RouteLink to={{ view: "table", id: t.id }} goTo={goTo} className="btn btn-play">Take a seat</RouteLink>
              )}
            </li>
          ))}
        </ul>
      )}
      <button
        type="button"
        className="btn btn-line"
        onClick={() => {
          leaveHollow();
          openCreate();
        }}
      >
        Open a table
      </button>
    </>
  );
  const owl = (
    <>
      <p className="hp-say">
        {SEATS} seats around a fire, {WOLVES} of them wolves, {formatCusdt(STAKE)} cUSDT a seat. Every card is dealt encrypted, so
        nobody, not even Howl, can see who the wolves are until the reveal.
      </p>
      <ol className="hp-steps">
        <li>Take a seat at a fire. When all {SEATS} stakes are confirmed, the cards are dealt.</li>
        <li>The game runs {MOONS} Moons. Each Moon you accuse one seat. Hitting a wolf scores, and the earlier you find it the more it's worth.</li>
        <li>After the last Moon every card is revealed. Villagers share their pot by points; wolves share theirs by how many villagers never found them.</li>
      </ol>
      <PotMaths />
      <RouteLink to={{ view: "pays" }} goTo={goTo} className="g-link">Points, edge cases and three endings worked through</RouteLink>
      <p className="g-fine">A practice table, to learn against the Owl before you stake anything, isn't built yet.</p>
    </>
  );
  return (
    <HollowPanel
      board={board}
      well={<Checklist session={session} signIn={signIn} wallet={wallet} balance={balance} />}
      owl={owl}
      hall={<ElderHut goTo={goTo} />}
    />
  );
}

/* ========================================================================================
 * the lobby
 * ======================================================================================== */

export function Lobby({ session, signIn, wallet, balance, goTo }: Shared) {
  const who = session.status === "in" ? `in:${session.account.xId}` : session.status;
  const { state, reload } = useTables(who);
  useLobbyStage();
  useRingsStage(state.kind === "ok" ? state.list : null, state.kind === "ok" ? state.skew : 0);
  useHollowGo((id) => goTo({ view: "table", id }));

  return (
    <section className="g-view">
      <header className="g-view-head l-head">
        <div>
          <p className="g-eyebrow">The Hollow</p>
          <h1>Tables</h1>
          <p className="g-lede">
            {SEATS} seats, {WOLVES} wolves, {formatCusdt(STAKE)} cUSDT a seat. Every card is dealt encrypted, so nobody, not even
            us, can see who the wolves are until the reveal.
          </p>
        </div>
        <button type="button" className="btn btn-play" onClick={openCreate}>Open a table</button>
      </header>

      <StageHole
        className="l-stage"
        label="The Hollow at night: a forest clearing where every table taking seats is a ring of lanterns round a fire. Every table it shows is also listed below."
      >
        <HollowParts tables={state} session={session} signIn={signIn} wallet={wallet} balance={balance} goTo={goTo} />
      </StageHole>

      {state.kind === "loading" && (
        <article className="g-card">
          <p className="g-muted l-reading" role="status">Reading the tables from Sepolia…</p>
        </article>
      )}
      {state.kind === "failed" && (
        <article className="g-card">
          <h2>Open tables</h2>
          <p className="g-warn">{state.message}</p>
          <button type="button" className="btn btn-line" onClick={reload}>Try again</button>
        </article>
      )}
      {state.kind === "ok" && (
        <>
          {state.stale && <p className="l-stale" role="status">Howl's server didn't answer just now. This is the list from the last read.</p>}
          {state.list.fullMoon && <FullMoon fm={state.list.fullMoon} list={state.list} skew={state.skew} goTo={goTo} />}
          {state.list.mine.length > 0 && <YourTables tables={state.list.mine} now={serverNow(state.skew)} goTo={goTo} />}
          <article className="g-card">
            <div className="l-card-head">
              <h2>Open tables</h2>
              <p>Public tables still taking seats</p>
            </div>
            {state.list.open.length ? (
              <PagedRows tables={state.list.open} now={serverNow(state.skew)} goTo={goTo} label="Open tables" />
            ) : (
              <div className="l-none">
                <p>
                  No public table is taking seats right now. Open one and share its link: it takes about fifteen seconds, and Howl
                  pays the gas to put it on Sepolia.
                </p>
                <button type="button" className="btn btn-line" onClick={openCreate}>Open a table</button>
              </div>
            )}
          </article>
          {state.list.live.length > 0 && (
            <article className="g-card">
              <div className="l-card-head">
                <h2>In play now</h2>
                <p>Every seat taken, cards dealt</p>
              </div>
              <PagedRows tables={state.list.live} now={serverNow(state.skew)} goTo={goTo} label="Tables in play" />
            </article>
          )}
        </>
      )}

      <article className="g-card">
        <h2>Before you sit down</h2>
        <Checklist session={session} signIn={signIn} wallet={wallet} balance={balance} tiles />
      </article>

      <div className="g-grid l-duo">
        <Pays title="How a table pays" goTo={goTo} />
        <Sees total={state.kind === "ok" ? state.list.total : null} />
      </div>
    </section>
  );
}

/* ========================================================================================
 * the Full Moon: one big table, every day at the same time
 * ======================================================================================== */

/** "03:12:40" to a moment, by the server's clock, ticking every second. */
function clockTo(secs: number): string {
  const s = Math.max(0, Math.floor(secs));
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(Math.floor(s / 3600))}:${p(Math.floor((s % 3600) / 60))}:${p(s % 60)}`;
}

/** A unix time as this browser's local time of day: "21:00". */
const localTime = (at: number): string => new Date(at * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

function useSecond(skew: number): number {
  const [now, setNow] = useState(() => serverNow(skew));
  useEffect(() => {
    const id = window.setInterval(() => setNow(serverNow(skew)), 1000);
    return () => window.clearInterval(id);
  }, [skew]);
  return now;
}

function FullMoon({ fm, list, skew, goTo }: { fm: FullMoonView; list: { open: LobbyTable[]; live: LobbyTable[] }; skew: number; goTo: GoTo }) {
  const now = useSecond(skew);
  const open = list.open.find((t) => t.fullMoon && !lapsed(t, now)) ?? null;
  const live = list.live.find((t) => t.fullMoon) ?? null;
  const hold = Math.round(fm.holdSecs / 60);
  const game = Math.round((60 + MOONS * fm.moonSecs) / 60);
  return (
    <article className="g-card l-fullmoon" aria-labelledby="fm-title">
      <div className="l-fm-moon" aria-hidden="true" />
      <div className="l-fm-body">
        <p className="g-eyebrow">Every day at {fm.atUtc} UTC · {localTime(fm.nextAt)} your time</p>
        {open ? (
          <>
            <h2 id="fm-title">The Full Moon is open</h2>
            <div className="l-fm-row">
              <Fill taken={open.taken} confirmed={open.confirmed} />
              <p className="l-fm-note">
                {now < open.botsAt ? (
                  <>
                    Seats are held for people for <span className="num">{clockTo(open.botsAt - now)}</span>. Then bots fill whatever is
                    still empty, as long as one person is sitting, and the Night begins.
                  </>
                ) : (
                  <>The hold is over: bots are filling the empty seats, so the Night is about to begin.</>
                )}
              </p>
            </div>
            <div className="l-fm-acts">
              <RouteLink to={{ view: "table", id: open.id }} goTo={goTo} className="btn btn-play">Take a seat</RouteLink>
              <span className="g-fine">Table <span className="num">#{open.id}</span> · {moonLength(open.moonSecs)} Moons · about {game} min</span>
            </div>
          </>
        ) : (
          <>
            <h2 id="fm-title">{live ? "Tonight's Full Moon is in play" : "The next Full Moon"}</h2>
            <p className="l-fm-clock num" role="timer" aria-label={`Opens in ${until(fm.nextAt - now)}`}>{clockTo(fm.nextAt - now)}</p>
            <p className="l-fm-note">
              One {SEATS}-seat table, every day at the same time, so everyone turns up together. Seats are held for people for {hold} min;
              then bots fill what's empty, so it always starts if one person is sitting. {moonLength(fm.moonSecs)} Moons, about {game} min.
            </p>
            {live && (
              <div className="l-fm-acts">
                <RouteLink to={{ view: "table", id: live.id }} goTo={goTo} className="btn btn-line">Watch table #{live.id}</RouteLink>
              </div>
            )}
          </>
        )}
      </div>
    </article>
  );
}

/** Rows a page in every list: the lobby stays the same height however many tables there are. */
const PER_PAGE = 5;

/** Still going for this player: taking seats, in the Night, or being revealed. */
const going = (t: LobbyTable, now: number): boolean =>
  (t.phase === "Filling" && !lapsed(t, now)) || t.phase === "Night" || t.phase === "Revealing";

/** "4 min ago", "3 h ago", "2 days ago". */
function ago(secs: number): string {
  if (secs < 60) return "just now";
  if (secs < 3600) return `${Math.floor(secs / 60)} min ago`;
  if (secs < 86_400) return `${Math.floor(secs / 3600)} h ago`;
  const d = Math.floor(secs / 86_400);
  return `${d} ${d === 1 ? "day" : "days"} ago`;
}

/** Yours, split in two: what's still going, and what finished in the last three days. */
function YourTables({ tables, now, goTo }: { tables: LobbyTable[]; now: number; goTo: GoTo }) {
  const active = tables.filter((t) => going(t, now));
  const done = tables.filter((t) => !going(t, now));
  const [pick, setPick] = useState<"active" | "done" | null>(null);
  // Until the player picks, open on what's still going, if anything is.
  const tab = pick ?? (active.length ? "active" : "done");
  const list = tab === "active" ? active : done;
  return (
    <article className="g-card">
      <div className="l-card-head">
        <h2>Your tables</h2>
        <div className="l-seg" role="tablist" aria-label="Your tables">
          <button type="button" role="tab" aria-selected={tab === "active"} className={tab === "active" ? "on" : ""} onClick={() => setPick("active")}>
            In progress <span className="num">{active.length}</span>
          </button>
          <button type="button" role="tab" aria-selected={tab === "done"} className={tab === "done" ? "on" : ""} onClick={() => setPick("done")}>
            Finished <span className="num">{done.length}</span>
          </button>
        </div>
      </div>
      {list.length ? (
        <PagedRows key={tab} tables={list} now={now} goTo={goTo} withInvites={tab === "active"} label={tab === "active" ? "Your tables in progress" : "Your finished tables"} />
      ) : (
        <p className="g-muted l-mine-none">
          {tab === "active" ? "You're not at a table right now. Take a seat at an open one below, or open your own." : "Nothing of yours finished in the last three days."}
        </p>
      )}
      {tab === "done" && (
        <p className="g-fine l-kept">
          Finished tables stay here for three days. Every game ever settled is on{" "}
          <RouteLink to={{ view: "proof" }} goTo={goTo} className="g-link">Proof</RouteLink>, and where you rank is on the{" "}
          <RouteLink to={{ view: "leaderboard" }} goTo={goTo} className="g-link">Leaderboard</RouteLink>.
        </p>
      )}
    </article>
  );
}

/** A list of tables, five to a page. Polls can shrink it under the player: the page stays a real one. */
function PagedRows({ tables, now, goTo, label, withInvites = false }: { tables: LobbyTable[]; now: number; goTo: GoTo; label: string; withInvites?: boolean }) {
  const [page, setPage] = useState(0);
  const pages = Math.max(1, Math.ceil(tables.length / PER_PAGE));
  const p = Math.min(page, pages - 1);
  const rows = tables.slice(p * PER_PAGE, (p + 1) * PER_PAGE);
  return (
    <>
      <TableRows tables={rows} now={now} goTo={goTo} withInvites={withInvites} />
      {pages > 1 && (
        <nav className="l-pager" aria-label={`${label}, pages`}>
          <button type="button" className="btn btn-line" disabled={p === 0} onClick={() => setPage(p - 1)}>← Previous</button>
          <span className="l-pos" aria-live="polite">
            <span className="num">{p * PER_PAGE + 1}–{p * PER_PAGE + rows.length}</span> of <span className="num">{tables.length}</span>
          </span>
          <button type="button" className="btn btn-line" disabled={p >= pages - 1} onClick={() => setPage(p + 1)}>Next →</button>
        </nav>
      )}
    </>
  );
}

/** What the row's button says: what the player can do there now. */
function actWord(t: LobbyTable, filling: boolean): string {
  if (filling) return "Take a seat";
  if (t.phase === "Night") return t.mine ? "Play" : "Watch";
  if (t.phase === "Revealing" || t.phase === "Settled") return "Results";
  return "Open";
}

function TableRows({ tables, now, goTo, withInvites = false }: { tables: LobbyTable[]; now: number; goTo: GoTo; withInvites?: boolean }) {
  return (
    <table className="g-table l-list">
      <thead>
        <tr>
          <th>Table</th>
          <th>Seats</th>
          <th>Moon</th>
          <th>Status</th>
          <th className="r"><span className="l-sr">Open it</span></th>
        </tr>
      </thead>
      <tbody>
        {tables.map((t) => {
          const filling = t.phase === "Filling" && !lapsed(t, now);
          return (
            <tr key={t.id}>
              <td className="l-name">
                <RouteLink to={{ view: "table", id: t.id }} goTo={goTo} className="l-name-link">{t.name}</RouteLink>
                <span className="l-sub">
                  <span className="num">#{t.id}</span>
                  {t.fullMoon && <span className="l-badge l-badge-moon">Full Moon</span>}
                  {t.private && <span className="l-badge">Private</span>}
                  {t.botsFill && <span className="l-badge">Bots fill</span>}
                </span>
              </td>
              <td className="l-seats-cell"><Fill taken={t.taken} confirmed={t.confirmed} /></td>
              <td className="num l-moon">{moonLength(t.moonSecs)}</td>
              <td className="l-status">
                <span className={`l-phase ${filling ? "live" : ""}`}>{phaseWord(t, now)}</span>
                {filling && <span className="l-sub">{until(t.fillsBy - now)} left to fill</span>}
                {t.phase === "Settled" && t.nightEnd > 0 && <span className="l-sub">Ended {ago(now - t.nightEnd)}</span>}
              </td>
              <td className="r l-act">
                {withInvites && t.code && filling && <CopyButton text={inviteUrl(t.code)} label="Copy invite" className="g-textbtn l-copy" />}
                <RouteLink to={{ view: "table", id: t.id }} goTo={goTo} className={`btn ${filling ? "btn-play" : "btn-line"}`}>
                  {actWord(t, filling)}
                </RouteLink>
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

/* ========================================================================================
 * one table
 * ======================================================================================== */

export function TableScreen({ id, code, ...rest }: Shared & { id: number | null; code: string | null }) {
  const { state, refresh } = useTable(id, code);
  const back = (
    <RouteLink to={{ view: "tables" }} goTo={rest.goTo} className="l-back">
      <svg viewBox="0 0 12 12" aria-hidden="true"><path d="M7.5 2.5L4 6l3.5 3.5" /></svg>
      All tables
    </RouteLink>
  );

  if (state.kind !== "ok") {
    const label = state.kind === "resolving" || (state.kind === "missing" && id === null) ? "Invite" : `Table #${id ?? ""}`;
    return (
      <section className="g-view">
        {back}
        <header className="g-view-head">
          <p className="g-eyebrow">{label}</p>
          <h1>{state.kind === "missing" ? "Nothing here" : state.kind === "failed" ? "Couldn't read this table" : "One moment"}</h1>
        </header>
        <article className="g-card g-empty">
          {state.kind === "resolving" && <p className="g-muted l-reading" role="status">Finding the table this invite opens…</p>}
          {state.kind === "loading" && <p className="g-muted l-reading" role="status">Reading table #{state.id} from Sepolia…</p>}
          {state.kind === "missing" && (
            <>
              <p className="g-warn">{state.message}</p>
              <RouteLink to={{ view: "tables" }} goTo={rest.goTo} className="btn btn-line">See the open tables</RouteLink>
            </>
          )}
          {state.kind === "failed" && (
            <>
              <p className="g-warn">{state.message}</p>
              <button type="button" className="btn btn-line" onClick={() => refresh()}>Try again</button>
            </>
          )}
        </article>
      </section>
    );
  }

  return <TableView {...rest} detail={state.detail} skew={state.skew} stale={state.stale} code={code} back={back} refresh={refresh} />;
}

function TableView({
  detail,
  skew,
  stale,
  code,
  back,
  refresh,
  ...shared
}: Shared & { detail: TableDetail; skew: number; stale: boolean; code: string | null; back: ReactNode; refresh: (atLeast?: bigint) => void }) {
  const t = detail.table;
  const now = serverNow(skew);
  const { wallet } = shared;
  const me = wallet.status === "connected" ? wallet.address.toLowerCase() : null;
  const mine = me ? (detail.seats.find((s) => s.player?.toLowerCase() === me) ?? null) : null;
  const taken = detail.seats.filter((s) => s.state !== "Empty").length;
  const confirmed = detail.seats.filter((s) => s.state === "Confirmed").length;
  const filling = t.phase === "Filling" && !lapsed(t, now);
  // Dealt: the game room through the Night, then the reveal, for players and spectators alike.
  const inRoom = t.phase === "Night";
  const revealed = t.phase === "Revealing" || t.phase === "Settled";
  useTableStage(t, detail.seats, skew);
  // The Hollow around this table: its own ring first, then every other table still taking seats.
  const who = shared.session.status === "in" ? `in:${shared.session.account.xId}` : shared.session.status;
  const { state: tables } = useTables(who);
  useRingsStage(tables.kind === "ok" ? tables.list : null, tables.kind === "ok" ? tables.skew : skew, t, taken);
  const toCard = () => {
    leaveHollow();
    const smooth = !matchMedia("(prefers-reduced-motion: reduce)").matches;
    const card = document.querySelector(".l-take");
    if (!card) return;
    // below the sticky header, whose tab row wraps under the bar on phones (so not just --hdr)
    const head = document.querySelector(".g-head")?.getBoundingClientRect().bottom ?? 0;
    const top = card.getBoundingClientRect().top + scrollY - Math.max(0, head) - 12;
    scrollTo({ top: Math.max(0, top), behavior: smooth ? "smooth" : "instant" });
  };
  useHollowGo((id) => (id === t.id ? toCard() : shared.goTo({ view: "table", id })));
  const seatList = (
    <ol className="l-seats">
      {detail.seats.map((s) => <Seat key={s.seat} s={s} mine={mine?.seat === s.seat} />)}
    </ol>
  );

  return (
    <section className="g-view">
      {back}
      <header className="g-view-head l-table-head">
        <p className="g-eyebrow">
          Table <span className="num">#{t.id}</span>
          {t.private ? " · Private" : ""}
        </p>
        <h1>{t.name}</h1>
        <ul className="l-pills" aria-label="About this table">
          {t.phase === "Night" ? (
            <MoonPill t={t} skew={skew} />
          ) : (
            <li className={`l-pill ${filling ? "live" : ""}`}>
              {phaseWord(t, now)}
              {t.phase === "Filling" && <> · <span className="num">{taken}</span> of {SEATS}</>}
            </li>
          )}
          <li className="l-pill"><span className="num">{moonLength(t.moonSecs)}</span> a Moon</li>
          {t.moonSecs <= MOON_SECS.demo && <li className="l-pill">Hard mode</li>}
          {filling && <li className="l-pill">Fills within <span className="num">{until(t.fillsBy - now)}</span></li>}
          {t.botsFill && <li className="l-pill">Bots fill empty seats</li>}
        </ul>
      </header>

      {stale && <p className="l-stale" role="status">Sepolia didn't answer just now. These seats are from the last read.</p>}

      <StageHole
        className={`l-stage ${inRoom ? "room" : revealed ? "reveal" : "table"}`}
        label={
          inRoom || revealed
            ? `Table ${t.id} in the village square, in 3D. Everything it shows is also written in the panels below.`
            : `The Hollow at night, with table ${t.id}'s ring of lanterns round a fire. Everything it shows is also written in the panels below.`
        }
      >
        <HollowParts {...shared} tables={tables} here={t.id} toHere={toCard} />
      </StageHole>

      {inRoom ? (
        <Room t={t} seats={detail.seats} skew={skew} wallet={wallet} passFor={detail.passFor} refresh={refresh} aside={<Sees />} />
      ) : revealed ? (
        <RevealView t={t} detail={detail} wallet={wallet} goTo={shared.goTo} skew={skew} />
      ) : (
        <>
          <article className="g-card l-seats-card">
            <div className="l-card-head">
              <h2>Seats</h2>
              <p className="num">
                {confirmed} confirmed{taken > confirmed ? ` · ${taken - confirmed} being checked` : ""}
              </p>
            </div>
            {seatList}
            {detail.locked && (
              <p className="g-fine">This table is private. You can see which wallets sit here, as anyone can on Sepolia, but not whose X accounts they are.</p>
            )}
            {t.phase === "Filling" && (
              <p className="g-fine">
                The cards are dealt, encrypted, the moment the {SEATS}th seat is confirmed. {WOLVES} of them are wolves.
              </p>
            )}
            {t.botsFill && t.phase === "Filling" && <BotsLine detail={detail} session={shared.session} lapsedNow={lapsed(t, now)} now={now} refresh={refresh} />}
            {filling && <Invite t={t} />}
          </article>

          <SeatCard {...shared} detail={detail} code={code ?? t.code ?? null} mine={mine} lapsedNow={lapsed(t, now)} refresh={refresh} />

          <div className="g-grid l-duo">
            <Pays title="How this table pays" goTo={shared.goTo} />
            <Sees />
          </div>
        </>
      )}
    </section>
  );
}

function Seat({ s, mine }: { s: SeatView; mine: boolean }) {
  const n = String(s.seat + 1).padStart(2, "0");
  if (s.state === "Empty" || !s.player) {
    return (
      <li className="l-seat empty">
        <span className="l-seat-n num"><span className="l-sr">Seat </span>{n}</span>
        <span className="l-seat-who">Open seat</span>
      </li>
    );
  }
  const name = s.bot ? (s.handle ?? shortAddress(s.player)) : s.handle ? `@${s.handle}` : shortAddress(s.player);
  const pending = s.state === "Pending";
  const note = mine ? (pending ? "You · checking stake" : "You") : pending ? "Checking stake" : "Staked";
  return (
    <li className={`l-seat ${pending ? "pending" : "taken"}${mine ? " mine" : ""}`} title={s.player}>
      <span className="l-seat-n num"><span className="l-sr">Seat </span>{n}</span>
      <span className="l-seat-who">
        {s.bot ? <span className="l-bot">Bot</span> : <AddrMark address={s.player} />}
        <span className="l-seat-name">{name}</span>
      </span>
      <span className="l-seat-note">{note}</span>
    </li>
  );
}

/** What Sepolia can see at this table, and what it can't. */
/** The pot maths as a card, with the full worked page one link away. */
function Pays({ title, goTo }: { title: string; goTo: GoTo }) {
  return (
    <article className="g-card">
      <h2>{title}</h2>
      <PotMaths />
      <RouteLink to={{ view: "pays" }} goTo={goTo} className="g-link g-foot">Points, edge cases and three endings worked through</RouteLink>
    </article>
  );
}

/** What the chain shows. On the tables page it also counts every table opened (null while reading). */
function Sees({ total }: { total?: number | null }) {
  return (
    <article className="g-card l-sees">
      <h2>What anyone on Sepolia can see</h2>
      {total !== undefined && (
        <p className="g-count">
          <span className="num">{total ?? "…"}</span>
          <span>{total === 1 ? "table" : "tables"} opened on Howl so far</span>
        </p>
      )}
      <dl>
        <div>
          <dt>Who sits where</dt>
          <dd>Public. Each seat is a wallet address.</dd>
        </div>
        <div>
          <dt>Your stake</dt>
          <dd>Encrypted with Zama FHE before it leaves your browser. The chain publishes one bit about it: was it exactly {formatCusdt(STAKE)} cUSDT.</dd>
        </div>
        <div>
          <dt>Your card</dt>
          <dd>Dealt encrypted when the table fills. Only your wallet can decrypt it: not the other players, not Howl.</dd>
        </div>
      </dl>
      <a className="g-link g-foot" href={`${EXPLORER}/address/${HOWL_ADDRESS}`} target="_blank" rel="noreferrer">
        The Howl contract on Etherscan <span className="num">{shortAddress(HOWL_ADDRESS)}</span>
      </a>
    </article>
  );
}

function Invite({ t }: { t: LobbyTable }) {
  if (t.private && t.code) {
    const url = inviteUrl(t.code);
    return (
      <div className="l-bring">
        <div>
          <h3>Invite your group</h3>
          <p>Only people with this link can take a seat. Strangers can see the table on Sepolia but can't sit at it. Each friend signs in with their own X account: one seat per account.</p>
        </div>
        <div className="l-invite">
          <code>{url}</code>
          <CopyButton text={url} label="Copy link" className="btn btn-line" />
        </div>
      </div>
    );
  }
  if (t.private) return null;
  const url = tableUrl(t.id);
  return (
    <div className="l-bring">
      <div>
        <h3>Bring friends</h3>
        <p>This table is public: it's in the lobby for anyone. Send this link to sit together.</p>
      </div>
      <div className="l-invite">
        <code>{url}</code>
        <CopyButton text={url} label="Copy link" className="btn btn-line" />
      </div>
    </div>
  );
}

/* ========================================================================================
 * taking a seat, and leaving it
 * ======================================================================================== */

// One stake or leave at a time for the whole page. A run belongs to the table and the address it
// started for, so it survives a trip back to the lobby and never shows under another account.
type What = "stake" | "leave";
type SeatRun =
  | { kind: "idle" }
  | { kind: "busy"; what: What; table: number; to: Address; step: StakeStep }
  | { kind: "done"; what: What; table: number; to: Address; tx: Hex; block: bigint; at: number }
  | { kind: "failed"; what: What; table: number; to: Address; text: string; tx: Hex | null };

let run: SeatRun = { kind: "idle" };
const runListeners = new Set<() => void>();

function setRun(next: SeatRun): void {
  run = next;
  for (const l of runListeners) l();
}

function useSeatRun(): SeatRun {
  return useSyncExternalStore(
    (l) => {
      runListeners.add(l);
      return () => runListeners.delete(l);
    },
    () => run,
  );
}

async function startStake(w: Connected, table: number, code: string | null): Promise<void> {
  if (run.kind === "busy") return;
  const base = { what: "stake" as const, table, to: w.address };
  setRun({ kind: "busy", ...base, step: { step: "pass" } });
  try {
    const r = await takeSeat({ provider: w.provider, address: w.address, tableId: table, code, onStep: (step) => setRun({ kind: "busy", ...base, step }) });
    setRun({ kind: "done", ...base, tx: r.tx, block: r.block, at: Date.now() });
  } catch (e) {
    setRun({ kind: "failed", ...base, text: stakeMessage(e), tx: e instanceof StakeError ? e.tx : null });
  }
}

async function startLeave(w: Connected, table: number): Promise<void> {
  if (run.kind === "busy") return;
  const base = { what: "leave" as const, table, to: w.address };
  setRun({ kind: "busy", ...base, step: { step: "checking" } });
  try {
    const r = await leaveSeat({ provider: w.provider, address: w.address, tableId: table, onStep: (step) => setRun({ kind: "busy", ...base, step }) });
    setRun({ kind: "done", ...base, tx: r.tx, block: r.block, at: Date.now() });
  } catch (e) {
    setRun({ kind: "failed", ...base, text: stakeMessage(e), tx: e instanceof StakeError ? e.tx : null });
  }
}

function stepText(what: What, s: StakeStep, burner: boolean): string {
  switch (s.step) {
    case "pass":
      return "Asking Howl for your seat pass…";
    case "encrypting":
      if (s.key) return `Downloading Zama's encryption key to this browser: ${keyBytes(s.key)}. Only the first time; after this it's kept. Keep this tab open.`;
      return `Encrypting your ${formatCusdt(STAKE)} cUSDT stake in this browser. The first time, Zama's FHE keys load too, which can take a minute.`;
    case "checking":
      return what === "stake" ? "Checking Sepolia would take it. Nothing is sent yet…" : "Checking Sepolia would let you leave…";
    case "signing":
      if (what === "stake") return burner ? "Sending your stake…" : "Confirm the stake in your wallet.";
      return burner ? "Leaving…" : "Confirm in your wallet to leave.";
    case "landing":
      return "Sent. Waiting for Sepolia to include it…";
  }
}

/** The right-hand card: the pot, and whatever this player can do at this table right now. */
/** Bots at a bots-welcome table that is still filling: what they're doing, and the button that calls them. */
function BotsLine({ detail, session, lapsedNow, now, refresh }: { detail: TableDetail; session: Session; lapsedNow: boolean; now: number; refresh: (atLeast?: bigint) => void }) {
  const b = detail.bots;
  // The Full Moon holds its seats for people first; nobody can call the bots in early.
  const held = detail.table.fullMoon && now < detail.table.botsAt;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const passFor = session.status === "in" ? detail.passFor : null;
  const seated = passFor !== null && detail.seats.some((s) => s.player?.toLowerCase() === passFor);
  const empty = detail.seats.filter((s) => s.state === "Empty").length;
  const call = () => {
    setBusy(true);
    setError(null);
    callBots(detail.table.id).then(
      () => {
        setBusy(false);
        refresh();
      },
      (e) => {
        setBusy(false);
        setError(lobbyMessage(e));
      },
    );
  };
  const r = b.request;
  const open = r !== null && (r.status === "queued" || r.status === "filling" || r.status === "playing");
  const mins = Math.max(1, Math.round(b.autoAfterSecs / 60));
  let say: ReactNode;
  if (!b.enabled) {
    say = <>Bots are off on this server right now{b.why ? `: ${b.why}` : "."} The table fills with people until they're back.</>;
  } else if (r?.status === "queued") {
    say = (
      <>
        Bots are on their way. {r.position === 1 ? "This table is next in line" : <>This table is <span className="num">{r.position}</span> in line</>}: bots play at
        most <span className="num">{b.tablesMax}</span> tables at once across Howl.
      </>
    );
  } else if (r?.status === "filling") {
    say = <>Bots are sitting down{r.note ? `: ${r.note}` : "."} Each one stakes {formatCusdt(STAKE)} cUSDT from its own wallet, the same as you.</>;
  } else if (r?.status === "failed") {
    say = null;
  } else if (empty === 0) {
    say = null;
  } else if (held) {
    say = (
      <>
        This is the Full Moon: its seats are held for people until {localTime(detail.table.botsAt)} your time (
        <span className="num">{until(detail.table.botsAt - now)}</span> from now). Then bots fill the{" "}
        {empty === 1 ? "last seat" : `${empty} empty seats`}, as long as one person is sitting.
      </>
    );
  } else if (detail.table.fullMoon) {
    say = <>The Full Moon's hold is over. Bots fill the {empty === 1 ? "last seat" : `${empty} empty seats`} as soon as one person is sitting.</>;
  } else {
    say = (
      <>
        If nobody new sits for <span className="num">{mins}</span> min, bots fill the {empty === 1 ? "last seat" : `${empty} empty seats`} on their own.
        {seated ? " You can call them now." : " Anyone seated here can call them now."}
      </>
    );
  }
  return (
    <div className="l-bots">
      {say && <p className="g-fine">{say}</p>}
      {r?.status === "failed" && <p className="g-warn" role="status">The bots couldn't sit here{r.note ? `: ${r.note}` : "."}</p>}
      {error && <p className="g-warn" role="alert">{error}</p>}
      {b.enabled && seated && !open && !held && empty > 0 && !lapsedNow && (
        <button type="button" className="btn btn-line" onClick={call} disabled={busy}>
          {busy ? "Calling the bots…" : r?.status === "failed" ? "Try the bots again" : "Fill with bots now"}
        </button>
      )}
    </div>
  );
}

function SeatCard({
  detail,
  code,
  mine,
  lapsedNow,
  refresh,
  session,
  signIn,
  wallet,
  balance,
}: Shared & { detail: TableDetail; code: string | null; mine: SeatView | null; lapsedNow: boolean; refresh: (atLeast?: bigint) => void }) {
  const t = detail.table;
  const w = wallet.status === "connected" ? wallet : null;
  const r = useSeatRun();
  const ours = r.kind !== "idle" && r.table === t.id && r.to === w?.address ? r : null;
  const { burner } = useWallet();

  // A landed stake or leave: read the seats and the balance again now, from that block or later,
  // so a node a block behind can't put the seat back the way it was.
  const doneAt = ours?.kind === "done" ? ours.block : null;
  useLayoutEffect(() => {
    if (doneAt === null) return;
    refresh(doneAt);
    balance.refresh(doneAt);
  }, [doneAt, refresh, balance.refresh]);

  // A stake whose seat was on screen and then went away was refused by its check: the amount
  // wasn't exactly 10 (a balance too small sends 0), cUSDT sent it straight back, and the keeper
  // freed the seat. If the keeper was quicker than the first read, the seat is never seen; after
  // twenty seconds without it, the same is true.
  const seen = useRef<Hex | null>(null);
  const staked = ours?.kind === "done" && ours.what === "stake" ? ours : null;
  useEffect(() => {
    if (staked && mine) seen.current = staked.tx;
  }, [staked, mine]);
  const refused = staked !== null && mine === null && (seen.current === staked.tx || Date.now() - staked.at > 20_000);

  // Zama's SDK is a big download: fetch it while the player reads, not after they press Stake. Into
  // the encryption worker (see lib/encrypt.ts), which is what the stake uses.
  const canStake = t.phase === "Filling" && !lapsedNow && !detail.locked && mine === null && session.status === "in" && w !== null && onSepolia(w);
  useEffect(() => {
    if (canStake) loadEncryptor();
  }, [canStake]);
  // Seated: the FHE key itself too, while the table fills, so the Night's first seal only encrypts.
  const seatedHere = mine !== null && t.phase === "Filling" && w !== null;
  useEffect(() => {
    if (seatedHere) warmEncryptor();
  }, [seatedHere]);

  const elsewhere = mine ? null : seatedElsewhere(detail, session, w);
  const title = mine ? `Seat ${mine.seat + 1} is yours` : elsewhere ? "You're at this table" : t.phase === "Filling" ? "Take a seat" : "This table";
  let body: ReactNode;

  if (mine && w) {
    body = <YourSeat t={t} mine={mine} w={w} ours={ours} confirmedAll={detail.seats.filter((s) => s.state === "Confirmed").length} />;
  } else if (t.phase === "Night" && elsewhere) {
    body = <Elsewhere other={elsewhere} w={w} burner={burner} playing />;
  } else if (t.phase !== "Filling") {
    body = <p className="l-say">{closedWords(t.phase)}</p>;
  } else if (lapsedNow) {
    body = (
      <p className="l-say">
        This table didn't fill within 24 hours. Anyone can cancel it now, and Howl's keeper does: every stake goes back to the
        wallet it came from.
      </p>
    );
  } else if (detail.locked) {
    body = <p className="l-say">This table is private. You need its invite link to sit down: ask whoever opened it.</p>;
  } else {
    body = (
      <Join
        detail={detail}
        code={code}
        w={w}
        ours={ours}
        refused={refused}
        burner={burner}
        refresh={refresh}
        session={session}
        signIn={signIn}
        wallet={wallet}
        balance={balance}
      />
    );
  }

  return (
    <article className="g-card l-take">
      <h2>{title}</h2>
      <div className="l-take-body">{body}</div>
    </article>
  );
}

/** The wallet this X account sits here with, when it isn't the one connected. */
function seatedElsewhere(detail: TableDetail, session: Session, w: Connected | null): Address | null {
  const passFor = session.status === "in" ? detail.passFor : null;
  const other = passFor !== null && w !== null && passFor !== w.address.toLowerCase() ? passFor : null;
  return other !== null && detail.seats.some((s) => s.player?.toLowerCase() === other) ? other : null;
}

function Elsewhere({ other, w, burner, playing }: { other: Address; w: Connected | null; burner: Address | null; playing: boolean }) {
  const isHowl = burner !== null && burner.toLowerCase() === other;
  return (
    <div className="l-say">
      <p className="l-in">
        Your X account sits here with <AddrMark address={other} /> <span className="num">{shortAddress(other)}</span>. One seat per account:
        switch to that wallet {playing ? "to read your card. Only it can decrypt it." : "to see your seat or leave it."}
      </p>
      {isHowl && w && !isBurner(w) && (
        <button type="button" className="btn btn-line" onClick={playNow}>Use my Howl wallet</button>
      )}
    </div>
  );
}

function closedWords(phase: LobbyTable["phase"]): string {
  switch (phase) {
    case "Night":
      return "Every seat is taken and the game is on. Only the players at this table can open their cards.";
    case "Revealing":
      return "The Moons have set and the Night is being opened.";
    case "Settled":
      return "This game is over, and the contract has paid it out.";
    case "Cancelled":
      return "This table was cancelled before it filled. Every stake went back.";
    case "Aborted":
      return "This game was stopped before it settled. Every stake went back.";
    default:
      return "This table isn't open.";
  }
}

/** A seat that's yours: waiting for its check, or confirmed, with the way back out. */
function YourSeat({ t, mine, w, ours, confirmedAll }: { t: LobbyTable; mine: SeatView; w: Connected; ours: SeatRun | null; confirmedAll: number }) {
  const [asking, setAsking] = useState(false);
  const burner = isBurner(w);
  const leaving = ours?.kind === "busy" && ours.what === "leave";
  const stakeTx = ours?.kind === "done" && ours.what === "stake" ? ours.tx : null;

  if (mine.state === "Pending") {
    return (
      <div className="l-say">
        <p className="l-wait" role="status">Your stake is in. Howl's keeper is checking it was exactly {formatCusdt(STAKE)} cUSDT…</p>
        <p className="g-fine">
          The check is one encrypted yes or no, decrypted in public on Sepolia. It usually takes under a minute, and anyone could run it: the keeper is only first.
          {stakeTx && <> {txLink(stakeTx, "See your stake")}</>}
        </p>
      </div>
    );
  }

  const togo = SEATS - confirmedAll;
  return (
    <div className="l-say">
      <p className="l-in">
        You're in.{" "}
        {t.phase === "Filling"
          ? togo > 0
            ? `The cards are dealt the moment the last seat is confirmed: ${togo} to go.`
            : "The last seat is confirmed: the cards are being dealt."
          : t.phase === "Night"
            ? "The game is on. Connect the wallet in this seat to read your card."
            : closedWords(t.phase)}
        {stakeTx && <> {txLink(stakeTx, "See your stake")}</>}
      </p>

      {t.phase === "Filling" && (
        <>
          {ours?.kind === "busy" && ours.what === "leave" && (
            <div className="g-gas">
              <span className="g-gas-step" role="status">
                {stepText("leave", ours.step, burner)}
                {ours.step.step === "landing" && <> {txLink(ours.step.tx, "View it")}</>}
              </span>
            </div>
          )}
          {ours?.kind === "failed" && ours.what === "leave" && (
            <div className="g-gas">
              <span className="g-gas-err" role="status">
                {ours.text}
                {ours.tx && <> {txLink(ours.tx, "View it")}</>}
              </span>
            </div>
          )}
          {!leaving &&
            (!onSepolia(w) ? (
              <button type="button" className="btn btn-line" onClick={() => void switchToSepolia().catch(() => undefined)}>Switch to Sepolia to leave</button>
            ) : asking ? (
              <div className="l-confirm">
                <p>Leave seat {mine.seat + 1}? Howl sends your {formatCusdt(STAKE)} cUSDT straight back, and the seat opens for someone else.</p>
                <div className="g-dialog-row">
                  <button type="button" className="btn btn-line" onClick={() => { setAsking(false); void startLeave(w, t.id); }}>Leave the table</button>
                  <button type="button" className="g-textbtn" onClick={() => setAsking(false)}>Stay</button>
                </div>
              </div>
            ) : (
              <button type="button" className="g-textbtn g-quiet" onClick={() => setAsking(true)}>
                Leave and take my {formatCusdt(STAKE)} cUSDT back
              </button>
            ))}
        </>
      )}
    </div>
  );
}

/** Not seated yet: the checklist, with the stake as its last step. */
function Join({
  detail,
  code,
  w,
  ours,
  refused,
  burner,
  refresh,
  session,
  signIn,
  wallet,
  balance,
}: Omit<Shared, "goTo"> & {
  detail: TableDetail;
  code: string | null;
  w: Connected | null;
  ours: SeatRun | null;
  refused: boolean;
  burner: Address | null;
  refresh: (atLeast?: bigint) => void;
}) {
  const t = detail.table;
  const r = useSeatRun();
  const [release, setRelease] = useState<{ busy: boolean; error: string | null }>({ busy: false, error: null });

  // The seat pass is for another wallet. If that wallet sits here, switch to it; if it never
  // staked, the pass can be released below.
  const passFor = session.status === "in" ? detail.passFor : null;
  const other = passFor !== null && w !== null && passFor !== w.address.toLowerCase() ? passFor : null;
  const elsewhere = seatedElsewhere(detail, session, w);
  if (elsewhere) return <Elsewhere other={elsewhere} w={w} burner={burner} playing={false} />;

  const empty = detail.seats.find((s) => s.state === "Empty") ?? null;
  const busy = ours?.kind === "busy";
  const busyElsewhere = r.kind === "busy" && ours === null;
  const ready = session.status === "in" && w !== null && onSepolia(w) && !short(balance) && other === null;

  let status: ReactNode = null;
  if (ours?.kind === "busy" && ours.what === "stake") {
    status = (
      <span className="g-gas-step" role="status">
        {stepText("stake", ours.step, w !== null && isBurner(w))}
        {ours.step.step === "landing" && <> {txLink(ours.step.tx, "View it")}</>}
      </span>
    );
  } else if (ours?.kind === "failed" && ours.what === "stake") {
    status = (
      <span className="g-gas-err" role="status">
        {ours.text}
        {ours.tx && <> {txLink(ours.tx, "View it")}</>}
      </span>
    );
  } else if (ours?.kind === "done" && ours.what === "stake") {
    status = refused ? (
      <span className="g-gas-err" role="status">
        Your stake landed but its check said it wasn't exactly {formatCusdt(STAKE)} cUSDT, so cUSDT sent it straight back and the
        seat was freed. Only gas was spent. Top up with step 3 and try again. {txLink(ours.tx, "See the stake")}
      </span>
    ) : (
      <span className="g-gas-msg" role="status">Your stake landed. Reading your seat… {txLink(ours.tx, "See it")}</span>
    );
  } else if (ours?.kind === "done" && ours.what === "leave") {
    status = (
      <span className="g-gas-msg" role="status">
        You left the table, and {formatCusdt(STAKE)} cUSDT went back to your wallet. {txLink(ours.tx, "See it")}
      </span>
    );
  }

  const doRelease = () => {
    setRelease({ busy: true, error: null });
    releasePass(t.id).then(
      () => {
        setRelease({ busy: false, error: null });
        refresh();
      },
      (e) => setRelease({ busy: false, error: lobbyMessage(e) }),
    );
  };

  const stakeBody = (
    <>
      {!empty && !busy ? (
        <p>Every seat is taken. If a stake fails its check, that seat opens again.</p>
      ) : (
        <p>
          Seats fill in order: you'll get seat {(empty?.seat ?? 0) + 1} unless someone's stake lands first. One seat per X account, and
          the amount you stake is encrypted on chain.
        </p>
      )}

      {other && (
        <div className="l-other">
          <p className="g-warn">
            Your seat pass here was made for another wallet, <span className="num">{shortAddress(other)}</span>, which never staked.
          </p>
          <button type="button" className="btn btn-line" disabled={release.busy} onClick={doRelease}>
            {release.busy ? "Switching…" : "Sit with this wallet instead"}
          </button>
          {release.error && <p className="g-warn">{release.error}</p>}
        </div>
      )}

      {status && <div className="g-gas l-run">{status}</div>}

      {(empty || busy) && !other && !busy && (
        <div className="l-stake">
          <button
            type="button"
            className="btn btn-play"
            disabled={!ready || busyElsewhere}
            onClick={() => w && void startStake(w, t.id, code)}
          >
            Stake {formatCusdt(STAKE)} cUSDT{empty ? ` & take seat ${empty.seat + 1}` : ""}
          </button>
          {!ready && session.status === "in" && w !== null && onSepolia(w) && short(balance) && (
            <p className="g-fine">You need {formatCusdt(STAKE)} cUSDT first: step 3 gets you some.</p>
          )}
          {ready && (balance.view.kind === "sealed" || balance.view.kind === "reading" || balance.view.kind === "unreadable") && (
            <p className="g-fine">
              Your balance is sealed. If it holds less than {formatCusdt(STAKE)} cUSDT, cUSDT sends the stake straight back and only gas is spent.
            </p>
          )}
          {ready && w && (
            <p className="g-fine">
              {isBurner(w)
                ? "Your Howl wallet sends it: no pop-up. "
                : "Your wallet asks once, for one transaction. "}
              The first stake in this browser waits for Zama's FHE keys to load.
            </p>
          )}
        </div>
      )}
    </>
  );

  return (
    <Checklist
      session={session}
      signIn={signIn}
      wallet={wallet}
      balance={balance}
      last={{ done: false, title: `Stake ${formatCusdt(STAKE)} cUSDT`, body: stakeBody }}
      tiles
    />
  );
}

/* ========================================================================================
 * Create table
 * ======================================================================================== */

/** One dialog for the game, opened with openCreate(). Rendered once, by Game. */
export function CreateDialog({ session, signIn, goTo }: Pick<Shared, "session" | "signIn" | "goTo">) {
  const open = useCreateOpen();
  const ref = useRef<HTMLDialogElement | null>(null);
  const downOnBackdrop = useRef(false);

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open) {
      if (!d.open) d.showModal();
      d.querySelector<HTMLElement>("[data-autofocus]")?.focus();
    } else if (d.open) d.close();
  }, [open]);

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    const onClose = () => closeCreate();
    d.addEventListener("close", onClose);
    return () => d.removeEventListener("close", onClose);
  }, []);

  return (
    <dialog
      ref={ref}
      className="g-dialog l-create"
      aria-labelledby="l-create-h"
      onPointerDown={(e) => { downOnBackdrop.current = e.target === e.currentTarget; }}
      onClick={(e) => { if (downOnBackdrop.current && e.target === e.currentTarget) closeCreate(); }}
    >
      {open && (
        <div className="g-dialog-in">
          <header className="g-dialog-head">
            <h2 id="l-create-h">Open a table</h2>
            <button type="button" className="g-dialog-x" aria-label="Close" onClick={closeCreate}>
              <svg viewBox="0 0 12 12" aria-hidden="true"><path d="M2 2l8 8M10 2l-8 8" /></svg>
            </button>
          </header>
          {session.status === "in" ? (
            <CreateForm goTo={goTo} />
          ) : (
            <>
              <p>
                Tables are opened by players signed in with X. Howl pays the gas to put yours on Sepolia, so each account can open a
                few a day.
              </p>
              {session.status === "offline" ? (
                <p className="g-dialog-err">Howl's server isn't answering right now, so sign-in is unavailable.</p>
              ) : (
                <div className="g-dialog-row">
                  <button type="button" className="btn btn-play" data-autofocus onClick={signIn}><XLogo /> Sign in with X</button>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </dialog>
  );
}

function CreateForm({ goTo }: { goTo: GoTo }) {
  const [name, setName] = useState("");
  const [touched, setTouched] = useState(false);
  const [priv, setPriv] = useState(false);
  const [moon, setMoon] = useState<number>(MOON_SECS.normal);
  const [bots, setBots] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const checked = checkTableName(name);
  const bytes = new TextEncoder().encode(name.trim()).length;
  const showWhy = touched && !checked.ok;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setTouched(true);
    if (!checked.ok || busy) return;
    setBusy(true);
    setError(null);
    openTable({ name: checked.name, moonSecs: moon, private: priv, botsFill: bots }).then(
      (made) => {
        setBusy(false);
        closeCreate();
        goTo({ view: "table", id: made.id });
      },
      (err) => {
        setBusy(false);
        setError(lobbyMessage(err));
      },
    );
  };

  return (
    <form className="g-dialog-form" onSubmit={submit} noValidate>
      <label className="g-field">
        <span>Name</span>
        <input
          data-autofocus
          value={name}
          onChange={(e) => setName(e.target.value)}
          onBlur={() => setTouched(true)}
          placeholder="Friday night wolves"
          autoComplete="off"
          spellCheck={false}
          aria-invalid={showWhy}
          aria-describedby="l-name-note"
          disabled={busy}
        />
        <small id="l-name-note" className={`l-field-note ${showWhy ? "bad" : ""}`}>
          {showWhy && !checked.ok ? checked.why : "Public, and on Sepolia for good."}
          <span className="num">
            {bytes}/{NAME_MAX_BYTES}
          </span>
        </small>
      </label>

      <fieldset className="l-opts" disabled={busy}>
        <legend>Who can sit</legend>
        <label className={`l-opt ${!priv ? "on" : ""}`}>
          <input type="radio" name="who" checked={!priv} onChange={() => setPriv(false)} />
          <strong>Public</strong>
          <span>Listed in the lobby. Anyone signed in with X can sit.</span>
        </label>
        <label className={`l-opt ${priv ? "on" : ""}`}>
          <input type="radio" name="who" checked={priv} onChange={() => setPriv(true)} />
          <strong>Private</strong>
          <span>Not listed. Only people with your invite link can sit.</span>
        </label>
      </fieldset>

      <fieldset className="l-opts l-moons" disabled={busy}>
        <legend>Moon length</legend>
        {MOON_PRESETS.map((p) => (
          <label key={p.secs} className={`l-opt ${moon === p.secs ? "on" : ""}`}>
            <input type="radio" name="moon" checked={moon === p.secs} onChange={() => setMoon(p.secs)} />
            <strong>{p.label}</strong>
            <span>{p.note}</span>
          </label>
        ))}
        <p className="l-field-note">
          A game is {MOONS} Moons, about <span className="num">{Math.round((MOONS * moon) / 60)}</span> min once the last seat is confirmed.
        </p>
      </fieldset>

      <label className="l-check">
        <input type="checkbox" checked={bots} onChange={(e) => setBots(e.target.checked)} disabled={busy} />
        <span>
          <strong>Fill empty seats with bots</strong>
          For a group smaller than {SEATS}. Anyone seated can call them in, and they come on their own if the table sits still. Bots stake
          like players, can't read anyone's card, and may bluff in the chat.
        </span>
      </label>

      {error && <p className="g-dialog-err" role="alert">{error}</p>}

      <div className="g-dialog-foot">
        <span className="g-muted">Howl pays the gas. It takes about fifteen seconds.</span>
        <button type="submit" className="btn btn-play" disabled={busy}>
          {busy ? "Opening on Sepolia…" : "Open the table"}
        </button>
      </div>
    </form>
  );
}

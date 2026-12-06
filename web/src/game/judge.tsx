// ?judge: one seat at a table of bots, and a checklist that ticks itself from the chain.
//
// Open any /play address with ?judge. The card stays for this tab (sessionStorage) until closed.
// It does nothing the normal screens don't: every tick is read from Sepolia, Zama or Howl's
// server, and the judge plays with the same buttons as anyone. It adds three things:
//
//   - "Open my judge table": a private table with longer Moons that bots fill;
//   - bots called the moment the judge's seat confirms, rather than after the usual two minutes;
//   - "Try to read seat N's card": the judge's own wallet asks Zama's ACL and Zama's relayer for a
//     card that isn't theirs, and the refusal is shown as it comes back.
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Address, Hex } from "viem";
import { HOWL_ADDRESS } from "@howl/shared/addresses.ts";
import { formatCusdt, MOONS, SEATS, STAKE } from "@howl/shared/rules.ts";
import { ZAMA_SEPOLIA } from "@howl/shared/sepolia.ts";
import type { useBalance } from "../lib/balance.ts";
import { EXPLORER, isZeroHandle, publicClient, shortAddress } from "../lib/chain.ts";
import { useGas } from "../lib/gas.ts";
import { callBots, lobbyMessage, openTable, useTable } from "../lib/lobby.ts";
import { aclAbi, picksFromServer, readContract, readGame, recompute } from "../lib/proof.ts";
import { readCardHandle } from "../lib/role.ts";
import { readPickHandles } from "../lib/seal.ts";
import type { Session } from "../lib/session.ts";
import { onSepolia, playNow, type WalletState } from "../lib/wallet.ts";
import { zamaFor } from "../lib/zama.ts";
import { GasLine } from "./burner.tsx";
import { CoinsLine } from "./coins.tsx";
import type { Route } from "./nav.ts";
import { shortHandle } from "./role.tsx";
import "./judge.css";

type Balance = ReturnType<typeof useBalance>;
type GoTo = (r: Route, how?: "push" | "replace") => void;
type Connected = Extract<WalletState, { status: "connected" }>;

/** Longer than the 90 s demo Moon: a two-core laptop measured 25-60 s to encrypt one accusation,
 *  and a judge also reads the checklist and tries another seat's card. Three Moons and the 60 s
 *  grace come to about nine minutes. */
export const JUDGE_MOON_SECS = 150;

const FLAG = "howl.judge";
const TABLE_KEY = "howl.judge.table";

/** On when the page was opened with ?judge, and for the rest of this tab after that. */
export function judgeOn(): boolean {
  try {
    if (new URLSearchParams(location.search).has("judge")) sessionStorage.setItem(FLAG, "1");
    return sessionStorage.getItem(FLAG) === "1";
  } catch {
    return new URLSearchParams(location.search).has("judge");
  }
}

function leaveJudge(): void {
  try {
    sessionStorage.removeItem(FLAG);
  } catch {
    // nothing stored, nothing to clear
  }
  const q = new URLSearchParams(location.search);
  q.delete("judge");
  const qs = q.toString();
  history.replaceState(null, "", location.pathname + (qs ? `?${qs}` : "") + location.hash);
}

/** The judge table this wallet opened, kept per wallet so a second judge in the same browser starts clean. */
interface Kept {
  id: number;
  by: string;
}
function keptTable(address: Address | null): number | null {
  if (!address) return null;
  try {
    const k = JSON.parse(localStorage.getItem(TABLE_KEY) ?? "null") as Kept | null;
    return k && k.by === address.toLowerCase() ? k.id : null;
  } catch {
    return null;
  }
}
function keepTable(id: number, address: Address): void {
  try {
    localStorage.setItem(TABLE_KEY, JSON.stringify({ id, by: address.toLowerCase() } satisfies Kept));
  } catch {
    // private mode: the judge follows the table link instead
  }
}
const cardWasOpened = (tableId: number, address: Address): boolean => {
  try {
    return localStorage.getItem(`howl.card.${tableId}.${address.toLowerCase()}`) === "1";
  } catch {
    return false;
  }
};

const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e)).split("\n")[0]!.slice(0, 220);

function Tick({ done, n }: { done: boolean; n: number }) {
  return (
    <span className={`g-tick ${done ? "done" : ""}`} aria-label={done ? "Done" : `Step ${n}`}>
      {done ? (
        <svg viewBox="0 0 16 16" aria-hidden="true">
          <path d="M3.5 8.5l3 3 6-7" />
        </svg>
      ) : (
        <span className="num">{n}</span>
      )}
    </span>
  );
}

interface Step {
  done: boolean;
  title: string;
  body?: ReactNode;
}

export function JudgeCard({ session, signIn, wallet, balance, goTo }: { session: Session; signIn: () => void; wallet: WalletState; balance: Balance; goTo: GoTo }) {
  const [on, setOn] = useState(judgeOn);
  const [open, setOpen] = useState(true);
  const w = wallet.status === "connected" ? wallet : null;
  const [tableId, setTableId] = useState<number | null>(() => keptTable(w?.address ?? null));
  useEffect(() => setTableId(keptTable(w?.address ?? null)), [w?.address]);
  if (!on) return null;

  const close = () => {
    leaveJudge();
    setOn(false);
  };

  return (
    <aside className={`g-card jd ${open ? "" : "jd-folded"}`} aria-label="Judge's checklist">
      <header className="jd-head">
        <p className="g-eyebrow">Judge mode</p>
        <div className="jd-head-acts">
          <button type="button" className="g-textbtn" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
            {open ? "Fold" : "Open"}
          </button>
          <button type="button" className="g-textbtn" onClick={close}>
            Leave
          </button>
        </div>
      </header>
      {open && (
        <JudgeSteps
          key={`${w?.address ?? "none"}:${tableId ?? 0}`}
          session={session}
          signIn={signIn}
          wallet={wallet}
          w={w}
          balance={balance}
          goTo={goTo}
          tableId={tableId}
          setTableId={setTableId}
        />
      )}
    </aside>
  );
}

function JudgeSteps({
  session,
  signIn,
  wallet,
  w,
  balance,
  goTo,
  tableId,
  setTableId,
}: {
  session: Session;
  signIn: () => void;
  wallet: WalletState;
  w: Connected | null;
  balance: Balance;
  goTo: GoTo;
  tableId: number | null;
  setTableId: (id: number) => void;
}) {
  const signed = session.status === "in";
  const { wei } = useGas(w?.address ?? null);
  const gassed = !!w && onSepolia(wallet) && wei !== null && wei > 0n;
  const b = balance.view;
  const funded = (b.kind === "open" && b.value >= STAKE) || (b.kind === "updating" && b.was !== null && b.was >= STAKE);

  const steps: Step[] = [
    {
      done: signed,
      title: "Sign in with X",
      body: !signed && (
        <>
          <p>One seat per X account at each table: the contract checks the seat pass, not the server.</p>
          {session.status === "out" && (
            <button type="button" className="btn btn-line" onClick={signIn}>
              Sign in with X
            </button>
          )}
          {session.status === "offline" && <p className="g-warn">Howl's server isn't answering, so sign-in is unavailable.</p>}
        </>
      ),
    },
    {
      done: gassed,
      title: "A fresh wallet, with gas",
      body: (
        <>
          {!w ? (
            <>
              <p>A Howl wallet is made in this browser: its key never leaves it.</p>
              <button type="button" className="btn btn-play" onClick={playNow}>
                Make my wallet
              </button>
            </>
          ) : (
            !gassed && <GasLine address={w.address} session={session} signIn={signIn} />
          )}
          {w && gassed && (
            <p className="jd-fine">
              <a href={`${EXPLORER}/address/${w.address}`} target="_blank" rel="noreferrer" className="pf-mono">
                {shortAddress(w.address)}
              </a>{" "}
              on Sepolia
            </p>
          )}
        </>
      ),
    },
    {
      done: funded,
      title: `Hold ${formatCusdt(STAKE)} cUSDT`,
      body: w && !funded && (
        <>
          {b.kind === "sealed" && (
            <button type="button" className="g-textbtn" disabled={b.busy} onClick={() => void balance.reveal()}>
              {b.busy ? "Decrypting…" : "Reveal my balance"}
            </button>
          )}
          <CoinsLine wallet={wallet} balance={balance} />
        </>
      ),
    },
  ];

  return (
    <ol className="g-steps jd-steps">
      {steps.map((s, i) => (
        <StepRow key={s.title} n={i + 1} s={s} />
      ))}
      <OpenStep n={steps.length + 1} ready={signed && gassed && funded} w={w} tableId={tableId} setTableId={setTableId} goTo={goTo} />
      {tableId !== null && w && <AtTable first={steps.length + 2} tableId={tableId} w={w} balance={balance} goTo={goTo} />}
    </ol>
  );
}

function StepRow({ n, s }: { n: number; s: Step }) {
  return (
    <li className={s.done ? "done" : ""}>
      <Tick done={s.done} n={n} />
      <div>
        <h3>{s.title}</h3>
        {s.body}
      </div>
    </li>
  );
}

function OpenStep({ n, ready, w, tableId, setTableId, goTo }: { n: number; ready: boolean; w: Connected | null; tableId: number | null; setTableId: (id: number) => void; goTo: GoTo }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const make = () => {
    if (!w || busy) return;
    setBusy(true);
    setError(null);
    openTable({ name: "Judge's table", moonSecs: JUDGE_MOON_SECS, private: true, botsFill: true }).then(
      (made) => {
        keepTable(made.id, w.address);
        setTableId(made.id);
        setBusy(false);
        goTo({ view: "table", id: made.id });
      },
      (e) => {
        setBusy(false);
        setError(lobbyMessage(e));
      },
    );
  };
  return (
    <StepRow
      n={n}
      s={{
        done: tableId !== null,
        title: "Open your judge table",
        body:
          tableId !== null ? (
            <p className="jd-fine">
              <a href={`/play/table/${tableId}`} onClick={(e) => (e.preventDefault(), goTo({ view: "table", id: tableId }))}>
                Table #{tableId}
              </a>
              : private, {JUDGE_MOON_SECS} s Moons, bots take the other {SEATS - 1} seats.
            </p>
          ) : (
            <>
              <p>
                Private, with {JUDGE_MOON_SECS} s Moons. Bots fill the other {SEATS - 1} seats as soon as yours confirms. About
                nine minutes from the deal to the payout.
              </p>
              <button type="button" className="btn btn-play" disabled={!ready || busy} onClick={make}>
                {busy ? "Opening it on Sepolia…" : "Open my judge table"}
              </button>
              {!ready && <p className="jd-fine">Steps 1 to 3 first.</p>}
              {error && <p className="g-warn">{error}</p>}
            </>
          ),
      }}
    />
  );
}

function AtTable({ first, tableId, w, balance, goTo }: { first: number; tableId: number; w: Connected; balance: Balance; goTo: GoTo }) {
  const { state } = useTable(tableId, null);
  const detail = state.kind === "ok" ? state.detail : null;
  const t = detail?.table ?? null;
  const me = detail?.seats.find((s) => s.player?.toLowerCase() === w.address.toLowerCase()) ?? null;
  const confirmed = me?.state === "Confirmed";
  const full = !!t && t.confirmed === SEATS;
  const dealt = !!t && t.dealtAt > 0;
  const settled = t?.phase === "Settled";

  // Bots, the moment the judge's seat confirms: the usual wait is two minutes.
  const asked = useRef(false);
  const [botsNote, setBotsNote] = useState<string | null>(null);
  useEffect(() => {
    if (!confirmed || full || asked.current || t?.phase !== "Filling") return;
    asked.current = true;
    callBots(tableId).then(
      (r) => setBotsNote(r.request?.note ?? null),
      (e) => {
        asked.current = false;
        setBotsNote(lobbyMessage(e));
      },
    );
  }, [confirmed, full, t?.phase, tableId]);

  const go = (e: { preventDefault: () => void }) => {
    e.preventDefault();
    goTo({ view: "table", id: tableId });
  };
  const cardOpen = dealt && cardWasOpened(tableId, w.address);
  const sealedMask = me?.sealed ?? 0;
  const sealedAll = sealedMask === (1 << MOONS) - 1;
  const owed = me ? BigInt(me.owed) : 0n;
  const b = balance.view;

  const steps: Step[] = [
    {
      done: confirmed,
      title: `Stake ${formatCusdt(STAKE)} cUSDT for a seat`,
      body: confirmed ? (
        <p className="jd-fine">
          Seat {me!.seat + 1}, confirmed on chain. The amount went in encrypted:{" "}
          <a href={`${EXPLORER}/address/${w.address}`} target="_blank" rel="noreferrer">
            your transactions
          </a>
          .
        </p>
      ) : (
        <p>
          <a href={`/play/table/${tableId}`} onClick={go}>
            Take a seat at the table
          </a>
          : one transaction, the stake encrypted in this browser first.
        </p>
      ),
    },
    {
      done: full,
      title: "Bots fill the table",
      body: !full && t ? (
        <p>
          {t.confirmed} of {SEATS} seats confirmed.{botsNote ? ` ${botsNote}` : ""}
        </p>
      ) : (
        full && <p className="jd-fine">Bots are blind: the contract gives their cards no read permission at all.</p>
      ),
    },
    {
      done: cardOpen,
      title: "Your card, opened for you alone",
      body: dealt && !cardOpen && (
        <p>
          <a href={`/play/table/${tableId}`} onClick={go}>
            Open your card
          </a>{" "}
          at the table. Zama's relayer decrypts it for this wallet only.
        </p>
      ),
    },
  ];

  return (
    <>
      {steps.map((s, i) => (
        <StepRow key={s.title} n={first + i} s={s} />
      ))}
      <ForeignCard n={first + steps.length} tableId={tableId} w={w} mySeat={me?.seat ?? null} dealt={dealt} />
      <Seals n={first + steps.length + 1} tableId={tableId} seat={me?.seat ?? null} mask={sealedMask} dealt={dealt} done={sealedAll} goTo={goTo} />
      <Rescore n={first + steps.length + 2} tableId={tableId} settled={settled} />
      <StepRow
        n={first + steps.length + 3}
        s={{
          done: settled && (owed === 0n || (me?.paid === true && b.kind === "open")),
          title: "Your payout, decrypted",
          body: settled && (
            <>
              {owed === 0n ? (
                <p>The contract owes this seat nothing this game: a villager who named no wolf, or a wolf who was found.</p>
              ) : (
                <p>
                  The contract owes this seat {formatCusdt(owed)} cUSDT{me?.paid ? ", and it has been paid." : ". Howl's keeper is paying it out."}
                </p>
              )}
              {b.kind === "open" && <p className="jd-fine">Your balance, decrypted for you: {formatCusdt(b.value)} cUSDT.</p>}
              {b.kind === "sealed" && (
                <button type="button" className="g-textbtn" disabled={b.busy} onClick={() => void balance.reveal()}>
                  {b.busy ? "Decrypting…" : "Reveal my balance"}
                </button>
              )}
            </>
          ),
        }}
      />
    </>
  );
}

type Probe =
  | { kind: "idle" }
  | { kind: "busy"; seat: number }
  | { kind: "done"; seat: number; handle: Hex; acl: boolean; zama: { refused: true; text: string } | { refused: false } }
  | { kind: "failed"; seat: number; text: string };

/** Asks for a card that isn't the judge's: the ACL's answer, then the relayer's. */
function ForeignCard({ n, tableId, w, mySeat, dealt }: { n: number; tableId: number; w: Connected; mySeat: number | null; dealt: boolean }) {
  const [p, setP] = useState<Probe>({ kind: "idle" });
  // Seat 3, unless that's the judge's own: then seat 4.
  const seat = mySeat === 2 ? 3 : 2;
  const run = async () => {
    setP({ kind: "busy", seat });
    try {
      const handle = await readCardHandle(tableId, seat);
      if (isZeroHandle(handle)) throw new Error("That card isn't dealt yet.");
      const acl = await publicClient.readContract({
        address: ZAMA_SEPOLIA.acl as Address,
        abi: aclAbi,
        functionName: "isAllowed",
        args: [handle, w.address],
      });
      let zama: { refused: true; text: string } | { refused: false };
      try {
        const sdk = await zamaFor(w.provider, w.address);
        await sdk.decryption.decryptValues([{ encryptedValue: handle, contractAddress: HOWL_ADDRESS }]);
        zama = { refused: false };
      } catch (e) {
        zama = { refused: true, text: errText(e) };
      }
      setP({ kind: "done", seat, handle, acl, zama });
    } catch (e) {
      setP({ kind: "failed", seat, text: errText(e) });
    }
  };
  const refused = p.kind === "done" && !p.acl && p.zama.refused;
  return (
    <StepRow
      n={n}
      s={{
        done: refused,
        title: `Try to read seat ${seat + 1}'s card`,
        body: dealt && (
          <>
            {p.kind !== "done" && (
              <>
                <p>Your wallet asks Zama for a card that isn't yours. It should be refused.</p>
                <button type="button" className="btn btn-line" disabled={p.kind === "busy"} onClick={() => void run()}>
                  {p.kind === "busy" ? "Asking Zama…" : `Try to read seat ${seat + 1}'s card`}
                </button>
              </>
            )}
            {p.kind === "failed" && <p className="g-warn">Couldn't ask: {p.text}</p>}
            {p.kind === "done" && (
              <ul className="pf-list pf-tight">
                <li>
                  <span className={p.acl ? "pf-bad" : "pf-ok"}>{p.acl ? "✗" : "✓"}</span> Zama's ACL, asked whether{" "}
                  {shortAddress(w.address)} may read card <span className="pf-mono">{shortHandle(p.handle)}</span>: {p.acl ? "yes" : "no"}.
                </li>
                <li>
                  <span className={p.zama.refused ? "pf-ok" : "pf-bad"}>{p.zama.refused ? "✓" : "✗"}</span>{" "}
                  {p.zama.refused ? `Zama's relayer refused to decrypt it: "${p.zama.text}"` : "Zama's relayer decrypted it. That should never happen."}
                </li>
              </ul>
            )}
          </>
        ),
      }}
    />
  );
}

function Seals({ n, tableId, seat, mask, dealt, done, goTo }: { n: number; tableId: number; seat: number | null; mask: number; dealt: boolean; done: boolean; goTo: GoTo }) {
  const [handles, setHandles] = useState<readonly Hex[]>([]);
  useEffect(() => {
    if (seat === null || mask === 0) return;
    let live = true;
    readPickHandles(tableId, seat).then(
      (h) => live && setHandles(h),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [tableId, seat, mask]);
  return (
    <StepRow
      n={n}
      s={{
        done,
        title: "Seal an accusation each Moon",
        body: dealt && (
          <>
            {!done && (
              <p>
                In the{" "}
                <a href={`/play/table/${tableId}`} onClick={(e) => (e.preventDefault(), goTo({ view: "table", id: tableId }))}>
                  Night Square
                </a>
                , walk up to someone and press E, or pick a seat from the list, then Seal. Only the fact that you sealed is public.
              </p>
            )}
            <ul className="pf-list pf-tight">
              {Array.from({ length: MOONS }, (_, m) => {
                const on = (mask & (1 << m)) !== 0;
                const h = handles[m];
                return (
                  <li key={m}>
                    <span className={on ? "pf-ok" : "jd-wait"}>{on ? "✓" : "·"}</span> Moon {m + 1}
                    {on && h && !isZeroHandle(h) ? (
                      <>
                        : sealed, ciphertext <span className="pf-mono">{shortHandle(h)}</span>
                      </>
                    ) : on ? (
                      ": sealed"
                    ) : (
                      ""
                    )}
                  </li>
                );
              })}
            </ul>
          </>
        ),
      }}
    />
  );
}

type Score = { kind: "idle" } | { kind: "busy" } | { kind: "done"; ok: boolean; picks: number; wolves: [number, number] } | { kind: "failed"; text: string };

/** Once settled: score the opened accusations in this browser and compare with what the contract paid. */
function Rescore({ n, tableId, settled }: { n: number; tableId: number; settled: boolean }) {
  const [s, setS] = useState<Score>({ kind: "idle" });
  const run = async () => {
    setS({ kind: "busy" });
    try {
      const facts = await readContract();
      const one = await readGame(facts, tableId);
      const g = "game" in one ? one.game : null;
      if (!g) throw new Error("Sepolia's node doesn't show this table settled yet. Try again in a few seconds.");
      const got = await picksFromServer(tableId);
      if (!got) throw new Error("Howl's server is still opening the accusations. Try again in a few seconds.");
      const r = recompute(g, got.picks, got.wolves);
      setS({ kind: "done", ok: r.wolvesMatch && r.payoutsMatch && r.houseMatch, picks: r.picks, wolves: g.wolves });
    } catch (e) {
      setS({ kind: "failed", text: errText(e) });
    }
  };
  // Runs by itself once the table settles; the button is for a retry.
  const ran = useRef(false);
  useEffect(() => {
    if (!settled || ran.current) return;
    ran.current = true;
    void run();
  }, [settled]);
  return (
    <StepRow
      n={n}
      s={{
        done: s.kind === "done" && s.ok,
        title: "Settled, and re-scored in your browser",
        body: settled && (
          <>
            {s.kind === "busy" && <p className="l-reading">Scoring the accusations here and comparing with the contract…</p>}
            {s.kind === "done" && (
              <p>
                <span className={s.ok ? "pf-ok" : "pf-bad"}>{s.ok ? "✓" : "✗"}</span> {s.picks} accusations scored by the contract's rule.
                Wolves in seats {s.wolves[0] + 1} and {s.wolves[1] + 1}. {s.ok ? "Every payout and the house's cut match the chain." : "Something doesn't match the chain."}{" "}
                <a href={`/play/proof?table=${tableId}`}>Check it again on Proof</a>.
              </p>
            )}
            {s.kind === "failed" && (
              <>
                <p className="g-warn">{s.text}</p>
                <button type="button" className="g-textbtn" onClick={() => void run()}>
                  Try again
                </button>
              </>
            )}
          </>
        ),
      }}
    />
  );
}


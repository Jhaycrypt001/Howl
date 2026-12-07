// The game room: the Night, played.
//
// Three things happen here, all at once:
// - The village: fifteen seats, and which Moons each has sealed an accusation in. That much is
//   public on chain. Who anyone accused is not, and nothing here pretends to know it.
// - The square: the table's chat. Every line is signed by the seat that said it and checked in
//   this browser, so the relay that carries it can't put words in anyone's mouth.
// - Your side: your card, the accusation you seal this Moon (encrypted here, before it leaves),
//   and the ones you've sealed, which only your wallet can read back.
//
// A spectator gets the same room without the third column: the village and the square, read-only.
import { useEffect, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import type { Address, Hex } from "viem";
import { CHAT_MAX_CHARS } from "@howl/shared/chat.ts";
import { moonAt, type MoonClock } from "@howl/shared/clock.ts";
import type { LobbyTable, SeatView } from "@howl/shared/lobby.ts";
import { formatCusdt, HOUSE_BPS, MOON_WEIGHTS, MOONS, POT, SEATS, VILLAGER_SHARE_PCT, WOLVES } from "@howl/shared/rules.ts";
import { EAR, FIRE_BIT, hears, heardCount, isWhisper, seatBit } from "@howl/shared/night.ts";
import { EXPLORER, shortAddress } from "../lib/chain.ts";
import { serverNow } from "../lib/lobby.ts";
import { draftLength, draftProblem, useChat, type Chat, type ChatLine } from "../lib/chat.ts";
import { useCard } from "../lib/role.ts";
import { NO_PICKS, sealAccusation, SealError, sealMessage, usePicks, type Picks, type SealStep } from "../lib/seal.ts";
import { isBurner, type WalletState } from "../lib/wallet.ts";
import { keyBytes, warmEncryptor } from "../lib/encrypt.ts";
import { EmojiToggle, EmojiTray } from "./emoji.tsx";
import { AddrMark } from "./parts.tsx";
import { CardArt, clock, LockIcon, stepWords, useNow, type Card } from "./role.tsx";
import { useChatStage, useRoomStage } from "../scene/feed.ts";
import { chainNow, sealedNow, spoke, type CardLook } from "../scene/stage.ts";

type Connected = Extract<WalletState, { status: "connected" }>;

export interface RoomProps {
  t: LobbyTable;
  seats: SeatView[];
  skew: number;
  wallet: WalletState;
  /** The wallet the signed-in X account holds a seat pass for here, if any. */
  passFor: Address | null;
  refresh: (atLeast?: bigint) => void;
  /** What anyone on Sepolia can see, for the spectator's column. */
  aside: ReactNode;
}

const seatNo = (i: number): string => String(i + 1).padStart(2, "0");
const nameOf = (s: SeatView | undefined, fallback: string | null = null): string =>
  s?.bot ? (s.handle ?? fallback ?? (s.player ? shortAddress(s.player) : "Bot")) : s?.handle ? `@${s.handle}` : fallback ? `@${fallback}` : s?.player ? shortAddress(s.player) : "Empty seat";
const sealedIn = (mask: number, moon: number): boolean => moon >= 1 && moon <= MOONS && ((mask >> (moon - 1)) & 1) === 1;
const txLink = (tx: Hex): string => `${EXPLORER}/tx/${tx}`;

/** The Night's clock. Once the reveal has begun, every Moon has set whatever the clock says. */
function nightAt(t: LobbyTable, now: number): MoonClock {
  if (t.phase !== "Night" || !t.dealtAt) return { moon: MOONS + 1, endsAt: 0, secsLeft: 0 };
  return moonAt(t.dealtAt, t.moonSecs, now);
}

const VILLAGERS_PCT = `${Number(VILLAGER_SHARE_PCT)}%`;
const WOLVES_PCT = `${100 - Number(VILLAGER_SHARE_PCT)}%`;
const HOUSE_PCT = `${Number(HOUSE_BPS) / 100}%`;

/** The room for whoever is looking: a seat's player, or a spectator. */
export function Room(p: RoomProps) {
  const { wallet, seats, t } = p;
  const me = wallet.status === "connected" ? wallet.address.toLowerCase() : null;
  const mine = me ? (seats.find((s) => s.state === "Confirmed" && s.player?.toLowerCase() === me) ?? null) : null;
  if (mine && wallet.status === "connected") {
    // Keyed by seat and wallet: a card, a chat key and a pick never carry over to another account.
    return <PlayerRoom key={`${t.id}.${mine.seat}.${wallet.address}`} {...p} mine={mine} w={wallet} />;
  }
  return <WatchRoom key={t.id} {...p} />;
}

/* ========================================================================================
 * A seated player
 * ======================================================================================== */

function PlayerRoom({ t, seats, skew, refresh, mine, w }: RoomProps & { mine: SeatView; w: Connected }) {
  const card = useCard(t.id, mine.seat, w);
  const now = useNow(skew);
  const c = nightAt(t, now);
  const chat = useChat({ tableId: t.id, seats, skew, me: { seat: mine.seat, w }, hushed: c.moon <= MOONS });
  useChatStage(chat, seats, true, mine.seat);
  const open = card.state.kind === "open" ? card.state : null;
  const partner = open?.role.kind === "wolf" ? open.role.partner : null;

  const [target, setTarget] = useState<number | null>(null);
  const [sealing, setSealing] = useState<SealStep | null>(null);
  /** The seat being sealed: the pick itself is cleared when the Moon turns, a seal in flight isn't. */
  const [sealSeat, setSealSeat] = useState<number | null>(null);
  const [sealError, setSealError] = useState<{ text: string; tx: Hex | null } | null>(null);
  /** What this tab sealed itself: shown at once, before Sepolia's public nodes catch up. */
  const [known, setKnown] = useState<Picks>(NO_PICKS);
  const [ownMask, setOwnMask] = useState(0);
  const [txs, setTxs] = useState<readonly (Hex | null)[]>([null, null, null]);
  const [floor, setFloor] = useState(0n);
  const mask = mine.sealed | ownMask;
  const { picks, reading } = usePicks({ tableId: t.id, seat: mine.seat, provider: w.provider, address: w.address, sealedMask: mask, show: !!open, known, floor });

  // A new Moon is a new choice.
  useEffect(() => {
    setTarget(null);
    setSealError(null);
  }, [c.moon]);

  // A Moon still to seal and a cold tab (a reload since the stake): fetch the FHE key now, not on
  // the click, so the seal doesn't spend the Moon downloading.
  const moonsLeft = c.moon <= MOONS;
  useEffect(() => {
    if (moonsLeft) warmEncryptor();
  }, [moonsLeft]);

  const canPick = c.moon >= 1 && c.moon <= MOONS && !sealedIn(mask, c.moon) && sealing === null;

  const seal = async () => {
    if (target === null || sealing || c.moon < 1 || c.moon > MOONS) return;
    const forMoon = c.moon;
    setSealError(null);
    setSealSeat(target);
    try {
      const r = await sealAccusation({
        provider: w.provider,
        address: w.address,
        tableId: t.id,
        target,
        moon: forMoon,
        endsAt: c.endsAt,
        now: () => serverNow(skew),
        onStep: setSealing,
      });
      // Sepolia took long enough that the Moon turned first: the chain counted it for the next one.
      if (r.moon !== forMoon) {
        setSealError({ text: `Sepolia included your accusation after Moon ${forMoon} set, so it counts as your Moon ${r.moon} accusation.`, tx: r.tx });
      }
      const i = r.moon - 1;
      setKnown((k) => k.map((v, j) => (j === i ? target : v)));
      setOwnMask((m) => m | (1 << i));
      sealedNow(mine.seat);
      setTxs((x) => x.map((v, j) => (j === i ? r.tx : v)));
      setFloor((f) => (r.block > f ? r.block : f));
      setTarget(null);
      refresh(r.block);
    } catch (e) {
      setSealError({ text: sealMessage(e), tx: e instanceof SealError ? e.tx : null });
    } finally {
      setSealing(null);
      setSealSeat(null);
    }
  };

  // The same game, handed to the 3D square: your card by the fire, the seat you point at, and its
  // Seal button. Nothing here leaves this browser.
  const cardLook: CardLook = open ? open.role.kind : card.step !== null ? "opening" : card.state.kind === "sealed" ? "sealed" : "none";
  const moonUp = c.moon >= 1 && c.moon <= MOONS;
  useRoomStage({
    seat: mine.seat,
    card: cardLook,
    partner,
    open: card.state.kind === "sealed" && card.step === null ? () => void card.open() : null,
    target,
    pick: canPick
      ? (s) => {
          if (s !== mine.seat && seats[s]?.player) setTarget((was) => (was === s ? null : s));
        }
      : null,
    seal: target !== null && moonUp && !sealedIn(mask, c.moon) ? () => void seal() : null,
    sealing: sealing ? sealWords(sealing, isBurner(w), sealSeat === null ? "" : seatNo(sealSeat)) : null,
    sealError: sealError?.text ?? null,
  });

  return (
    <div className="m-room">
      <RolePanel card={card} mine={mine} seats={seats} burner={isBurner(w)} />
      <Village
        seats={seats}
        c={c}
        me={mine.seat}
        myMask={mask}
        partner={partner}
        target={target}
        onPick={canPick ? (s) => setTarget((was) => (was === s ? null : s)) : null}
      />
      <Accuse
        c={c}
        seats={seats}
        target={sealSeat ?? target}
        mask={mask}
        role={open ? open.role.kind : null}
        burner={isBurner(w)}
        sealing={sealing}
        error={sealError}
        txs={txs}
        onSeal={() => void seal()}
        onClear={() => setTarget(null)}
      />
      <Square chat={chat} seats={seats} me={mine.seat} partner={partner} burner={isBurner(w)} />
      <MyPicks c={c} mask={mask} picks={picks} reading={reading} open={!!open} seats={seats} txs={txs} />
      <Pays c={c} />
    </div>
  );
}

/** The card, small, with what it means. */
function RolePanel({ card, mine, seats, burner }: { card: Card; mine: SeatView; seats: SeatView[]; burner: boolean }) {
  const { state, step } = card;
  const open = state.kind === "open" ? state : null;
  const wolf = open?.role.kind === "wolf" ? open.role : null;
  const partner = wolf ? seats[wolf.partner] : undefined;

  return (
    <article className="g-card m-role">
      <CardArt card={card} seat={mine.seat} />
      <div className="m-role-say" aria-live="polite">
        {!open ? (
          <>
            <h2>Your card is sealed</h2>
            <p>Only your wallet can decrypt it: not the other players, not Howl.</p>
            {state.kind === "unreadable" && <p className="g-warn" role="status">Sepolia didn't answer. Still trying to read your card…</p>}
            {card.error && <p className="g-warn" role="alert">{card.error}</p>}
            <button type="button" className="btn btn-play" disabled={state.kind !== "sealed" || step !== null} onClick={() => void card.open()}>
              {step ? "Decrypting…" : "Decrypt my role"}
            </button>
            {step ? (
              <p className="m-step" role="status">{stepWords(step, burner)}</p>
            ) : (
              <p className="g-fine">
                {card.covered
                  ? "Your permit already covers it: nothing to sign."
                  : burner
                    ? "Free. Your Howl wallet signs the permit here, with no pop-up."
                    : "Free: one signature, which covers your balance too, for 7 days."}
              </p>
            )}
          </>
        ) : wolf ? (
          <>
            <h2 className="m-wolf">You are a wolf</h2>
            <p className="m-partner">
              Your partner is seat <span className="num">{seatNo(wolf.partner)}</span>
              {partner?.player && (
                <>
                  {" "}· <AddrMark address={partner.player} /> {nameOf(partner)}
                </>
              )}
              . They know you too.
            </p>
          </>
        ) : (
          <>
            <h2 className="m-villager">You are a villager</h2>
            <p>
              {WOLVES} of the other {SEATS - 1} seats are wolves, and they know each other. Name one early: Moon 1 is worth the most.
            </p>
          </>
        )}
        {open && (
          <p className="g-fine">
            Only this browser knows your role.{" "}
            <button type="button" className="g-textbtn g-quiet" onClick={card.cover}>Cover my card</button>
          </p>
        )}
      </div>
    </article>
  );
}

/** Sealing this Moon's accusation. */
function Accuse(o: {
  c: MoonClock;
  seats: SeatView[];
  target: number | null;
  mask: number;
  role: "wolf" | "villager" | null;
  burner: boolean;
  sealing: SealStep | null;
  error: { text: string; tx: Hex | null } | null;
  txs: readonly (Hex | null)[];
  onSeal: () => void;
  onClear: () => void;
}) {
  const { c, seats, target, mask, role, burner, sealing, error, txs } = o;
  const [confirm, setConfirm] = useState(false);
  useEffect(() => setConfirm(false), [target, c.moon]);
  const picked = target === null ? null : seats[target];

  const who = picked && target !== null && (
    <div className="m-target">
      <span className="m-target-n num">{seatNo(target)}</span>
      {picked.bot ? <span className="l-bot">Bot</span> : picked.player && <AddrMark address={picked.player} />}
      <span className="m-target-name">{nameOf(picked)}</span>
    </div>
  );

  let body: ReactNode;
  if (c.moon === 0) {
    body = (
      <>
        <h2>Moon 1 rises in <span className="num">{clock(c.secsLeft)}</span></h2>
        <p>Read your card while you wait. Once the Moon is up, pick a seat in the village and seal your accusation.</p>
      </>
    );
  } else if (c.moon > MOONS) {
    body = (
      <>
        <h2>All {MOONS} Moons have set</h2>
        <p>No more accusations. The reveal comes next: the contract opens every accusation and every score, and names the wolves.</p>
        <p className="g-fine">Howl's keeper starts it within a minute of the last Moon setting, and anyone can. This page turns into the reveal when it does.</p>
      </>
    );
  } else if (sealedIn(mask, c.moon)) {
    const tx = txs[c.moon - 1];
    body = (
      <>
        <h2>Moon {c.moon} is sealed</h2>
        <p>Your accusation is on Sepolia, encrypted. Everyone can see that you sealed; nobody can see whom you named.</p>
        {tx && (
          <a className="g-link" href={txLink(tx)} target="_blank" rel="noreferrer">
            Your seal on Etherscan <span className="num">{shortAddress(tx)}</span>
          </a>
        )}
        <p className="g-fine">
          {c.moon < MOONS ? (
            <>Moon {c.moon + 1} rises in <span className="num">{clock(c.secsLeft)}</span>.</>
          ) : (
            <>That was the last Moon. It sets in <span className="num">{clock(c.secsLeft)}</span>, and then the reveal can begin.</>
          )}
        </p>
      </>
    );
  } else if (sealing) {
    body = (
      <>
        <h2>Sealing your accusation</h2>
        {who}
        <p className="m-step" role="status">{sealWords(sealing, burner, target === null ? "" : seatNo(target))}</p>
        {sealing.step === "landing" && (
          <a className="g-link" href={txLink(sealing.tx)} target="_blank" rel="noreferrer">
            On Etherscan <span className="num">{shortAddress(sealing.tx)}</span>
          </a>
        )}
      </>
    );
  } else {
    body = (
      <>
        <h2>Moon {c.moon} · name a wolf</h2>
        {who ?? <p>Pick a seat in the village: the one you think is a wolf.</p>}
        {picked && !confirm && (
          <div className="m-act">
            <button type="button" className="btn btn-play" onClick={() => setConfirm(true)}>Seal this accusation</button>
            <button type="button" className="g-textbtn g-quiet" onClick={o.onClear}>Pick another</button>
          </div>
        )}
        {picked && confirm && (
          <div className="m-confirm">
            <p>Sealed for good: one accusation a Moon, and it can't be changed.</p>
            <div className="m-act">
              <button type="button" className="btn btn-play" onClick={o.onSeal}>Seal it</button>
              <button type="button" className="btn btn-line" onClick={() => setConfirm(false)}>Not yet</button>
            </div>
          </div>
        )}
        <p className="g-fine">
          Moon {c.moon} sets in <span className="num">{clock(c.secsLeft)}</span>. The seat is encrypted in this browser before it leaves:
          Sepolia sees that you sealed, never whom.{" "}
          {burner ? "Your Howl wallet pays the gas from its own Sepolia ETH." : "Your wallet asks you to confirm one transaction, paid in Sepolia ETH."}
        </p>
        {c.secsLeft < 40 && (
          <p className="g-warn">
            Under 40 seconds left. Sepolia sometimes takes half a minute to fit a transaction in, and the contract counts a seal for
            the Moon its block falls in: {c.moon < MOONS ? `one that lands after this Moon sets counts for Moon ${c.moon + 1}.` : "one that lands after this last Moon sets is refused."}
          </p>
        )}
      </>
    );
  }

  return (
    <article className="g-card m-accuse" aria-live="polite">
      {body}
      {error && (
        <p className="g-warn" role="alert">
          {error.text}
          {error.tx && (
            <>
              {" "}
              <a className="g-link" href={txLink(error.tx)} target="_blank" rel="noreferrer">See it on Etherscan</a>
            </>
          )}
        </p>
      )}
      {role === "wolf" && c.moon >= 1 && c.moon <= MOONS && (
        <p className="g-fine">You're a wolf: your accusations never score. Seal one all the same. Who has sealed is public, and a seat that never seals stands out.</p>
      )}
      {role === null && c.moon >= 1 && c.moon <= MOONS && !sealedIn(mask, c.moon) && (
        <p className="g-fine">You haven't opened your card. You can still accuse, but you won't know which side you're on.</p>
      )}
    </article>
  );
}

function sealWords(s: SealStep, burner: boolean, seat: string): string {
  switch (s.step) {
    case "encrypting":
      if (s.key) return `Downloading Zama's encryption key to this browser: ${keyBytes(s.key)}. Only the first time; after this it's kept. Nothing was sent yet. Keep this tab open.`;
      return s.attempt
        ? `Zama's relayer didn't answer, so this browser is encrypting seat ${seat} again (try ${s.attempt} of 3). Nothing was sent yet. Keep this tab open.`
        : `Encrypting seat ${seat} in this browser… Under a minute on most devices; a slow or busy laptop can take two or three. Keep this tab open.`;
    case "checking":
      return "Checking with Sepolia that it would go through…";
    case "signing":
      return burner ? "Your Howl wallet is sending it…" : "Confirm the transaction in your wallet.";
    case "landing":
      return "Waiting for Sepolia to include it…";
  }
}

/** The three accusations this wallet has sealed, read back with its own permit. */
function MyPicks({ c, mask, picks, reading, open, seats, txs }: { c: MoonClock; mask: number; picks: Picks; reading: boolean; open: boolean; seats: SeatView[]; txs: readonly (Hex | null)[] }) {
  return (
    <article className="g-card m-mine">
      <h2>Your accusations</h2>
      <ol className="m-picks">
        {MOON_WEIGHTS.map((_, i) => {
          const moon = i + 1;
          const sealed = sealedIn(mask, moon);
          const pick = picks[i] ?? null;
          const tx = txs[i] ?? null;
          let what: ReactNode;
          if (sealed && pick !== null) {
            const s = seats[pick];
            what = (
              <>
                Seat <span className="num">{seatNo(pick)}</span> · {nameOf(s)}
              </>
            );
          } else if (sealed) {
            what = (
              <span className="m-pick-locked">
                <LockIcon />
                {open ? (reading ? "Reading it back…" : "Sealed") : "Sealed"}
              </span>
            );
          } else if (moon < c.moon) {
            what = <span className="g-muted">Not sealed</span>;
          } else if (moon === c.moon) {
            what = <span className="g-muted">Not yet</span>;
          } else {
            what = <span className="g-muted">Moon {moon} hasn't risen</span>;
          }
          return (
            <li key={moon} className={`${sealed ? "sealed" : ""}${moon === c.moon ? " now" : ""}`}>
              <span className="m-pick-moon">Moon {moon}</span>
              <span className="m-pick-what">{what}</span>
              {tx && (
                <a className="m-pick-tx" href={txLink(tx)} target="_blank" rel="noreferrer" aria-label={`Moon ${moon} seal on Etherscan`}>
                  tx
                </a>
              )}
            </li>
          );
        })}
      </ol>
      <p className="g-fine">
        {open
          ? "Read back from Sepolia with your decrypt permit. Only your wallet can decrypt them."
          : "Open your card to read them back here. Only your wallet can decrypt them."}
      </p>
    </article>
  );
}

/* ========================================================================================
 * A spectator
 * ======================================================================================== */

function WatchRoom({ t, seats, skew, wallet, passFor, aside }: RoomProps) {
  const now = useNow(skew);
  const c = nightAt(t, now);
  const chat = useChat({ tableId: t.id, seats, skew, me: null, hushed: c.moon <= MOONS });
  useChatStage(chat, seats, false, null);
  const held = passFor ? seats.find((s) => s.player?.toLowerCase() === passFor.toLowerCase()) : undefined;

  return (
    <div className="m-room watch">
      <article className="g-card m-note">
        {held ? (
          <>
            <h2>You hold seat <span className="num">{seatNo(held.seat)}</span></h2>
            <p>
              {wallet.status === "connected"
                ? <>It's held by <span className="num">{shortAddress(passFor ?? "")}</span>, not the wallet connected now. Switch to that wallet to see your card and accuse.</>
                : <>Connect the wallet that holds it, <span className="num">{shortAddress(passFor ?? "")}</span>, to see your card and accuse.</>}
            </p>
          </>
        ) : (
          <>
            <h2>You're watching</h2>
            <p>
              The cards are dealt and the Night is on. You can read the square and see who has sealed each Moon. Whom anyone accused
              stays encrypted until the reveal.
            </p>
          </>
        )}
      </article>
      <Village seats={seats} c={c} me={null} myMask={0} partner={null} target={null} onPick={null} />
      <Square chat={chat} seats={seats} me={null} partner={null} burner={false} />
      <div className="m-aside">{aside}</div>
      <Pays c={c} />
    </div>
  );
}

/* ========================================================================================
 * Shared: the village, the square, the stakes
 * ======================================================================================== */

function Village(o: {
  seats: SeatView[];
  c: MoonClock;
  me: number | null;
  /** The player's own mask, which may be ahead of the server's read. */
  myMask: number;
  partner: number | null;
  target: number | null;
  onPick: ((seat: number) => void) | null;
}) {
  const { seats, c, me, myMask, partner, target, onPick } = o;
  const maskOf = (s: SeatView): number => (s.seat === me ? s.sealed | myMask : s.sealed);
  const live = c.moon >= 1 && c.moon <= MOONS;
  const count = live ? seats.filter((s) => sealedIn(maskOf(s), c.moon)).length : 0;

  return (
    <article className="g-card m-village">
      <div className="l-card-head">
        <h2>The village</h2>
        <p className="num">
          {live ? <>{count} of {SEATS} sealed Moon {c.moon}</> : c.moon === 0 ? <>Moon 1 rises in {clock(c.secsLeft)}</> : <>All {MOONS} Moons have set</>}
        </p>
      </div>
      {onPick && <p className="m-hint">Tap a seat to accuse it.</p>}
      <ol className="m-seats">
        {seats.map((s) => {
          const mask = maskOf(s);
          const self = s.seat === me;
          const pickable = !!onPick && !self && !!s.player;
          const cls = ["m-seat", self ? "mine" : "", s.seat === partner ? "partner" : "", s.seat === target ? "picked" : ""].filter(Boolean).join(" ");
          const sealedList = [1, 2, 3].filter((m) => sealedIn(mask, m));
          const inner = (
            <>
              <span className="m-seat-n num"><span className="l-sr">Seat </span>{seatNo(s.seat)}</span>
              <span className="m-seat-who">
                {s.bot ? <span className="l-bot">Bot</span> : s.player && <AddrMark address={s.player} />}
                <span className="m-seat-name">{nameOf(s)}</span>
                {self && <span className="m-tag you">You</span>}
                {s.seat === partner && <span className="m-tag partner">Partner</span>}
              </span>
              <span className="m-moons" title={sealedList.length ? `Sealed Moon ${sealedList.join(", ")}` : "No seals yet"}>
                <span className="l-sr">{sealedList.length ? `Sealed Moon ${sealedList.join(", ")}` : "No seals yet"}</span>
                {[1, 2, 3].map((m) => (
                  <i key={m} aria-hidden="true" className={`${sealedIn(mask, m) ? "on" : ""}${m === c.moon ? " now" : ""}`} />
                ))}
              </span>
            </>
          );
          return (
            <li key={s.seat}>
              {pickable ? (
                <button type="button" className={cls} aria-pressed={s.seat === target} onClick={() => onPick(s.seat)}>
                  {inner}
                </button>
              ) : (
                <div className={cls}>{inner}</div>
              )}
            </li>
          );
        })}
      </ol>
      <p className="g-fine m-legend">
        <span className="m-moons" aria-hidden="true"><i className="on" /></span> sealed that Moon. Whom anyone accused stays encrypted until the reveal.
      </p>
    </article>
  );
}

const moonLabel = (moon: number): string => (moon === 0 ? "Before Moon 1" : moon <= MOONS ? `Moon ${moon}` : "After the Moons");
const timeOf = (secs: number): string => new Date(secs * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

/** The table's chat. */
function Square({ chat, seats, me, partner, burner }: { chat: Chat; seats: SeatView[]; me: number | null; partner: number | null; burner: boolean }) {
  const { lines, link, watching, busy, error } = chat;
  const [draft, setDraft] = useState("");
  const [emo, setEmo] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLOListElement>(null);
  const stick = useRef(true);
  const ok = lines.filter((l) => l.check === "ok").length;
  const bad = lines.filter((l) => l.check === "bad").length;
  const checking = lines.filter((l) => l.check === null).length;

  // Each line, counted once for the 3D square: the speaker leans in, the others turn to look, and
  // the Owl notices who has gone quiet. A page that opens on a long backlog counts it without
  // replaying it.
  const counted = useRef(new Set<ChatLine["id"]>());
  useEffect(() => {
    for (const l of lines) {
      if (counted.current.has(l.id)) continue;
      counted.current.add(l.id);
      spoke(l.seat, l.moon, chainNow() - l.recvAt < 8);
    }
  }, [lines]);

  // Follow the conversation, unless the reader has scrolled up to read something. A line that fails
  // its check grows a warning after it has arrived, so that moves the bottom too.
  useLayoutEffect(() => {
    const el = list.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [lines.length, bad]);
  // ...and when the list itself shrinks (a warning under the composer, a phone's keyboard).
  useEffect(() => {
    const el = list.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      if (stick.current) el.scrollTop = el.scrollHeight;
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const onScroll = () => {
    const el = list.current;
    if (el) stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
  };

  const n = draftLength(draft);
  const problem = draftProblem(draft);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    stick.current = true;
    if (await chat.send(draft)) {
      setDraft("");
      setEmo(false);
    }
  };

  const items: ReactNode[] = [];
  let lastMoon = -1;
  for (const l of lines) {
    if (l.moon !== lastMoon) {
      items.push(<li key={`m${l.id}`} className="m-divider">{moonLabel(l.moon)}</li>);
      lastMoon = l.moon;
    }
    items.push(<Line key={l.id} l={l} seats={seats} me={me} partner={partner} hushed={chat.hushed} />);
  }

  return (
    <article className="g-card m-square">
      <div className="m-square-head">
        <div className="l-card-head">
          <h2>The square</h2>
          <p className={`m-link ${link}`}>
            <span className="m-dot" aria-hidden="true" />
            {link === "live" ? <><span className="num">{watching}</span> here</> : link === "connecting" ? "Connecting…" : "Reconnecting…"}
          </p>
        </div>
        <p className="m-proof">
          Every line is signed by its seat's wallet and checked in this browser, not taken on the relay's word.
          {lines.length > 0 && (
            <>
              {" "}
              <span className="num">{ok}</span> of <span className="num">{lines.length}</span> verified
              {checking > 0 && <>, <span className="num">{checking}</span> checking</>}
              {bad > 0 && <>, <span className="num">{bad}</span> failed and struck through</>}.
            </>
          )}
        </p>
        {chat.hushed ? (
          <p className="m-ear">
            {me !== null ? (
              <>
                At Night a voice carries <span className="num">{EAR}</span> m. You hear only who's near you: on your log you hear the
                ring round the fire, and anyone who walks off can whisper to whoever is near them.
              </>
            ) : (
              <>Watching, you hear only what's said at the fire. A whisper away from it stays unheard.</>
            )}{" "}
            When the last Moon sets every line comes out, whispers marked.
          </p>
        ) : (
          lines.some((l) => isWhisper(l.heard)) && <p className="m-ear">The Moons have set: every line is out, and whispers are marked.</p>
        )}
        {chat.hushed && me !== null && chat.hearing && chat.hearing.seat === null && (
          <p className="g-warn" role="status">
            This browser couldn't prove your seat {chat.hearing.why === "chain" ? "(the chain didn't answer; trying again)" : "yet"}, so for now you
            hear only what's said at the fire. Your first line here fixes it, and so does logging in with the X account that holds the seat.
          </p>
        )}
      </div>

      <ol className="m-lines" ref={list} onScroll={onScroll} role="log" aria-label="Table chat">
        {items.length ? items : <li className="m-empty">Nothing said yet. {me !== null ? "Start the argument." : "The players haven't spoken."}</li>}
      </ol>

      {me !== null ? (
        <div className="m-say">
          {emo && (
            <EmojiTray
              input={field}
              value={draft}
              onChange={(v) => {
                setDraft(v);
                if (error) chat.clearError();
              }}
              onClose={() => setEmo(false)}
            />
          )}
          <form onSubmit={(e) => void submit(e)}>
            <label className="l-sr" htmlFor="m-draft">Say something to the table</label>
            <input
              id="m-draft"
              ref={field}
              type="text"
              autoComplete="off"
              enterKeyHint="send"
              placeholder="Who's the wolf?"
              value={draft}
              aria-invalid={problem ? "true" : undefined}
              disabled={busy !== null}
              onKeyDown={(e) => {
                if (e.key === "Escape" && emo) {
                  e.preventDefault();
                  setEmo(false);
                }
              }}
              onChange={(e) => {
                setDraft(e.target.value);
                if (error) chat.clearError();
              }}
            />
            <EmojiToggle open={emo} disabled={busy !== null} onToggle={() => setEmo((o) => !o)} />
            <span className={`m-count num${n > CHAT_MAX_CHARS ? " over" : ""}`} aria-hidden="true">
              {n}/{CHAT_MAX_CHARS}
            </span>
            <button type="submit" className="btn btn-play" disabled={!n || !!problem || busy !== null || link !== "live"}>
              {busy ? "Sending…" : "Send"}
            </button>
          </form>
          {(problem ?? error) && <p className="g-warn" role="alert">{problem ?? error}</p>}
          <p className="g-fine">
            {busy === "grant"
              ? "Sign the chat key in your wallet: one free signature, for this table only."
              : chat.needsGrant
                ? "Your first line asks your wallet for one free signature. It lets a key made in this tab sign the rest, at this table only, for up to 6 hours."
                : burner
                  ? "Your Howl wallet signs each line here. No pop-ups, no gas."
                  : "A key made in this tab signs your lines. No pop-ups, no gas."}
          </p>
        </div>
      ) : (
        <p className="g-fine m-only">Only the {SEATS} seated players can talk. Anyone can read along, and check every line.</p>
      )}
    </article>
  );
}

function Line({ l, seats, me, partner, hushed }: { l: ChatLine; seats: SeatView[]; me: number | null; partner: number | null; hushed: boolean }) {
  const s = seats[l.seat];
  const whisper = isWhisper(l.heard);
  // once the Moons have set: a line this seat (or, watching, the fire) never heard at the time
  const missed = !hushed && whisper && !hears(me, l.heard);
  const cls = ["m-line", l.seat === me ? "mine" : "", l.check === "bad" ? "bad" : "", missed ? "missed" : ""].filter(Boolean).join(" ");
  return (
    <li className={cls}>
      <span className="m-line-seat num" aria-hidden="true">{seatNo(l.seat)}</span>
      <div className="m-line-body">
        <p className="m-line-head">
          <span className="l-sr">Seat {seatNo(l.seat)}, </span>
          <span className="m-line-name">{nameOf(s, l.handle)}</span>
          {s?.bot && <span className="m-tag bot">Bot</span>}
          {l.seat === me && <span className="m-tag you">You</span>}
          {l.seat === partner && <span className="m-tag partner">Partner</span>}
          {whisper && (
            <span className="m-tag whisper" title={`Only ${heardCount(l.heard)} of ${SEATS} seats were near enough to hear this.`}>
              Whisper · <span className="num">{heardCount(l.heard)}</span> heard
            </span>
          )}
          <time className="num" dateTime={new Date(l.recvAt * 1000).toISOString()}>{timeOf(l.recvAt)}</time>
          <span className={`m-check ${l.check ?? "checking"}`} title={checkWords(l)}>
            <span className="l-sr">{checkWords(l)}</span>
          </span>
        </p>
        <p className="m-line-text">{l.body}</p>
        {whisper && !hushed && <p className="m-line-heard">{heardBy(l.heard)}</p>}
        {missed && <p className="m-line-missed">{me !== null ? "You weren't near enough to hear this at the time." : "Said away from the fire: nobody watching heard it at the time."}</p>}
        {l.check === "bad" && (
          <p className="m-line-why">
            This line's signature doesn't match seat {seatNo(l.seat)}'s wallet. Something between that player and you changed it: don't
            trust it.
          </p>
        )}
      </div>
    </li>
  );
}

/** "Heard at the time by seats 03 and 05", "…by seat 03 alone", "…and at the fire". */
function heardBy(heard: number): string {
  const who: string[] = [];
  for (let s = 0; s < SEATS; s++) if (heard & seatBit(s)) who.push(seatNo(s));
  const fire = (heard & FIRE_BIT) !== 0;
  const list = who.length <= 1 ? `seat ${who[0] ?? "?"}${fire ? "" : " alone"}` : `seats ${who.slice(0, -1).join(", ")} and ${who.at(-1)}`;
  return `Heard at the time by ${list}${fire ? ", and at the fire" : ""}.`;
}

/** 5b.5 The Night's chat on the reveal: every line out, whispers marked with who heard them. Read
 *  only, and every line still checked in this browser. It feeds the 3D square's chat as well. */
export function NightSaid({ chat, seats, me }: { chat: Chat; seats: SeatView[]; me: number | null }) {
  useChatStage(chat, seats, false, me);
  const { lines, link } = chat;
  const ok = lines.filter((l) => l.check === "ok").length;
  const bad = lines.filter((l) => l.check === "bad").length;
  const whispers = lines.filter((l) => isWhisper(l.heard)).length;
  const items: ReactNode[] = [];
  let lastMoon = -1;
  for (const l of lines) {
    if (l.moon !== lastMoon) {
      items.push(<li key={`m${l.id}`} className="m-divider">{moonLabel(l.moon)}</li>);
      lastMoon = l.moon;
    }
    items.push(<Line key={l.id} l={l} seats={seats} me={me} partner={null} hushed={false} />);
  }
  return (
    <article className="g-card m-square m-said">
      <div className="m-square-head">
        <div className="l-card-head">
          <h2>What was said</h2>
          <p className="num">{lines.length === 1 ? "1 line" : `${lines.length} lines`}</p>
        </div>
        <p className="m-ear">
          At Night a voice carried <span className="num">{EAR}</span> m, so a line said away from the others reached only whoever stood
          near. Now every line is out.{" "}
          {whispers > 0 ? (
            <>
              <span className="num">{whispers}</span> {whispers === 1 ? "was a whisper" : "were whispers"}: each says who heard it at the
              time.
            </>
          ) : lines.length > 0 ? (
            "Every one was said where the whole table could hear it."
          ) : null}
        </p>
        {lines.length > 0 && (
          <p className="m-proof">
            Every line is signed by its seat's wallet and checked in this browser: <span className="num">{ok}</span> of{" "}
            <span className="num">{lines.length}</span> verified{bad > 0 && <>, <span className="num">{bad}</span> failed and struck through</>}.
          </p>
        )}
      </div>
      {lines.length > 0 ? (
        <ol className="m-lines" role="log" aria-label="What was said at this table">{items}</ol>
      ) : (
        <p className="m-empty" role="status">
          {link === "live" ? "Nobody said anything at this table." : link === "connecting" ? "Reading the chat…" : "Lost the link to the chat. Trying again…"}
        </p>
      )}
    </article>
  );
}

function checkWords(l: ChatLine): string {
  switch (l.check) {
    case null:
      return "Checking the signature…";
    case "ok":
      return l.grant ? "Verified: signed by a chat key this seat's wallet signed for" : "Verified: signed by this seat's wallet";
    case "old":
      return "Sent before lines carried everything needed to check them again";
    case "bad":
      return "Failed its signature check";
  }
}

/** What each Moon is worth, and where the pot goes. */
function Pays({ c }: { c: MoonClock }) {
  return (
    <article className="g-card m-pays">
      <h2>What a Moon is worth</h2>
      <ol className="m-weights">
        {MOON_WEIGHTS.map((w, i) => (
          <li key={i} className={c.moon === i + 1 ? "now" : ""}>
            <span className="m-w-moon">Moon {i + 1}</span>
            <span className="m-w-pts num">{w}</span>
            <span className="m-w-unit">points</span>
          </li>
        ))}
      </ol>
      <p>A villager scores the first time they name each wolf, worth the Moon they named it in.</p>
      <dl className="m-pot">
        <div>
          <dt>Pot</dt>
          <dd><span className="num">{formatCusdt(POT)}</span> cUSDT</dd>
        </div>
        <div>
          <dt>House</dt>
          <dd><span className="num">{HOUSE_PCT}</span></dd>
        </div>
        <div>
          <dt>Villagers</dt>
          <dd><span className="num">{VILLAGERS_PCT}</span> of the rest, by points</dd>
        </div>
        <div>
          <dt>Wolves</dt>
          <dd><span className="num">{WOLVES_PCT}</span>, each by how many villagers never found them</dd>
        </div>
      </dl>
    </article>
  );
}

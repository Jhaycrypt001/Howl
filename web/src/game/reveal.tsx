// The reveal (3.8): a finished table, opened.
//
// Shown once a table is Revealing or Settled. Everything on it comes from the chain or from Zama's
// KMS: the wolves and every seat's three accusations (opened by the KMS, publicly, after
// `beginReveal`), the points those scored, and what `settle` wrote each seat. None of it is taken
// on trust: this browser re-scores every accusation by the contract's rule and checks it against
// what the KMS opened and what the contract paid, and says so, mismatch and all.
import { useState } from "react";
import type { Hex } from "viem";
import { HOWL_ADDRESS } from "@howl/shared/addresses.ts";
import type { LobbyTable, SeatView, TableDetail } from "@howl/shared/lobby.ts";
import type { Find, Reveal, RevealTx } from "@howl/shared/reveal.ts";
import { formatCusdt, HOUSE_BPS, MOON_WEIGHTS, POT, SEATS, STAKE, VILLAGER_SHARE_PCT, VILLAGERS } from "@howl/shared/rules.ts";
import { EXPLORER, shortAddress } from "../lib/chain.ts";
import { useReveal, verify, type Verdict } from "../lib/reveal.ts";
import type { WalletState } from "../lib/wallet.ts";
import type { Route } from "./nav.ts";
import { AddrMark, XLogo } from "./parts.tsx";
import { VillagerIcon, WolfIcon } from "./role.tsx";
import { useRevealStage } from "../scene/feed.ts";
import { NightSaid } from "./room.tsx";
import { UnmaskReplay } from "./replay.tsx";
import { useChat } from "../lib/chat.ts";
import type { RevealLook } from "../scene/stage.ts";

type GoTo = (r: Route, how?: "push" | "replace") => void;

const seatNo = (i: number): string => String(i + 1).padStart(2, "0");
/** A seat pay() still has to send to. A Settled seat owed nothing never needs the call: the contract
 *  would only mark it paid, so Howl's keeper never spends the gas, and nobody else need either. */
const owes = (s: SeatView): boolean => s.state !== "Empty" && BigInt(s.owed) > 0n;
const nameOf = (s: SeatView | undefined): string =>
  s?.bot ? (s.handle ?? (s.player ? shortAddress(s.player) : "Bot")) : s?.handle ? `@${s.handle}` : s?.player ? shortAddress(s.player) : "Empty seat";
const txLink = (tx: Hex): string => `${EXPLORER}/tx/${tx}`;
const cusdt = (units: bigint): string => `${formatCusdt(units)} cUSDT`;
const signed = (units: bigint): string => `${units > 0n ? "+" : units < 0n ? "−" : "±"}${formatCusdt(units < 0n ? -units : units)}`;
const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

export function RevealView({ t, detail, wallet, goTo, skew }: { t: LobbyTable; detail: TableDetail; wallet: WalletState; goTo: GoTo; skew: number }) {
  const { seats, result } = detail;
  const settled = t.phase === "Settled";
  const allPaid = settled && seats.every((s) => !owes(s) || s.paid);
  const { state, retry } = useReveal(t.id, allPaid);
  // One link to the table's chat, shared by the replay and "What was said". Opened before the early
  // return below so the hook order never changes.
  const chat = useChat({ tableId: t.id, seats, skew, me: null, hushed: false });

  // Your seat: the connected wallet's, or else the one your X account holds a pass for.
  const me = wallet.status === "connected" ? wallet.address.toLowerCase() : null;
  const held = detail.passFor?.toLowerCase() ?? null;
  const mine = seats.find((s) => s.player !== null && (s.player.toLowerCase() === me || s.player.toLowerCase() === held)) ?? null;
  const play = () => goTo({ view: "tables" });
  useRevealStage(state.kind === "open" ? stageLook(state.reveal, seats, result, settled, mine) : null, mine?.seat ?? null);

  if (state.kind !== "open") {
    return (
      <div className="v-reveal">
        <article className="g-card v-hero v-wait">
          <p className="g-eyebrow">The reveal</p>
          {state.kind === "failed" ? (
            <>
              <h2>Couldn't read the reveal</h2>
              <p className="g-warn" role="alert">{state.message}</p>
              <button type="button" className="btn btn-line" onClick={retry}>Try again</button>
            </>
          ) : state.kind === "opening" ? (
            <>
              <h2>Opening the Night</h2>
              <p className="v-step" role="status">
                Zama's KMS is opening every accusation at this table, and every score. It takes a few seconds, once; after that the reveal
                is kept, and opens straight away for everyone.
              </p>
            </>
          ) : (
            <>
              <h2>{state.kind === "waiting" ? "Not yet" : "Reading the reveal…"}</h2>
              <p className="v-step" role="status">
                {state.kind === "waiting" ? "This table's reveal hasn't begun." : `Asking Howl's server for table #${t.id}.`}
              </p>
            </>
          )}
        </article>
      </div>
    );
  }

  const r = state.reveal;
  const v = verify(r, seats, result);
  // What each seat takes: the contract's own figure once it has settled, the same split worked out
  // here before then.
  const takes = seats.map((s, i) => (settled ? BigInt(s.owed) : (v.pay.payouts[i] ?? 0n)));

  return (
    <div className="v-reveal">
      <Wolves r={r} seats={seats} settled={settled} allPaid={allPaid} />
      {/* Reading order is the page order: on a wide screen, two cards share a row wherever two fit. */}
      {mine ? (
          <YourNight t={t} r={r} v={v} s={mine} take={takes[mine.seat] ?? 0n} settled={settled} txs={state.txs} play={play} />
        ) : (
          <article className="g-card v-you">
            <h2>You watched this one</h2>
            <p>
              While the Moons were up, each card could be read only by its own player, and each accusation only by the player who sealed
              it. Now the Night is over, every accusation is public, and so is every payout.
            </p>
            <div className="v-acts">
              <button type="button" className="btn btn-play" onClick={play}>Find a table</button>
            </div>
          </article>
      )}
      <Pot v={v} />
      {mine && <MoonCardShare t={t} r={r} v={v} s={mine} take={takes[mine.seat] ?? 0n} />}
      <Hunt r={r} v={v} seats={seats} takes={takes} settled={settled} mine={mine?.seat ?? null} />
      <UnmaskReplay r={r} v={v} seats={seats} chat={chat} me={mine?.seat ?? null} />
      <Checked r={r} v={v} settled={settled} />
      <OnChain txs={state.txs} seats={seats} settled={settled} allPaid={allPaid} />
      <NightSaid chat={chat} seats={seats} me={mine?.seat ?? null} />
    </div>
  );
}

/** The reveal for the 3D square: the wolves stand, coins fly to whoever takes something, and the
 *  Owl says how your night went. All of it public by now, and the same figures as the panels. */
function stageLook(r: Reveal, seats: SeatView[], result: TableDetail["result"], settled: boolean, mine: SeatView | null): RevealLook {
  const v = verify(r, seats, result);
  const takes = seats.map((s, i) => (settled ? BigInt(s.owed) : (v.pay.payouts[i] ?? 0n)));
  const winners = seats.filter((s) => (takes[s.seat] ?? 0n) > 0n).map((s) => s.seat);
  let you: RevealLook["you"] = null;
  if (mine) {
    const k = mine.seat === r.wolves[0] ? 0 : mine.seat === r.wolves[1] ? 1 : null;
    const hit = k === null ? (v.scored.finds[mine.seat] ?? []).find((f) => f.found !== null) : undefined;
    you = {
      seat: mine.seat,
      wolf: k !== null,
      hitMoon: hit ? hit.moon : null,
      fooled: k === null ? 0 : VILLAGERS - (k === 0 ? r.found[0] : r.found[1]),
      net: signed((takes[mine.seat] ?? 0n) - STAKE),
    };
  }
  return { wolves: r.wolves, found: r.found, winners, settled, you };
}

/* ========================================================================================
 * The wolves
 * ======================================================================================== */

function Wolves({ r, seats, settled, allPaid }: { r: Reveal; seats: SeatView[]; settled: boolean; allPaid: boolean }) {
  const winners = seats.filter(owes);
  const paid = winners.filter((s) => s.paid).length;
  return (
    <article className="g-card v-hero">
      <p className="g-eyebrow">The reveal</p>
      <h2>
        The wolves were seats <span className="num">{seatNo(r.wolves[0])}</span> and <span className="num">{seatNo(r.wolves[1])}</span>
      </h2>
      <ul className="v-wolves">
        {r.wolves.map((w, i) => {
          const s = seats[w];
          const found = r.found[i] ?? 0;
          return (
            <li key={w} className="v-wolf">
              <span className="v-wolf-icon"><WolfIcon /></span>
              <span className="v-wolf-n num">{seatNo(w)}</span>
              <span className="v-wolf-who">
                {s?.bot ? <span className="l-bot">Bot</span> : s?.player && <AddrMark address={s.player} />}
                <span className="v-wolf-name">{nameOf(s)}</span>
              </span>
              <span className="v-wolf-found">
                {found === 0 ? "No villager found this wolf" : <>Found by <span className="num">{found}</span> of {VILLAGERS} villagers</>}
              </span>
            </li>
          );
        })}
      </ul>
      <p className="v-status" role="status">
        <span className={`m-dot ${allPaid ? "" : "live"}`} aria-hidden="true" />
        {!settled
          ? "The Night is open. settle() comes next and writes every payout on chain; Howl's keeper sends it, and anyone can."
          : allPaid
            ? "Settled, and every seat that won something has been paid."
            : <>Settled. Paying out: <span className="num">{paid}</span> of {winners.length} winning seats paid so far.</>}
      </p>
    </article>
  );
}

/* ========================================================================================
 * Your night
 * ======================================================================================== */

function YourNight(o: { t: LobbyTable; r: Reveal; v: Verdict; s: SeatView; take: bigint; settled: boolean; txs: RevealTx[]; play: () => void }) {
  const { r, v, s, take, settled, txs, play } = o;
  const wolf = s.seat === r.wolves[0] || s.seat === r.wolves[1];
  const partner = s.seat === r.wolves[0] ? r.wolves[1] : r.wolves[0];
  const finds = v.scored.finds[s.seat] ?? [];
  const foundAny = finds.filter((f) => f.found !== null).length;
  const fooled = VILLAGERS - (s.seat === r.wolves[0] ? r.found[0] : r.found[1]);
  const net = take - STAKE;
  const payTx = paidBy(txs, s.seat);

  return (
    <article className="g-card v-you">
      <div className="v-you-head">
        <span className={`v-you-icon ${wolf ? "wolf" : "villager"}`}>{wolf ? <WolfIcon /> : <VillagerIcon />}</span>
        <div>
          <p className="v-you-seat">Seat <span className="num">{seatNo(s.seat)}</span> · you</p>
          <h2 className={wolf ? "v-wolfword" : "v-villword"}>You were {wolf ? "a wolf" : "a villager"}</h2>
        </div>
      </div>
      <p>
        {wolf ? (
          <>Your partner was seat <span className="num">{seatNo(partner)}</span>. {fooled === 0 ? "Every villager found you." : <><span className="num">{fooled}</span> of {VILLAGERS} villagers never found you.</>}</>
        ) : foundAny === 2 ? (
          "You found both wolves."
        ) : foundAny === 1 ? (
          "You found one of the two wolves."
        ) : (
          "You didn't find a wolf this time."
        )}
      </p>
      <ol className="m-picks v-mine">
        {finds.map((f) => (
          <li key={f.moon}>
            <span className="m-pick-moon">Moon {f.moon}</span>
            <span className="m-pick-what">{pickWords(f, r, wolf)}</span>
            <span className={`v-pts num ${f.points ? "on" : ""}`}>{f.points ? `+${f.points}` : "0"}</span>
          </li>
        ))}
      </ol>
      <div className="v-take">
        <span className="v-take-label">{settled ? "You take" : "You'll take"}</span>
        <strong className="num">{cusdt(take)}</strong>
        <span className="v-take-net num">staked {formatCusdt(STAKE)} · {signed(net)}</span>
      </div>
      <p className="g-fine">
        {!settled ? (
          "Worked out here from the picks, by the contract's own split. The contract writes it when settle() lands."
        ) : take === 0n ? (
          "Nothing to pay this time: your stake went to the pot."
        ) : s.paid ? (
          <>
            Paid to <span className="num">{shortAddress(s.player ?? "")}</span> in cUSDT. Reveal your balance at the top of the page to see it land.
            {payTx && <> <a className="g-link" href={txLink(payTx)} target="_blank" rel="noreferrer">See the transaction</a></>}
          </>
        ) : (
          "Waiting for pay(), which sends winnings five seats at a time. Howl's keeper sends it, and anyone can."
        )}
      </p>
      <div className="v-acts">
        <button type="button" className="btn btn-play" onClick={play}>Back to the Hollow</button>
        <button type="button" className="btn btn-line" onClick={() => document.getElementById("moon-card")?.scrollIntoView({ behavior: "smooth", block: "start" })}>
          <XLogo /> Share your Moon Card
        </button>
      </div>
    </article>
  );
}

/* ========================================================================================
 * Your Moon Card: the night as a picture for X, spoiler-free
 * ======================================================================================== */

/** cUSDT to two places, rounded down: the same figure the card's picture prints. */
function money2(units: bigint): string {
  const neg = units < 0n;
  const a = neg ? -units : units;
  const cents = (a * 100n) / 1_000_000n;
  return `${neg ? "−" : ""}${cents / 100n}.${String(cents % 100n).padStart(2, "0")}`;
}

/** The grid a Moon Card post carries, Wordle-style: how each accusation went, never whom it named. */
function moonGrid(f: Find[], r: Reveal, wolf: boolean, fooled: number): string {
  if (wolf) return "🔴".repeat(fooled) + "⚫".repeat(VILLAGERS - fooled);
  return f
    .map((x) => (x.target === null ? "➖" : x.found ? "🟨" : x.target === r.wolves[0] || x.target === r.wolves[1] ? "🟧" : "⬛"))
    .join("");
}

function MoonCardShare({ t, r, v, s, take }: { t: LobbyTable; r: Reveal; v: Verdict; s: SeatView; take: bigint }) {
  const [broken, setBroken] = useState(false);
  const wolf = s.seat === r.wolves[0] || s.seat === r.wolves[1];
  const finds = v.scored.finds[s.seat] ?? [];
  const found = finds.filter((f) => f.found !== null).length;
  const fooled = VILLAGERS - (s.seat === r.wolves[0] ? r.found[0] : r.found[1]);
  const d = take - STAKE;
  const verdict = wolf
    ? fooled === 0 ? "Every villager found me" : `${fooled} of ${VILLAGERS} never found me`
    : found === 2 ? "I found both wolves" : found === 1 ? "I found one of two wolves" : "The wolves fooled me";
  const text = [
    `Howl table #${t.id} · ${wolf ? "wolf" : "villager"}`,
    `${moonGrid(finds, r, wolf, fooled)} ${verdict}`,
    `${d > 0n ? "+" : ""}${money2(d)} cUSDT`,
    "",
    "Nobody could see the cards, not even the house. Every one stayed encrypted until the reveal.",
  ].join("\n");
  const page = `${location.origin}/play/table/${t.id}?card=${s.seat + 1}`;
  const share = `https://x.com/intent/post?text=${encodeURIComponent(text)}&url=${encodeURIComponent(page)}`;
  const img = `/cards/${t.id}/${s.seat + 1}.png`;
  return (
    <article className="g-card v-mooncard" id="moon-card">
      <div className="v-mc-pic">
        {broken ? (
          <p className="g-warn" role="alert">The card's picture didn't load. The post still works: it carries the grid below.</p>
        ) : (
          <img src={img} width={1200} height={630} alt={`Moon Card for table #${t.id}: ${verdict}, ${money2(d)} cUSDT`} onError={() => setBroken(true)} />
        )}
      </div>
      <div className="v-mc-side">
        <h2>Your Moon Card</h2>
        <p>
          Spoiler-free, like a Wordle grid: it shows how each of your accusations went, never whom you named, your seat, or who the wolves were.
          The link opens this reveal, so anyone can check it against the chain.
        </p>
        <pre className="v-mc-post">{text}</pre>
        <div className="v-acts">
          <a className="btn btn-play" href={share} target="_blank" rel="noreferrer"><XLogo /> Post on X</a>
          {!broken && <a className="btn btn-line" href={img} download={`howl-table-${t.id}-moon-card.png`}>Save image</a>}
        </div>
        {/^(127\.0\.0\.1|localhost)$/.test(location.hostname) && (
          <p className="g-fine">This is a local copy, which X can't reach: a post from here carries the grid, and the picture shows once Howl is on a public address.</p>
        )}
      </div>
    </article>
  );
}

function pickWords(f: Find, r: Reveal, wolf: boolean): string {
  if (f.target === null) return "You didn't accuse anyone";
  if (f.target >= SEATS) return `Seat ${f.target + 1}, which doesn't exist`;
  const n = `Seat ${seatNo(f.target)}`;
  const isWolf = f.target === r.wolves[0] || f.target === r.wolves[1];
  if (wolf) return isWolf ? `${n}, your partner` : `${n}, a villager`;
  if (f.found) return `${n}, a wolf. Found`;
  if (isWolf) return `${n}, a wolf you'd already found`;
  return `${n}, a villager`;
}

/** The pay batch that covered this seat: "0-5" is seats 0 to 4. */
function paidBy(txs: RevealTx[], seat: number): Hex | null {
  for (const x of txs) {
    if (x.kind !== "pay") continue;
    const m = /^(\d+)-(\d+)$/.exec(x.arg);
    if (m && seat >= Number(m[1]) && seat < Number(m[2])) return x.txHash;
  }
  return null;
}

/** 0-based seats as the page writes them: [10, 11, 12, 14] is "11–13, 15". */
function seatRanges(seats: number[]): string {
  const out: string[] = [];
  for (let i = 0; i < seats.length; ) {
    let j = i;
    while (j + 1 < seats.length && seats[j + 1] === seats[j]! + 1) j++;
    out.push(j > i ? `${seatNo(seats[i]!)}–${seatNo(seats[j]!)}` : seatNo(seats[i]!));
    i = j + 1;
  }
  return out.join(", ");
}

/* ========================================================================================
 * The hunt: every seat, every Moon
 * ======================================================================================== */

function Hunt(o: { r: Reveal; v: Verdict; seats: SeatView[]; takes: bigint[]; settled: boolean; mine: number | null }) {
  const { r, v, seats, takes, settled, mine } = o;
  return (
    <article className="g-card v-hunt">
      <div className="l-card-head">
        <h2>The hunt</h2>
        <p className="num">{plural(v.picks, "accusation")} sealed</p>
      </div>
      <div className="v-scroll">
        <table className="v-table">
          <caption className="v-sr">Every seat's accusation on each Moon, the points it scored, and what the seat takes.</caption>
          <thead>
            <tr>
              <th scope="col">Seat</th>
              {MOON_WEIGHTS.map((w, i) => (
                <th scope="col" key={i} className="v-moon">
                  Moon {i + 1}
                  <span className="v-weight">×{w}</span>
                </th>
              ))}
              <th scope="col" className="v-r">Pts</th>
              <th scope="col" className="v-r">Takes</th>
            </tr>
          </thead>
          <tbody>
            {seats.map((s, i) => {
              const wolf = i === r.wolves[0] || i === r.wolves[1];
              const row = v.scored.finds[i] ?? [];
              return (
                <tr key={i} className={[wolf ? "wolf" : "", mine === i ? "mine" : ""].filter(Boolean).join(" ") || undefined}>
                  <th scope="row">
                    <span className="v-seat">
                      <span className="v-n num">{seatNo(i)}</span>
                      <span className="v-who">{nameOf(s)}</span>
                      {wolf && <span className="m-tag partner">Wolf</span>}
                      {mine === i && <span className="m-tag you">You</span>}
                    </span>
                  </th>
                  {row.map((f) => (
                    <td key={f.moon} className="v-c">
                      <Pick f={f} r={r} wolfRow={wolf} />
                    </td>
                  ))}
                  <td className={`v-r num v-pts ${(r.points[i] ?? 0) > 0 ? "on" : ""}`}>{r.points[i] ?? 0}</td>
                  <td className="v-r num v-takes">
                    {formatCusdt(takes[i] ?? 0n)}
                    {settled && s.paid && owes(s) && <span className="m-check ok" role="img" aria-label="paid" title="Paid" />}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <ul className="v-legend" aria-label="What the marks mean">
        <li><span className="v-pick found">07</span> found a wolf: scores the Moon's weight, once per wolf</li>
        <li><span className="v-pick again">07</span> named a wolf already found</li>
        <li><span className="v-pick miss">07</span> named a villager</li>
        <li><span className="v-pick none">·</span> didn't accuse</li>
      </ul>
      <p className="g-fine">
        {settled ? "Takes are what settle() wrote for each seat, in cUSDT." : "Takes are worked out here; the contract writes them at settle()."} A wolf's
        accusations never score: wolves are paid for the villagers they fooled.
      </p>
    </article>
  );
}

function Pick({ f, r, wolfRow }: { f: Find; r: Reveal; wolfRow: boolean }) {
  if (f.target === null) return <span className="v-pick none" aria-label="no accusation">·</span>;
  if (f.target >= SEATS) {
    return (
      <span className="v-pick miss" title={`There is no seat ${f.target + 1}, so this accusation could find no one`}>
        {f.target + 1}
      </span>
    );
  }
  const n = seatNo(f.target);
  const atWolf = f.target === r.wolves[0] || f.target === r.wolves[1];
  if (f.found) return <span className="v-pick found" title={`Found a wolf on Moon ${f.moon}: +${f.points}`}>{n}<sup>+{f.points}</sup></span>;
  if (atWolf && !wolfRow) return <span className="v-pick again" title="This wolf was already found by this seat; a wolf scores once">{n}</span>;
  return <span className="v-pick miss" title={wolfRow && atWolf ? "A wolf naming its partner" : "A villager"}>{n}</span>;
}

/* ========================================================================================
 * The pot
 * ======================================================================================== */

function Pot({ v }: { v: Verdict }) {
  const p = v.pay;
  return (
    <article className="g-card v-pot">
      <h2>The pot</h2>
      <dl className="m-pot">
        <div><dt>Pot</dt><dd className="num">{cusdt(POT)}</dd></div>
        <div><dt>House</dt><dd><span className="num">{formatCusdt(p.fee)}</span> ({Number(HOUSE_BPS) / 100}%){p.dust > 0n && <> + <span className="num">{formatCusdt(p.dust)}</span> rounding dust</>}</dd></div>
        <div>
          <dt>Villagers</dt>
          <dd>
            <span className="num">{formatCusdt(p.villagerPot)}</span>, shared by {plural(p.totalPoints, "point")}
            {p.totalPoints === 0 && ". No villager scored, so their share went to the wolves"}
          </dd>
        </div>
        <div>
          <dt>Wolves</dt>
          <dd>
            <span className="num">{formatCusdt(p.wolfPot)}</span>, shared by villagers fooled (<span className="num">{p.fooledA}</span> and <span className="num">{p.fooledB}</span>)
            {p.fooledA + p.fooledB === 0 && ". Every villager found both wolves, so their share went to the villagers"}
          </dd>
        </div>
      </dl>
      <p className="g-fine">
        {Number(VILLAGER_SHARE_PCT)}% of what's left after the house goes to villagers by points, {100 - Number(VILLAGER_SHARE_PCT)}% to the wolves. Every share
        rounds down, and the dust goes to the house.
      </p>
    </article>
  );
}

/* ========================================================================================
 * Checked in this browser
 * ======================================================================================== */

function Checked({ r, v, settled }: { r: Reveal; v: Verdict; settled: boolean }) {
  const scoreOk = v.pointsMatch && v.foundMatch;
  const payOk = v.payoutsMatch === true && v.houseMatch === true;
  const bad = !scoreOk || v.wolvesMatch === false || v.payoutsMatch === false || v.houseMatch === false;
  return (
    <article className="g-card v-checks">
      <h2>Checked in this browser</h2>
      <ul className="v-checklist">
        <li>
          <span className={`m-check ${scoreOk ? "ok" : "bad"}`} aria-hidden="true" />
          <span>
            {v.picks === 0
              ? scoreOk
                ? "Nobody sealed an accusation, so no seat scored, and the contract kept no points to open."
                : "Nobody sealed an accusation, yet this page's copy has points. It does NOT add up."
              : `Scoring the ${plural(v.picks, "sealed accusation")} by the contract's rule ${scoreOk ? "gives" : "does NOT give"} the points Zama's KMS opened.`}
          </span>
        </li>
        <li>
          <span className={`m-check ${!settled ? "old" : payOk ? "ok" : "bad"}`} aria-hidden="true" />
          <span>
            {!settled
              ? "The contract hasn't written the payouts yet. Once settle() lands, this checks them too."
              : payOk
                ? `Splitting those points pays all ${SEATS} seats and the house exactly what the contract wrote.`
                : "Splitting those points does NOT give what the contract wrote."}
          </span>
        </li>
        {settled && (
          <li>
            <span className={`m-check ${v.wolvesMatch ? "ok" : "bad"}`} aria-hidden="true" />
            <span>{v.wolvesMatch ? "The wolves are the two settle() wrote." : "The wolves here are NOT the two settle() wrote."}</span>
          </li>
        )}
      </ul>
      {bad && (
        <p className="g-warn" role="alert">
          Something here doesn't add up. The contract's numbers are the ones that were paid; this page's copy of the picks is what disagrees.
        </p>
      )}
      <p className="g-fine">
        Opened by Zama's KMS at block <span className="num">{Number(r.block).toLocaleString("en-US")}</span>, with its signatures over every value (
        <span className="num" title={r.proof.list}>{r.proof.list.slice(0, 10)}…</span>). The contract checked the same kind of signature before it paid a unit. No card was
        ever opened: who the wolves were comes from the two encrypted wolf seats the deal drew, made public at the reveal.
      </p>
    </article>
  );
}

/* ========================================================================================
 * On chain
 * ======================================================================================== */

function OnChain({ txs, seats, settled, allPaid }: { txs: RevealTx[]; seats: SeatView[]; settled: boolean; allPaid: boolean }) {
  const label = (x: RevealTx): string => {
    if (x.kind === "beginReveal") return "Reveal begun";
    if (x.kind === "settle") return "Settled";
    const m = /^(\d+)-(\d+)$/.exec(x.arg);
    return m ? `Paid seats ${seatNo(Number(m[1]))}–${seatNo(Number(m[2]) - 1)}` : "Paid";
  };
  // Seats the chain says are paid, by a pay() call that wasn't Howl's keeper's.
  const byOthers = txs.length ? seats.filter((s) => owes(s) && s.paid && !paidBy(txs, s.seat)).map((s) => s.seat) : [];
  return (
    <article className="g-card v-chain">
      <h2>On Sepolia</h2>
      {txs.length ? (
        <>
          <ol className="v-txs">
            {txs.map((x) => (
              <li key={x.txHash}>
                <span>{label(x)}</span>
                <a className="m-pick-tx num" href={txLink(x.txHash)} target="_blank" rel="noreferrer">{`${x.txHash.slice(0, 10)}…${x.txHash.slice(-4)}`}</a>
              </li>
            ))}
          </ol>
          {byOthers.length > 0 && (
            <p className="v-others">
              {byOthers.length === 1 ? "Seat" : "Seats"} <span className="num">{seatRanges(byOthers)}</span> {byOthers.length === 1 ? "was" : "were"} paid by a
              call someone else sent, which anyone may.
            </p>
          )}
        </>
      ) : (
        <p>Howl's keeper didn't send this table's end-game calls; someone else did, which anyone may.</p>
      )}
      <p className="g-fine">
        {settled && !allPaid ? "More pay() calls are on their way. " : ""}
        Every call to Howl, whoever sent it, is on{" "}
        <a className="g-link" href={`${EXPLORER}/address/${HOWL_ADDRESS}`} target="_blank" rel="noreferrer">Howl's Etherscan page</a>.
      </p>
    </article>
  );
}


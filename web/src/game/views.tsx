// How it pays. The tables are in lobby.tsx, the leaderboard in leaderboard.tsx.
import { useMemo } from "react";
import { split } from "@howl/shared/payout.ts";
import { formatCusdt, HOUSE_BPS, MOON_WEIGHTS, POT, SEATS, STAKE, VILLAGER_SHARE_PCT, VILLAGERS } from "@howl/shared/rules.ts";

/* ========================================================================================
 * How it pays
 * ======================================================================================== */

const pct = (part: bigint, whole: bigint) => `${Number((part * 10_000n) / whole) / 100}%`;

/** One table's endgame, described the way the contract will see it. Wolves sit in the last two
 *  seats; `finds` is each villager's [Moon of hitting wolf A, Moon of hitting wolf B], 0 for never. */
function scenario(finds: readonly (readonly [number, number])[]) {
  const wolfA = SEATS - 2;
  const wolfB = SEATS - 1;
  const points = new Array<number>(SEATS).fill(0);
  let foundA = 0;
  let foundB = 0;
  finds.forEach(([a, b], seat) => {
    if (a) { points[seat]! += MOON_WEIGHTS[a - 1]!; foundA++; }
    if (b) { points[seat]! += MOON_WEIGHTS[b - 1]!; foundB++; }
  });
  return { ...split(points, wolfA, wolfB, foundA, foundB), points, wolfA, wolfB };
}

const rep = <T,>(n: number, v: T): T[] => new Array<T>(n).fill(v);

export function Pays() {
  const fee = (POT * HOUSE_BPS) / 10_000n;
  const rest = POT - fee;
  const vPot = (rest * VILLAGER_SHARE_PCT) / 100n;
  const wPot = rest - vPot;

  // Worked examples. Not a record of real games: each is computed by the same function the
  // contract mirrors, from the finds listed beside it.
  const mixed = useMemo(
    () =>
      scenario([
        ...rep(3, [1, 2] as const), // found wolf A on Moon 1 and wolf B on Moon 2
        ...rep(2, [1, 0] as const), // found wolf A on Moon 1 only
        ...rep(4, [0, 3] as const), // found wolf B on Moon 3 only
        ...rep(4, [0, 0] as const), // never found either
      ]),
    [],
  );
  const sharp = useMemo(() => scenario(rep(VILLAGERS, [1, 2] as const)), []);
  const slip = useMemo(() => scenario(rep(VILLAGERS, [0, 0] as const)), []);

  const v5 = mixed.payouts[0]!;
  const v3 = mixed.payouts[3]!;
  const v1 = mixed.payouts[5]!;

  return (
    <section className="g-view">
      <header className="g-view-head">
        <p className="g-eyebrow">The money</p>
        <h1>How it pays</h1>
        <p className="g-lede">
          {SEATS} seats at {formatCusdt(STAKE)} cUSDT make a {formatCusdt(POT)} cUSDT pot. The contract pays it out the moment
          the game settles. Nobody holds it in between.
        </p>
      </header>

      <article className="g-card g-split">
        <h2>Where {formatCusdt(POT)} cUSDT goes</h2>
        <div className="g-bar-split" role="img" aria-label={`House ${formatCusdt(fee)}, villagers ${formatCusdt(vPot)}, wolves ${formatCusdt(wPot)} cUSDT`}>
          <span className="house" style={{ flexGrow: Number(fee) }} />
          <span className="vill" style={{ flexGrow: Number(vPot) }} />
          <span className="wolf" style={{ flexGrow: Number(wPot) }} />
        </div>
        <dl className="g-legend">
          <div><dt><i className="vill" />Villagers</dt><dd><span className="num">{formatCusdt(vPot)}</span> cUSDT · {pct(vPot, POT)}</dd><dd className="g-muted">{VILLAGER_SHARE_PCT.toString()}% of what's left after the house, shared by points.</dd></div>
          <div><dt><i className="wolf" />Wolves</dt><dd><span className="num">{formatCusdt(wPot)}</span> cUSDT · {pct(wPot, POT)}</dd><dd className="g-muted">The other {(100n - VILLAGER_SHARE_PCT).toString()}%, shared by how many villagers each wolf fooled.</dd></div>
          <div><dt><i className="house" />House</dt><dd><span className="num">{formatCusdt(fee)}</span> cUSDT · {pct(fee, POT)}</dd><dd className="g-muted">Plus any rounding dust below 0.000001 cUSDT.</dd></div>
        </dl>
      </article>

      <div className="g-grid">
        <article className="g-card">
          <h2>Points</h2>
          <p>Each Moon you accuse one seat. Hitting a wolf scores, and the earlier you find it the more it's worth.</p>
          <table className="g-table">
            <thead><tr><th>Wolf found on</th><th className="r">Points</th></tr></thead>
            <tbody>
              {MOON_WEIGHTS.map((w, i) => (
                <tr key={i}><td>Moon {i + 1}</td><td className="r num">{w}</td></tr>
              ))}
            </tbody>
          </table>
          <p className="g-muted">The most one villager can score is {MOON_WEIGHTS[0] + MOON_WEIGHTS[1]}: one wolf on Moon 1, the other on Moon 2.</p>
        </article>

        <article className="g-card">
          <h2>The edge cases</h2>
          <ul className="g-rules">
            <li>If no villager scores at all, the villagers' pot goes to the wolves.</li>
            <li>If every villager finds both wolves, the wolves' pot goes to the villagers.</li>
            <li>Every share rounds down to the last unit. The dust goes to the house, never to a player's loss.</li>
            <li>A table that hasn't filled within 24 hours can be cancelled by anyone. Every stake comes back.</li>
            <li>A game not settled within 24 hours of the last Moon can be aborted by anyone. Every stake comes back.</li>
          </ul>
        </article>
      </div>

      <article className="g-card">
        <h2>Three endings, worked through</h2>
        <p className="g-muted">Examples, not real games: each line is computed by the same code the contract mirrors, to the last 0.000001 cUSDT.</p>
        <table className="g-table g-ends">
          <thead>
            <tr><th>Ending</th><th>Who</th><th className="r">Each gets</th><th className="r">On a {formatCusdt(STAKE)} stake</th></tr>
          </thead>
          <tbody>
            <End title="The wolves slip through" note="No villager ever finds a wolf." rows={[["Each wolf", slip.payouts[slip.wolfA]!], ["Each villager", slip.payouts[0]!]]} />
            <End
              title="A sharp village"
              note={`All ${VILLAGERS} villagers find one wolf on Moon 1 and the other on Moon 2.`}
              rows={[["Each villager", sharp.payouts[0]!], ["Each wolf", sharp.payouts[sharp.wolfA]!]]}
            />
            <End
              title="A split night"
              note="3 villagers find both wolves, 2 find one early, 4 find one on Moon 3, 4 find none."
              rows={[
                ["5-point villager", v5],
                ["3-point villager", v3],
                ["1-point villager", v1],
                ["Villager with 0", 0n],
                [`Wolf A (fooled ${mixed.fooledA})`, mixed.payouts[mixed.wolfA]!],
                [`Wolf B (fooled ${mixed.fooledB})`, mixed.payouts[mixed.wolfB]!],
              ]}
            />
          </tbody>
        </table>
      </article>
    </section>
  );
}

function End({ title, note, rows }: { title: string; note: string; rows: [string, bigint][] }) {
  return (
    <>
      {rows.map(([who, amount], i) => (
        <tr key={who} className={i === 0 ? "first" : ""}>
          {i === 0 && (
            <td rowSpan={rows.length} className="g-end-name">
              <strong>{title}</strong>
              <span className="g-muted">{note}</span>
            </td>
          )}
          <td>{who}</td>
          <td className="r num">{formatCusdt(amount)}</td>
          <td className={`r num ${amount > STAKE ? "up" : amount < STAKE ? "down" : ""}`}>
            {amount >= STAKE ? "+" : "−"}
            {formatCusdt(amount >= STAKE ? amount - STAKE : STAKE - amount)}
          </td>
        </tr>
      ))}
    </>
  );
}

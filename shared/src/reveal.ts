// The reveal: what a finished Night looked like once the KMS has opened it, and the arithmetic that
// turns the picks into points. The contract scores each accusation under encryption (HowlNight
// `_score`); `score` below is the same rule in the clear, so a browser can take the decrypted picks,
// score them itself, and check the result against the points the KMS opened and the payouts the
// contract wrote. Nothing here decides anything: the chain already has.
import { MOONS, SEATS } from "./rules.ts";

/** What `GET /tables/:id/reveal` answers. */
export type RevealReply =
  /** The Moons haven't all set, or they have and nobody has called `beginReveal` yet. */
  | { status: "waiting"; phase: string }
  /** Zama's KMS is opening the table's picks and points. Ask again in a few seconds. */
  | { status: "opening" }
  | { status: "open"; reveal: Reveal; txs: RevealTx[] };

export interface Reveal {
  table: number;
  /** The two wolves' seats, 0-based. */
  wolves: [number, number];
  /** How many villagers found wolf A, and wolf B. Zero when nobody sealed anything. */
  found: [number, number];
  /** Each seat's points as the KMS opened them. A seat that never sealed has none on chain: 0. */
  points: number[];
  /** `picks[seat][moon - 1]`: the seat it accused (0-based), or null for a Moon it didn't seal. A
   *  value outside the table is kept as it is; it simply never matched a wolf. */
  picks: (number | null)[][];
  /** The block the handles were read at, and the KMS's signatures over what it opened: the same
   *  proof `settle` hands the contract, which checks every signature before it pays a unit. */
  block: string;
  proof: { list: `0x${string}`; picks: `0x${string}` | null };
  openedAt: number;
}

/** A transaction that moved this table to its end. Only the ones Howl's keeper sent are known here;
 *  anyone may send them, and one sent by someone else is on the contract's Etherscan page. */
export interface RevealTx {
  kind: "beginReveal" | "settle" | "pay";
  /** For a pay batch, the seats it covered: "0-5" is seats 1 to 5. */
  arg: string;
  txHash: `0x${string}`;
}

/** One accusation, scored. */
export interface Find {
  moon: number;
  /** The seat accused, 0-based, or null for a Moon not sealed. */
  target: number | null;
  /** Which wolf this pick found for the first time, if any. */
  found: "A" | "B" | null;
  points: number;
}

export interface Scored {
  /** `finds[seat][moon - 1]`. */
  finds: Find[][];
  points: number[];
  found: [number, number];
}

/** A Moon's weight: 3 for Moon 1, 2 for Moon 2, 1 for Moon 3. `MOONS + 1 - moon` on chain. */
export const weightOf = (moon: number): number => MOONS + 1 - moon;

/**
 * HowlNight `_score`, in the clear. A villager scores the Moon's weight the first time they name
 * each wolf; naming the same wolf again scores nothing; a wolf never scores. Seats in `wolves` are
 * the wolves; every other seat holds a villager's card.
 */
export function score(picks: readonly (readonly (number | null)[])[], wolves: readonly [number, number]): Scored {
  const [a, b] = wolves;
  const finds: Find[][] = [];
  const points = new Array<number>(SEATS).fill(0);
  let foundA = 0;
  let foundB = 0;
  for (let seat = 0; seat < SEATS; seat++) {
    const villager = seat !== a && seat !== b;
    let hasA = false;
    let hasB = false;
    const row: Find[] = [];
    for (let m = 1; m <= MOONS; m++) {
      const target = picks[seat]?.[m - 1] ?? null;
      let found: Find["found"] = null;
      if (villager && target !== null) {
        if (target === a && !hasA) found = "A";
        else if (target === b && !hasB) found = "B";
      }
      const pts = found ? weightOf(m) : 0;
      if (found === "A") {
        hasA = true;
        foundA++;
      } else if (found === "B") {
        hasB = true;
        foundB++;
      }
      points[seat]! += pts;
      row.push({ moon: m, target, found, points: pts });
    }
    finds.push(row);
  }
  return { finds, points, found: [foundA, foundB] };
}

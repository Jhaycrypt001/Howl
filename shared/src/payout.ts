// How the pot is split, mirrored line for line in contracts/contracts/HowlPayout.sol.
// The contract test runs every endgame in fixtures/payouts.json through both and demands the
// same numbers to the last unit (0.000001 cUSDT). The UI uses this for "what you'd win", and
// /proof uses it to recompute every settled game.
import { HOUSE_BPS, POT, SEATS, VILLAGER_SHARE_PCT, VILLAGERS } from "./rules.ts";

export interface Split {
  /** cUSDT base units owed to each seat. */
  payouts: bigint[];
  /** The house's 10% fee plus every unit of rounding dust. */
  house: bigint;
  /** Breakdown, for the "How it pays" panel and /proof. */
  fee: bigint;
  dust: bigint;
  villagerPot: bigint;
  wolfPot: bigint;
  totalPoints: number;
  fooledA: number;
  fooledB: number;
}

/**
 * - The house takes 10% of the 150 cUSDT pot.
 * - Villagers share 75% of the rest in proportion to their points.
 * - Wolves share 25% of the rest in proportion to how many villagers each one fooled
 *   (a villager "fooled" by a wolf is one who never found that wolf).
 * - If villagers scored no points at all, the villager pot goes to the wolves.
 * - If every villager found both wolves, the wolf pot goes to the villagers.
 *   (Both can't happen at once: finding a wolf always scores.)
 * - Every share rounds down; the dust goes to the house.
 */
export function split(points: readonly number[], wolfA: number, wolfB: number, foundA: number, foundB: number): Split {
  if (points.length !== SEATS) throw new Error(`need points for ${SEATS} seats, got ${points.length}`);

  const fee = (POT * HOUSE_BPS) / 10_000n;
  const rest = POT - fee;
  let villagerPot = (rest * VILLAGER_SHARE_PCT) / 100n;
  let wolfPot = rest - villagerPot;

  // Wolves never score, whatever the input says.
  const pts = points.map((p, seat) => (seat === wolfA || seat === wolfB ? 0 : p));
  const totalPoints = pts.reduce((a, b) => a + b, 0);
  const fooledA = VILLAGERS - Math.min(foundA, VILLAGERS);
  const fooledB = VILLAGERS - Math.min(foundB, VILLAGERS);
  const totalFooled = fooledA + fooledB;

  if (totalPoints === 0) {
    wolfPot += villagerPot;
    villagerPot = 0n;
  }
  if (totalFooled === 0) {
    villagerPot += wolfPot;
    wolfPot = 0n;
  }

  const payouts = new Array<bigint>(SEATS).fill(0n);
  for (let seat = 0; seat < SEATS; seat++) {
    const p = pts[seat] ?? 0;
    if (p > 0) payouts[seat] = (villagerPot * BigInt(p)) / BigInt(totalPoints);
  }
  if (totalFooled > 0) {
    payouts[wolfA] = (wolfPot * BigInt(fooledA)) / BigInt(totalFooled);
    payouts[wolfB] = (wolfPot * BigInt(fooledB)) / BigInt(totalFooled);
  }

  const paid = payouts.reduce((a, b) => a + b, 0n);
  const house = POT - paid;
  return { payouts, house, fee, dust: house - fee, villagerPot, wolfPot, totalPoints, fooledA, fooledB };
}

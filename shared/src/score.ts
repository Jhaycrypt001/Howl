// Scoring a finished game in plaintext. Howl.sol does the same scoring on encrypted data during the
// game; after the reveal, /proof runs this on the revealed accusations and shows the two agree.
import { MOON_WEIGHTS, MOONS, SEATS } from "./rules.ts";

/** One seat's accusations for Moons 1-3: a seat number, or null if they didn't seal that moon. */
export type Picks = readonly (number | null)[];

export interface Tally {
  /** Points per seat. Wolves always have 0. */
  points: number[];
  /** How many villagers found wolf A (the first wolf drawn) and wolf B. */
  foundA: number;
  foundB: number;
}

/**
 * Rules, exactly as the contract applies them:
 * - Only villagers score. A wolf's accusation never scores.
 * - A villager scores a wolf the first time they name it: 3 on Moon 1, 2 on Moon 2, 1 on Moon 3.
 * - Naming a wolf you already found scores 0.
 * - Anything else (a villager, yourself, an empty seat number, no seal) scores 0.
 */
export function tally(wolfA: number, wolfB: number, picks: readonly Picks[]): Tally {
  if (picks.length !== SEATS) throw new Error(`need picks for ${SEATS} seats, got ${picks.length}`);
  const points = new Array<number>(SEATS).fill(0);
  let foundA = 0;
  let foundB = 0;
  for (let seat = 0; seat < SEATS; seat++) {
    if (seat === wolfA || seat === wolfB) continue;
    let hasA = false;
    let hasB = false;
    for (let moon = 0; moon < MOONS; moon++) {
      const pick = picks[seat][moon] ?? null;
      if (pick === wolfA && !hasA) {
        hasA = true;
        foundA++;
        points[seat] += MOON_WEIGHTS[moon];
      } else if (pick === wolfB && !hasB) {
        hasB = true;
        foundB++;
        points[seat] += MOON_WEIGHTS[moon];
      }
    }
  }
  return { points, foundA, foundB };
}

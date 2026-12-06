// Writes fixtures/payouts.json: endgames that HowlPayout.sol must pay exactly as payout.ts does.
//   npm run fixtures -w shared
// The file is committed. The contract test reads it; re-run this only when the rules change.
import { writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { split } from "../src/payout.ts";
import { HOUSE_BPS, MOONS, POT, SEATS, STAKE, VILLAGER_SHARE_PCT } from "../src/rules.ts";
import { tally, type Picks } from "../src/score.ts";

interface Endgame {
  name: string;
  wolfA: number;
  wolfB: number;
  picks: (number | null)[][];
}

// A small seeded PRNG (mulberry32) so the file is identical on every run.
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const none = (): (number | null)[][] => Array.from({ length: SEATS }, () => [null, null, null]);
const villagers = (a: number, b: number) => [...Array(SEATS).keys()].filter((s) => s !== a && s !== b);
const otherVillager = (a: number, b: number, me: number) => villagers(a, b).find((s) => s !== me)!;

function handmade(): Endgame[] {
  const games: Endgame[] = [];
  const add = (name: string, wolfA: number, wolfB: number, fill: (p: (number | null)[][], v: number[]) => void) => {
    const picks = none();
    fill(picks, villagers(wolfA, wolfB));
    games.push({ name, wolfA, wolfB, picks });
  };

  // The worked example in the concept PDF: 15 villager points, wolves fooled 10 and 9.
  add("pdf example: 15 points, wolves fooled 10 and 9", 3, 9, (p, v) => {
    p[v[0]] = [3, 9, null]; // A on Moon 1, B on Moon 2: 3 + 2
    p[v[1]] = [9, null, null]; // B on Moon 1: 3
    p[v[2]] = [v[5], 3, 9]; // a villager, then A on Moon 2, B on Moon 3: 2 + 1 (like @cryptokemi)
    p[v[3]] = [null, 9, null]; // B on Moon 2: 2
    p[v[4]] = [null, 3, null]; // A on Moon 2: 2
  });
  add("nobody finds a wolf: the wolves take the villager pot", 0, 1, (p, v) => {
    for (const s of v) p[s] = [otherVillager(0, 1, s), otherVillager(0, 1, s), s];
  });
  add("nobody seals anything", 6, 11, () => {});
  add("every villager finds both wolves on Moons 1 and 2: the villagers take the wolf pot", 2, 7, (p, v) => {
    for (const s of v) p[s] = [2, 7, null];
  });
  add("every villager finds both wolves on Moons 2 and 3", 12, 4, (p, v) => {
    for (const s of v) p[s] = [null, 4, 12];
  });
  add("one hero finds both wolves on Moons 1 and 2", 5, 10, (p, v) => {
    p[v[0]] = [5, 10, 5];
    for (const s of v.slice(1)) p[s] = [v[0], null, null];
  });
  add("one villager finds one wolf on Moon 3 and takes the whole villager pot", 8, 13, (p, v) => {
    p[v[6]] = [null, null, 13];
  });
  add("naming the same wolf three times scores once", 1, 14, (p, v) => {
    p[v[0]] = [1, 1, 1];
    p[v[1]] = [null, 14, 14];
  });
  add("wolves name each other and themselves: still nothing", 4, 9, (p, v) => {
    p[4] = [9, 4, 9];
    p[9] = [4, 9, 4];
    p[v[0]] = [9, null, null];
  });
  add("villagers naming themselves score nothing; one finds wolf B", 0, 14, (p, v) => {
    for (const s of v) p[s] = [s, s, s];
    p[v[12]] = [v[12], 14, null]; // except one, who finds wolf B on Moon 2
  });
  add("every villager finds wolf A on Moon 1, nobody finds B: B takes the whole wolf pot", 3, 6, (p, v) => {
    for (const s of v) p[s] = [3, null, null];
  });
  add("every villager finds wolf A, one finds B: B fooled 12, A fooled 0", 10, 2, (p, v) => {
    for (const s of v) p[s] = [10, null, null];
    p[v[0]] = [10, 2, null];
  });
  add("twelve find both wolves, one finds neither", 7, 8, (p, v) => {
    for (const s of v.slice(1)) p[s] = [7, 8, null];
  });
  add("three points against two plus two: rounding dust goes to the house", 11, 12, (p, v) => {
    p[v[0]] = [11, null, null];
    p[v[1]] = [null, 12, null];
    p[v[2]] = [null, 11, null];
  });
  add("seven villagers find one wolf each on Moon 3", 0, 7, (p, v) => {
    for (const s of v.slice(0, 7)) p[s] = [null, null, s % 2 ? 0 : 7];
  });
  add("wolves on the last two seats", 13, 14, (p, v) => {
    p[v[0]] = [14, 13, null];
    p[v[5]] = [null, 13, null];
  });
  add("wolves on the first two seats, late finds only", 0, 1, (p, v) => {
    for (const s of v.slice(0, 4)) p[s] = [null, null, 1];
  });
  add("picks outside the table score nothing", 2, 3, (p, v) => {
    p[v[0]] = [15, 200, 255];
    p[v[1]] = [2, 255, null];
  });
  add("everyone finds both wolves on Moon 1 and Moon 3, wolves seal at their partner", 5, 6, (p, v) => {
    for (const s of v) p[s] = [5, null, 6];
    p[5] = [6, 6, 6];
    p[6] = [5, 5, 5];
  });
  return games;
}

function randomGames(count: number): Endgame[] {
  const r = rng(0x480_0482);
  const skills = [0, 0.1, 0.25, 0.5, 0.75, 0.9, 1];
  const games: Endgame[] = [];
  for (let g = 0; g < count; g++) {
    const wolfA = Math.floor(r() * SEATS);
    const wolfB = (wolfA + 1 + Math.floor(r() * (SEATS - 1))) % SEATS;
    const skill = skills[g % skills.length];
    const skip = r() * 0.3;
    const picks = none();
    for (let s = 0; s < SEATS; s++) {
      for (let m = 0; m < MOONS; m++) {
        if (r() < skip) continue;
        picks[s][m] = r() < skill ? (r() < 0.5 ? wolfA : wolfB) : Math.floor(r() * SEATS);
      }
    }
    games.push({ name: `random game ${g + 1} (skill ${skill})`, wolfA, wolfB, picks });
  }
  return games;
}

const endgames = [...handmade(), ...randomGames(25)].map((g) => {
  const t = tally(g.wolfA, g.wolfB, g.picks as Picks[]);
  const s = split(t.points, g.wolfA, g.wolfB, t.foundA, t.foundB);
  const total = s.payouts.reduce((a, b) => a + b, 0n) + s.house;
  if (total !== POT) throw new Error(`${g.name}: payouts + house = ${total}, not ${POT}`);
  return {
    name: g.name,
    wolfA: g.wolfA,
    wolfB: g.wolfB,
    picks: g.picks,
    points: t.points,
    foundA: t.foundA,
    foundB: t.foundB,
    payouts: s.payouts.map(String),
    house: String(s.house),
  };
});

const pdf = endgames[0];
const pdfPoints = pdf.points.reduce((a, b) => a + b, 0);
if (pdfPoints !== 15 || pdf.foundA + pdf.foundB !== 7) {
  throw new Error(`the PDF example drifted: ${pdfPoints} points, ${pdf.foundA + pdf.foundB} finds`);
}

const out = join(dirname(fileURLToPath(import.meta.url)), "..", "fixtures", "payouts.json");
mkdirSync(dirname(out), { recursive: true });
const file = {
  about: "Endgames HowlPayout.sol must pay exactly like shared/src/payout.ts. Written by shared/scripts/gen-payouts.ts.",
  rules: {
    seats: SEATS,
    stake: String(STAKE),
    pot: String(POT),
    houseBps: String(HOUSE_BPS),
    villagerSharePct: String(VILLAGER_SHARE_PCT),
  },
  endgames,
};
writeFileSync(out, JSON.stringify(file, null, 1) + "\n");
console.log(`wrote ${endgames.length} endgames to ${out}`);

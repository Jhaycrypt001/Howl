// HowlPayout.sol against shared/src/payout.ts and the fixtures generated from it.
import { expect } from "chai";
import { ethers } from "hardhat";
import fixtures from "../../shared/fixtures/payouts.json";
import { split } from "../../shared/src/payout.ts";
import { HOUSE_BPS, POT, SEATS, UNIT, VILLAGERS } from "../../shared/src/rules.ts";
import { tally } from "../../shared/src/score.ts";
import type { PayoutHarness } from "../types";

type Endgame = (typeof fixtures.endgames)[number];
const FEE = (POT * HOUSE_BPS) / 10_000n;

describe("Payout: HowlPayout pays exactly what shared/src/payout.ts pays", () => {
  let harness: PayoutHarness;

  before(async () => {
    harness = (await ethers.deployContract("PayoutHarness")) as unknown as PayoutHarness;
  });

  const onChain = async (e: Pick<Endgame, "points" | "wolfA" | "wolfB" | "foundA" | "foundB">) => {
    const [payouts, house] = await harness.split(e.points as never, e.wolfA, e.wolfB, e.foundA, e.foundB);
    return { payouts: payouts.map((p) => BigInt(p)), house: BigInt(house) };
  };

  describe("every endgame in shared/fixtures/payouts.json, to the last unit", () => {
    for (const e of fixtures.endgames) {
      it(e.name, async () => {
        // The fixture itself still agrees with today's score.ts and payout.ts...
        const t = tally(e.wolfA, e.wolfB, e.picks);
        expect(t.points).to.deep.equal(e.points);
        expect([t.foundA, t.foundB]).to.deep.equal([e.foundA, e.foundB]);
        const ts = split(e.points, e.wolfA, e.wolfB, e.foundA, e.foundB);
        expect(ts.payouts.map(String)).to.deep.equal(e.payouts);
        expect(String(ts.house)).to.equal(e.house);
        // ...and so does the contract.
        const sol = await onChain(e);
        expect(sol.payouts.map(String)).to.deep.equal(e.payouts);
        expect(String(sol.house)).to.equal(e.house);
      });
    }
  });

  it("the worked example: 15 points, wolves fooled 10 and 9, the house keeps 15 cUSDT and 1 unit of dust", async () => {
    const e = fixtures.endgames.find((x) => x.name.startsWith("pdf example"))!;
    const sol = await onChain(e);
    expect(sol.payouts[0]).to.equal(33_750_000n); // 5 of 15 points of the 101.25 villager pot
    expect(sol.payouts[e.wolfA]).to.equal(17_763_157n); // fooled 10 of 19 of the 33.75 wolf pot
    expect(sol.payouts[e.wolfB]).to.equal(15_986_842n); // fooled 9 of 19
    expect(sol.house).to.equal(FEE + 1n);
    expect(FEE).to.equal(15n * UNIT);
  });

  it("payouts plus the house always add up to the 150 cUSDT pot, and the house never gets less than its 10%", async () => {
    // 300 random endgames, including impossible inputs the contract must still survive.
    let seed = 0x5eed;
    const rnd = (n: number) => {
      seed = (seed * 1_103_515_245 + 12_345) & 0x7fffffff;
      return seed % n;
    };
    for (let i = 0; i < 300; i++) {
      const wolfA = rnd(SEATS);
      const wolfB = (wolfA + 1 + rnd(SEATS - 1)) % SEATS;
      const points = Array.from({ length: SEATS }, () => (rnd(3) === 0 ? 0 : rnd(6)));
      const foundA = rnd(VILLAGERS + 3); // can exceed 13: clamped
      const foundB = rnd(VILLAGERS + 3);
      const sol = await onChain({ points, wolfA, wolfB, foundA, foundB });
      const ts = split(points, wolfA, wolfB, foundA, foundB);
      expect(sol.payouts).to.deep.equal(ts.payouts, `endgame ${i}`);
      expect(sol.house).to.equal(ts.house);
      expect(sol.payouts.reduce((a, b) => a + b, 0n) + sol.house).to.equal(POT);
      expect(sol.house).to.be.gte(FEE);
    }
  });

  it("wolves never score, even if their points arrive non-zero", async () => {
    const points = Array(SEATS).fill(0);
    points[0] = 3;
    points[1] = 5; // a wolf: must be ignored
    const sol = await onChain({ points, wolfA: 1, wolfB: 2, foundA: 1, foundB: 0 });
    expect(sol.payouts[0]).to.equal(((POT - FEE) * 75n) / 100n); // seat 0 takes the whole villager pot
  });
});

// The night: three moons by the clock, one sealed accusation per seat per moon, scored on encrypted data.
import { FhevmType } from "@fhevm/hardhat-plugin";
import type { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";
import { time } from "@nomicfoundation/hardhat-network-helpers";
import { expect } from "chai";
import { ethers, fhevm } from "hardhat";
import { moonAt, nightEnd } from "../../shared/src/clock.ts";
import { GRACE_SECS, MAX_POINTS, MOON_WEIGHTS, SEATS } from "../../shared/src/rules.ts";
import { events, executionGas, fillTable, getWorld, openTable, seal, sit, toMoon, wolvesOf, type World } from "./world";

/** A seat's points so far, read straight from the mock coprocessor (0 if it never sealed). */
async function points(w: World, table: bigint, s: number): Promise<number> {
  const h = (await w.views.handlesOf(table, s)).points;
  return h === ethers.ZeroHash ? 0 : Number(await fhevm.debugger.decryptEuint(FhevmType.euint8, h));
}

/** Seals in a block stamped exactly `at`. Skips gas estimation, so a refusal is mined (and reported) at that time. */
async function sealAt(w: World, who: HardhatEthersSigner, table: bigint, pick: number, at: number) {
  const enc = await fhevm.createEncryptedInput(w.howlAddr, who.address).add8(pick).encrypt();
  await time.setNextBlockTimestamp(at);
  return w.howl.connect(who).seal(table, enc.handles[0], enc.inputProof, { gasLimit: 3_000_000 });
}

async function dealtTable(w: World, moonSecs = 600) {
  const table = await openTable(w, { moonSecs });
  const filled = await fillTable(w, table);
  const info = await w.views.tableInfo(table);
  const [a, b] = await wolvesOf(w, table);
  const villagers = [...Array(SEATS).keys()].filter((s) => s !== a && s !== b);
  return { ...filled, dealtAt: Number(info.dealtAt), moonSecs, wolfA: a, wolfB: b, villagers };
}

describe("The night", () => {
  let w: World;
  before(async () => {
    w = await getWorld();
  });

  describe("moons run by the clock", () => {
    it("Moon 1 rises exactly 60 seconds after the deal; a seal before then is refused", async () => {
      const g = await dealtTable(w, 90);
      const rise = g.dealtAt + GRACE_SECS;
      await expect(sealAt(w, g.seats[0], g.table, 1, rise - 1)).to.be.revertedWithCustomError(w.howl, "MoonNotRisen");
      await expect(sealAt(w, g.seats[0], g.table, 1, rise)).to.emit(w.howl, "Sealed").withArgs(g.table, 0, 1);
    });

    it("each moon hands over to the next on the second, and Moon 3 setting ends the night", async () => {
      const g = await dealtTable(w, 90);
      const start = (m: number) => g.dealtAt + GRACE_SECS + (m - 1) * g.moonSecs;
      const end = nightEnd(g.dealtAt, g.moonSecs);
      const [p0, p1, p2, p3, p4] = g.seats;
      await expect(sealAt(w, p0, g.table, 1, start(2) - 1)).to.emit(w.howl, "Sealed").withArgs(g.table, 0, 1);
      await expect(sealAt(w, p1, g.table, 1, start(2))).to.emit(w.howl, "Sealed").withArgs(g.table, 1, 2);
      await expect(sealAt(w, p2, g.table, 1, start(3) - 1)).to.emit(w.howl, "Sealed").withArgs(g.table, 2, 2);
      await expect(sealAt(w, p3, g.table, 1, start(3))).to.emit(w.howl, "Sealed").withArgs(g.table, 3, 3);
      await expect(sealAt(w, p4, g.table, 1, end - 1)).to.emit(w.howl, "Sealed").withArgs(g.table, 4, 3);
      await expect(sealAt(w, g.seats[5], g.table, 1, end)).to.be.revertedWithCustomError(w.howl, "NightIsOver");
    });

    it("the moon Howl reports matches shared/src/clock.ts at every stage of the night", async () => {
      const g = await dealtTable(w, 90);
      expect((await w.views.tableInfo(g.table)).nightEnd).to.equal(BigInt(nightEnd(g.dealtAt, g.moonSecs)));
      // Sample well inside each stage (a view call's clock may run a second or two ahead of the last block).
      for (const offset of [5, 30, GRACE_SECS + 30, GRACE_SECS + 120, GRACE_SECS + 200, GRACE_SECS + 300, 3_600]) {
        await time.increaseTo(g.dealtAt + offset);
        const now = await time.latest();
        const ts = moonAt(g.dealtAt, g.moonSecs, now);
        const info = await w.views.tableInfo(g.table);
        expect(Number(info.moon), `${offset}s after the deal`).to.equal(ts.moon);
      }
    });
  });

  describe("sealing", () => {
    it("each seat seals at most once per moon, and may seal again when the next moon rises", async () => {
      const g = await dealtTable(w);
      const p = g.seats[3];
      for (const moon of [1, 2, 3]) {
        await toMoon(w, g.table, moon, 10);
        await (await seal(w, p, g.table, 0)).wait();
        await expect(seal(w, p, g.table, 1)).to.be.revertedWithCustomError(w.howl, "AlreadySealedThisMoon");
      }
      expect((await w.views.seatsOf(g.table))[3].sealedMask).to.equal(0b111n);
      expect((await w.views.seatsOf(g.table))[4].sealedMask).to.equal(0n);
    });

    it("only a seated player can seal, and only while the night is on", async () => {
      const g = await dealtTable(w);
      await toMoon(w, g.table, 1, 10);
      await expect(seal(w, w.outsider, g.table, 0)).to.be.revertedWithCustomError(w.howl, "NotSeated");
      // A table still filling has no night yet.
      const filling = await openTable(w);
      await sit(w, w.players[0], filling);
      await expect(seal(w, w.players[0], filling, 0)).to.be.revertedWithCustomError(w.howl, "NotInPlay");
      await expect(seal(w, w.players[0], (await w.howl.tableCount()) + 1n, 0)).to.be.revertedWithCustomError(
        w.howl,
        "NoSuchTable",
      );
    });

    it("no event says who was accused: Sealed carries only the seat that sealed and the moon", async () => {
      const g = await dealtTable(w);
      await toMoon(w, g.table, 1, 10);
      const r = (await (await seal(w, g.seats[g.villagers[0]], g.table, g.wolfA)).wait())!;
      const logs = r.logs.filter((l) => l.address.toLowerCase() === w.howlAddr.toLowerCase());
      expect(logs).to.have.length(1);
      const ev = events(w, r, "Sealed")[0];
      expect(ev.args.toObject()).to.deep.equal({ table: g.table, seat: BigInt(g.villagers[0]), moon: 1n });
    });
  });

  describe("scoring, on encrypted data", () => {
    it("a villager's first find of a wolf scores 3, 2 or 1 by moon; naming a wolf already found scores 0", async () => {
      const g = await dealtTable(w);
      const { wolfA: a, wolfB: b } = g;
      const [v0, v1, v2, v3, v4] = g.villagers;
      // Each villager's three accusations, and the points they should hold after each moon.
      const script: [number, number[], number[]][] = [
        [v0, [a, a, b], [3, 3, 4]], //   A on moon 1 (3); A again (0); B on moon 3 (1)
        [v1, [v0, b, a], [0, 2, 3]], //  a miss; B on moon 2 (2); A on moon 3 (1)
        [v2, [b, a, a], [3, 5, 5]], //   both wolves by moon 2: the most anyone can score
        [v3, [99, 99, 99], [0, 0, 0]], // not a seat at all
        [v4, [v4, v4, v4], [0, 0, 0]], // accuses themself
      ];
      for (let m = 0; m < 3; m++) {
        await toMoon(w, g.table, m + 1, 10);
        for (const [s, picks] of script) await (await seal(w, g.seats[s], g.table, picks[m])).wait();
        for (const [s, , pts] of script) expect(await points(w, g.table, s), `seat ${s} after moon ${m + 1}`).to.equal(pts[m]);
      }
      expect(await points(w, g.table, v2)).to.equal(MAX_POINTS);
      expect(MOON_WEIGHTS[0] + MOON_WEIGHTS[1]).to.equal(MAX_POINTS);
    });

    it("a wolf's seal never scores: not for naming its partner, a villager, or anyone", async () => {
      const g = await dealtTable(w);
      const { wolfA: a, wolfB: b } = g;
      const picks: [number, number[]][] = [
        [a, [b, g.villagers[0], a]],
        [b, [a, b, g.villagers[1]]],
      ];
      for (let m = 0; m < 3; m++) {
        await toMoon(w, g.table, m + 1, 10);
        for (const [s, p] of picks) await (await seal(w, g.seats[s], g.table, p[m])).wait();
      }
      expect(await points(w, g.table, a)).to.equal(0);
      expect(await points(w, g.table, b)).to.equal(0);
    });

    it("a table's very first seal costs the same whoever makes it: a wolf, or a villager finding a wolf", async () => {
      // It's slightly cheaper than later seals (both found-counts still share the deal's one zero
      // handle, so the second ACL lookup is warm), but that only marks it as the first seal, which
      // the order of Sealed events already shows. It says nothing about who is a wolf or who was named.
      const g1 = await dealtTable(w);
      const g2 = await dealtTable(w);
      await toMoon(w, g1.table, 1, 10);
      await toMoon(w, g2.table, 1, 10);
      const byWolf = await executionGas((await (await seal(w, g1.seats[g1.wolfA], g1.table, g1.wolfB)).wait())!);
      const byFinder = await executionGas((await (await seal(w, g2.seats[g2.villagers[0]], g2.table, g2.wolfA)).wait())!);
      expect(byFinder).to.equal(byWolf);
    });

    it("every later Moon 1 seal costs the same gas, whoever seals and whoever they name, so gas gives nothing away", async () => {
      const g = await dealtTable(w);
      const { wolfA: a, wolfB: b, villagers: v } = g;
      await toMoon(w, g.table, 1, 10);
      await (await seal(w, g.seats[v[6]], g.table, v[7])).wait(); // the table's first seal (see above)
      const cases: [string, number, number][] = [
        ["wolf names partner", a, b],
        ["wolf names villager", b, v[0]],
        ["villager finds wolf A", v[0], a],
        ["villager finds wolf B", v[1], b],
        ["villager misses", v[2], v[3]],
        ["villager names nobody (99)", v[3], 99],
        ["villager names self", v[4], v[4]],
        ["seat 0", 0, a],
        ["seat 14", 14, b],
      ];
      const seen = new Set<number>();
      const gas: [string, bigint][] = [];
      for (const [label, s, pick] of cases) {
        if (seen.has(s)) continue; // a seat seals once per moon
        seen.add(s);
        const r = (await (await seal(w, g.seats[s], g.table, pick)).wait())!;
        gas.push([label, await executionGas(r)]);
      }
      const r = (await (await seal(w, g.seats[v[5]], g.table, a)).wait())!;
      const hcu = fhevm.computeTransactionHCU(r);
      console.log(`      seal: ${r.gasUsed} gas (${gas[0][1]} execution), ${hcu.globalHCU} HCU, depth ${hcu.maxHCUDepth}`);
      for (const [label, g2] of gas) expect(g2, label).to.equal(gas[0][1]);

      // Moon 2: the same, with a repeat find and a fresh find among them.
      await toMoon(w, g.table, 2, 10);
      const moon2: bigint[] = [];
      for (const [s, pick] of [
        [a, b],
        [v[0], a], // repeat find
        [v[1], a], // fresh find
        [v[2], 99],
      ]) {
        moon2.push(await executionGas((await (await seal(w, g.seats[s], g.table, pick)).wait())!));
      }
      for (const x of moon2) expect(x).to.equal(moon2[0]);
    });
  });

  describe("who can read what", () => {
    it("a player can read back their own accusation, and nobody else can; nobody can read points before the reveal", async () => {
      const g = await dealtTable(w);
      await toMoon(w, g.table, 1, 10);
      const [s, t] = g.villagers;
      await (await seal(w, g.seats[s], g.table, g.wolfB)).wait();
      const h = await w.views.handlesOf(g.table, s);
      expect(await fhevm.userDecryptEuint(FhevmType.euint8, h.picks[0], w.howlAddr, g.seats[s])).to.equal(BigInt(g.wolfB));
      await expect(fhevm.userDecryptEuint(FhevmType.euint8, h.picks[0], w.howlAddr, g.seats[t])).to.be.rejected;
      await expect(fhevm.userDecryptEuint(FhevmType.euint8, h.picks[0], w.howlAddr, g.seats[g.wolfB])).to.be.rejected;
      await expect(fhevm.userDecryptEuint(FhevmType.euint8, h.points, w.howlAddr, g.seats[s])).to.be.rejected;
      await expect(fhevm.publicDecrypt([h.points])).to.be.rejected;
      await expect(fhevm.publicDecrypt([h.picks[0]])).to.be.rejected;
    });
  });
});

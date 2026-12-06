// The deal: two distinct wolves who know each other, 13 villagers, each card readable only by its owner.
import { FhevmType } from "@fhevm/hardhat-plugin";
import { expect } from "chai";
import { ethers, fhevm } from "hardhat";
import { partnerFromCard, SEATS } from "../../shared/src/rules.ts";
import type { DealHarness } from "../types";
import { cards, fillTable, getWorld, openTable, signPass, type World } from "./world";

describe("The deal", () => {
  let w: World;
  before(async () => {
    w = await getWorld();
  });

  it("deals 2 distinct wolves who are told each other's seat, and 13 villagers who are told nothing", async () => {
    const table = await openTable(w);
    const { dealReceipt } = await fillTable(w, table);
    const c = await cards(w, table);
    const wolves = c.map((card, s) => (card > 0 ? s : -1)).filter((s) => s >= 0);
    expect(wolves).to.have.length(2);
    const [a, b] = wolves;
    expect(partnerFromCard(c[a])).to.equal(b);
    expect(partnerFromCard(c[b])).to.equal(a);
    expect(c.filter((card) => card === 0)).to.have.length(13);

    const hcu = fhevm.computeTransactionHCU(dealReceipt);
    console.log(`      deal (in the 15th confirmSeat): ${dealReceipt.gasUsed} gas, ${hcu.globalHCU} HCU, depth ${hcu.maxHCUDepth}`);
    expect(hcu.globalHCU).to.be.below(20_000_000);
    expect(hcu.maxHCUDepth).to.be.below(5_000_000);
  });

  it("each player can read their own card, and nobody else's", async () => {
    const table = await openTable(w);
    const { seats } = await fillTable(w, table);
    const truth = await cards(w, table);
    for (const s of [0, 7, 14]) {
      const { card } = await w.views.handlesOf(table, s);
      expect(await fhevm.userDecryptEuint(FhevmType.euint8, card, w.howlAddr, seats[s])).to.equal(BigInt(truth[s]));
      const neighbour = seats[(s + 1) % SEATS];
      await expect(fhevm.userDecryptEuint(FhevmType.euint8, card, w.howlAddr, neighbour)).to.be.rejected;
      await expect(fhevm.userDecryptEuint(FhevmType.euint8, card, w.howlAddr, w.outsider)).to.be.rejected;
    }
    // Cards are never publicly decryptable, not even after the game.
    const { card } = await w.views.handlesOf(table, 0);
    await expect(fhevm.publicDecrypt([card])).to.be.rejected;
  });

  it("a bot seat's card can be read by nobody, not even the bot", async () => {
    const table = await openTable(w, { botsFill: true });
    const who = [...w.players.slice(0, 13), w.extras[0], w.extras[1]];
    const passes = await Promise.all(
      who.map((p, i) => (i >= 13 ? signPass(w, table, p.address, `bot:${i}`, { isBot: true }) : Promise.resolve(undefined))),
    );
    const { seats } = await fillTable(w, table, who, passes);
    const all = await w.views.seatsOf(table);
    for (const bot of [w.extras[0], w.extras[1]]) {
      const s = seats.indexOf(bot);
      expect(all[s].blind).to.equal(true);
      const { card } = await w.views.handlesOf(table, s);
      await expect(fhevm.userDecryptEuint(FhevmType.euint8, card, w.howlAddr, bot)).to.be.rejected;
    }
    // A human at the same table still reads theirs.
    const human = seats.indexOf(w.players[0]);
    const { card } = await w.views.handlesOf(table, human);
    await fhevm.userDecryptEuint(FhevmType.euint8, card, w.howlAddr, w.players[0]);
  });

  it("over many deals the wolves land on every part of the table, and never on the same seat", async () => {
    const Harness = await ethers.getContractFactory("DealHarness", { libraries: { HowlNight: await w.nightLib.getAddress() } });
    const harness = (await Harness.deploy()) as unknown as DealHarness;
    const players = w.players.map((p) => p.address) as Parameters<DealHarness["deal"]>[0];
    const blind = Array(SEATS).fill(false) as Parameters<DealHarness["deal"]>[1];
    const hits = Array(SEATS).fill(0);
    const DEALS = 30;
    for (let d = 0; d < DEALS; d++) {
      await (await harness.deal(players, blind)).wait();
      const c: number[] = [];
      for (let s = 0; s < SEATS; s++) c.push(Number(await fhevm.debugger.decryptEuint(FhevmType.euint8, await harness.cardOf(s))));
      const wolves = c.map((card, s) => (card > 0 ? s : -1)).filter((s) => s >= 0);
      expect(wolves, `deal ${d}: ${c}`).to.have.length(2);
      expect(c[wolves[0]]).to.equal(wolves[1] + 1);
      expect(c[wolves[1]]).to.equal(wolves[0] + 1);
      for (const s of wolves) hits[s]++;
    }
    console.log(`      wolf seats over ${DEALS} deals: ${hits.join(" ")}`);
    expect(hits.filter((h) => h > 0).length, "wolves should reach most seats").to.be.greaterThan(9);
  });
});

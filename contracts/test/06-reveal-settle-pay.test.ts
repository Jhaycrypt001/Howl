// The end of a game: reveal, settle with the KMS-signed results, and pay every seat what it's owed.
// A full scripted game must pay out exactly what shared/src/score.ts + payout.ts say, to the unit.
import type { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";
import { time } from "@nomicfoundation/hardhat-network-helpers";
import { expect } from "chai";
import type { ContractTransactionReceipt } from "ethers";
import { ethers, fhevm } from "hardhat";
import { nightEnd } from "../../shared/src/clock.ts";
import { split } from "../../shared/src/payout.ts";
import { MOONS, POT, SEATS } from "../../shared/src/rules.ts";
import { tally, type Picks } from "../../shared/src/score.ts";
import {
  balancesOf, events, fillTable, getWorld, howlBalance, openTable, revealAndSettle, seal, toMoon, usdString, wolvesOf, type World,
} from "./world";

const Phase = { Night: 2n, Revealing: 3n, Settled: 4n } as const;

/** The 32-byte words of ABI-encoded static cleartexts. */
function decodeWords(hex: string): bigint[] {
  const n = ethers.dataLength(hex) / 32;
  return [...ethers.AbiCoder.defaultAbiCoder().decode(Array(n).fill("uint256"), hex)] as bigint[];
}
const encodeWords = (vals: bigint[]) => ethers.AbiCoder.defaultAbiCoder().encode(Array(vals.length).fill("uint256"), vals);

async function dealt(w: World, moonSecs = 600) {
  const table = await openTable(w, { moonSecs });
  const filled = await fillTable(w, table);
  const [x, y] = await wolvesOf(w, table);
  const villagers = [...Array(SEATS).keys()].filter((s) => s !== x && s !== y);
  const dealtAt = Number((await w.views.tableInfo(table)).dealtAt);
  return { ...filled, x, y, villagers, dealtAt, moonSecs };
}

/** Plays out `picks` (per seat, per moon; null = no seal) and returns every seal's receipt. */
async function play(w: World, table: bigint, seats: HardhatEthersSigner[], picks: Picks[]) {
  const receipts: ContractTransactionReceipt[] = [];
  for (let m = 0; m < MOONS; m++) {
    await toMoon(w, table, m + 1, 10);
    for (let s = 0; s < SEATS; s++) {
      const p = picks[s][m];
      if (p !== null && p !== undefined) receipts.push((await (await seal(w, seats[s], table, p)).wait())!);
    }
  }
  await toMoon(w, table, MOONS + 1);
  return receipts;
}

const gasOf = (rs: ContractTransactionReceipt[]) => rs.reduce((a, r) => a + r.gasUsed, 0n);

describe("Reveal, settle and pay", () => {
  let w: World;
  before(async () => {
    w = await getWorld();
  });

  it("the reveal can't begin until Moon 3 has set, and only once; nobody can seal once it has", async () => {
    const g = await dealt(w, 90);
    const end = nightEnd(g.dealtAt, g.moonSecs);
    await time.setNextBlockTimestamp(end - 1);
    await expect(w.howl.connect(w.keeper).beginReveal(g.table, { gasLimit: 3_000_000 })).to.be.revertedWithCustomError(
      w.howl,
      "NightNotOver",
    );
    await time.setNextBlockTimestamp(end);
    await expect(w.howl.connect(w.outsider).beginReveal(g.table)).to.emit(w.howl, "RevealBegun").withArgs(g.table);
    expect((await w.views.tableInfo(g.table)).phase).to.equal(Phase.Revealing);
    await expect(w.howl.beginReveal(g.table)).to.be.revertedWithCustomError(w.howl, "NotInPlay");
    await expect(seal(w, g.seats[0], g.table, 1)).to.be.revertedWithCustomError(w.howl, "NotInPlay");
  });

  it("settle needs the reveal to have begun, and works only once", async () => {
    const g = await dealt(w, 90);
    await expect(w.howl.settle(g.table, "0x", "0x")).to.be.revertedWithCustomError(w.howl, "NotRevealing");
    await toMoon(w, g.table, MOONS + 1);
    await (await w.howl.beginReveal(g.table)).wait();
    const pub = await fhevm.publicDecrypt([...(await w.views.revealHandles(g.table))]);
    await (await w.howl.settle(g.table, pub.abiEncodedClearValues, pub.decryptionProof)).wait();
    await expect(w.howl.settle(g.table, pub.abiEncodedClearValues, pub.decryptionProof)).to.be.revertedWithCustomError(
      w.howl,
      "NotRevealing",
    );
  });

  it("a forged result is refused: change one number and the KMS signatures no longer match", async () => {
    const g = await dealt(w, 90);
    await toMoon(w, g.table, 1, 5);
    await (await seal(w, g.seats[g.villagers[0]], g.table, g.x)).wait();
    await toMoon(w, g.table, MOONS + 1);
    await (await w.howl.beginReveal(g.table)).wait();
    const pub = await fhevm.publicDecrypt([...(await w.views.revealHandles(g.table))]);
    const real = decodeWords(pub.abiEncodedClearValues);
    const forgeries = [
      real.map((v, i) => (i === 0 ? (v + 1n) % BigInt(SEATS) : v)), // move wolf A
      real.map((v, i) => (i === real.length - 1 ? 0n : v)), //         wipe the finder's points
      real.map((v, i) => (i === 2 ? v + 1n : v)), //                   one more villager "found" A
    ];
    for (const lie of forgeries) {
      await expect(w.howl.settle(g.table, encodeWords(lie), pub.decryptionProof)).to.be.revertedWithCustomError(
        w.protocol,
        "KMSInvalidSigner",
      );
    }
    await expect(w.howl.settle(g.table, pub.abiEncodedClearValues, pub.decryptionProof)).to.emit(w.howl, "Settled");
  });

  it("a full game settles to exactly what score.ts and payout.ts say, and pays every seat once, in batches", async () => {
    const g = await dealt(w);
    const { x, y } = g;
    const v = g.villagers;
    // Per seat, the accusation on Moons 1-3 (null = didn't seal).
    const script = new Map<number, Picks>([
      [v[0], [x, y, x]], //          both wolves: 3 + 2, then a repeat
      [v[1], [y, y, x]], //          3, repeat, 1
      [v[2], [v[0], x, null]], //    miss, 2
      [v[3], [null, null, y]], //    1
      [v[4], [99, v[5], v[6]]], //   never close
      [v[5], [x, null, null]], //    3, then stops
      [v[7], [v[7], x, y]], //       themself, 2, 1
      [v[8], [y, null, x]], //       3, 1
      [v[9], [v[1], v[2], v[3]]], // all misses
      [v[10], [x, x, x]], //         3, repeat, repeat
      [v[12], [null, y, null]], //   2
      [x, [y, v[0], null]], //       a wolf names its partner, then a villager
      [y, [null, null, v[1]]],
      // v[6] and v[11] never seal
    ]);
    const picks: Picks[] = [...Array(SEATS).keys()].map((s) => script.get(s) ?? [null, null, null]);
    const sealReceipts = await play(w, g.table, g.seats, picks);

    const { begin, settle, pub, handles } = await revealAndSettle(w, g.table);

    // The wolves Howl reveals are the real ones; A is the first drawn, and A's card names B.
    const ev = events(w, settle, "Settled")[0];
    const wolfA = Number(ev.args.wolfA);
    const wolfB = Number(ev.args.wolfB);
    expect([wolfA, wolfB].sort((m, n) => m - n)).to.deep.equal([x, y]);

    // Every accusation is now public, and matches what was sealed.
    for (let s = 0; s < SEATS; s++) {
      const h = await w.views.handlesOf(g.table, s);
      for (let m = 0; m < MOONS; m++) {
        if (picks[s][m] === null) {
          expect(h.picks[m], `seat ${s} moon ${m + 1}`).to.equal(ethers.ZeroHash);
        } else {
          const r = await fhevm.publicDecrypt([h.picks[m]]);
          expect(decodeWords(r.abiEncodedClearValues)[0], `seat ${s} moon ${m + 1}`).to.equal(BigInt(picks[s][m]!));
        }
      }
    }

    // The revealed numbers are exactly the plaintext tally...
    const t = tally(wolfA, wolfB, picks);
    const revealed = decodeWords(pub.abiEncodedClearValues).map(Number);
    const sealers = [...Array(SEATS).keys()].filter((s) => picks[s].some((p) => p !== null));
    expect(handles).to.have.length(4 + sealers.length);
    expect(revealed.slice(0, 4)).to.deep.equal([wolfA, wolfB, t.foundA, t.foundB]);
    expect(revealed.slice(4)).to.deep.equal(sealers.map((s) => t.points[s]));

    // ...and what each seat is owed is exactly the TypeScript split.
    const want = split(t.points, wolfA, wolfB, t.foundA, t.foundB);
    const seats = await w.views.seatsOf(g.table);
    expect(seats.map((s) => s.owed)).to.deep.equal(want.payouts);
    expect(ev.args.house).to.equal(want.house);
    const info = await w.views.tableInfo(g.table);
    expect([info.phase, info.wolfA, info.wolfB, info.house]).to.deep.equal([Phase.Settled, BigInt(wolfA), BigInt(wolfB), want.house]);
    expect(want.payouts.reduce((a, b) => a + b, 0n) + want.house).to.equal(POT);

    // Pay, in three batches, sent by anyone. Each seat's cUSDT goes up by exactly what it's owed.
    const before = await balancesOf(w, g.seats);
    const howlBefore = await howlBalance(w);
    const pays: ContractTransactionReceipt[] = [];
    for (const [from, to] of [[0, 5], [5, 10], [10, 15]]) {
      pays.push((await (await w.howl.connect(w.outsider).pay(g.table, from, to)).wait())!);
    }
    const paid = pays.flatMap((r) => events(w, r, "Paid"));
    expect(paid.map((e) => Number(e.args.seat))).to.deep.equal(want.payouts.flatMap((p, s) => (p > 0n ? [s] : [])));
    for (const e of paid) expect(e.args.amount).to.equal(want.payouts[Number(e.args.seat)]);
    const after = await balancesOf(w, g.seats);
    for (let s = 0; s < SEATS; s++) expect(after[s] - before[s], `seat ${s}`).to.equal(want.payouts[s]);
    expect(howlBefore - (await howlBalance(w))).to.equal(POT - want.house);
    for (const s of await w.views.seatsOf(g.table)) expect(s.paid).to.equal(true);

    // Paying again moves nothing.
    const again = (await (await w.howl.pay(g.table, 0, SEATS)).wait())!;
    expect(events(w, again, "Paid")).to.have.length(0);

    // Gas for the whole game, by transaction type.
    const stakes = gasOf(g.stakeReceipts);
    const confirms = gasOf(g.confirmReceipts);
    const rows: [string, bigint, number][] = [
      ["stake (cUSDT transferAndCall)", stakes, 15],
      ["confirmSeat (15th deals)", confirms, 15],
      ["  of which the dealing confirm", g.dealReceipt.gasUsed, 1],
      ["seal", gasOf(sealReceipts), sealReceipts.length],
      ["beginReveal", begin.gasUsed, 1],
      ["settle", settle.gasUsed, 1],
      ["pay (3 batches of 5)", gasOf(pays), 3],
    ];
    const total = stakes + confirms + gasOf(sealReceipts) + begin.gasUsed + settle.gasUsed + gasOf(pays);
    console.log("      gas for one full game:");
    for (const [label, gas, n] of rows) console.log(`        ${label.padEnd(32)} ${String(gas).padStart(10)}  (${n} tx, ${gas / BigInt(n)} each)`);
    console.log(`        ${"total".padEnd(32)} ${String(total).padStart(10)}`);
    console.log(`      payouts: ${want.payouts.map(usdString).join(" ")} | house ${usdString(want.house)}`);
  });

  it("a game where nobody seals settles on the wolves' seats alone, and the wolves split the pot", async () => {
    const g = await dealt(w, 90);
    await toMoon(w, g.table, MOONS + 1);
    await (await w.howl.beginReveal(g.table)).wait();
    const handles = await w.views.revealHandles(g.table);
    expect(handles).to.have.length(2);
    const pub = await fhevm.publicDecrypt([...handles]);
    const r = (await (await w.howl.settle(g.table, pub.abiEncodedClearValues, pub.decryptionProof)).wait())!;
    const ev = events(w, r, "Settled")[0];
    const want = split(Array(SEATS).fill(0), Number(ev.args.wolfA), Number(ev.args.wolfB), 0, 0);
    const owed = (await w.views.seatsOf(g.table)).map((s) => s.owed);
    expect(owed).to.deep.equal(want.payouts);
    for (let s = 0; s < SEATS; s++) expect(owed[s] > 0n).to.equal(s === g.x || s === g.y);
  });

  it("pay needs a settled, cancelled or aborted table, and a seat range inside 0..14", async () => {
    const filling = await openTable(w);
    await expect(w.howl.pay(filling, 0, SEATS)).to.be.revertedWithCustomError(w.howl, "NothingToPay");
    const g = await dealt(w, 90);
    await expect(w.howl.pay(g.table, 0, SEATS)).to.be.revertedWithCustomError(w.howl, "NothingToPay");
    await toMoon(w, g.table, MOONS + 1);
    await (await w.howl.beginReveal(g.table)).wait();
    await expect(w.howl.pay(g.table, 0, SEATS)).to.be.revertedWithCustomError(w.howl, "NothingToPay");
    const pub = await fhevm.publicDecrypt([...(await w.views.revealHandles(g.table))]);
    await (await w.howl.settle(g.table, pub.abiEncodedClearValues, pub.decryptionProof)).wait();
    await expect(w.howl.pay(g.table, 5, 5)).to.be.revertedWithCustomError(w.howl, "BadSeatRange");
    await expect(w.howl.pay(g.table, 6, 5)).to.be.revertedWithCustomError(w.howl, "BadSeatRange");
    await expect(w.howl.pay(g.table, 0, SEATS + 1)).to.be.revertedWithCustomError(w.howl, "BadSeatRange");
  });
});

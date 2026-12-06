// Opening tables, taking seats with a stake, confirming, refusing and leaving.
import { expect } from "chai";
import { ethers, fhevm } from "hardhat";
import { MAX_MOON_SECS, MIN_MOON_SECS, SEATS, STAKE } from "../../shared/src/rules.ts";
import {
  balanceOf, confirm, cusd, events, fillTable, getWorld, openTable, sit, stake, takeSeat, type World,
} from "./world";

const Phase = { None: 0n, Filling: 1n, Night: 2n } as const;
const SeatState = { Empty: 0n, Pending: 1n, Confirmed: 2n } as const;

describe("Tables", () => {
  let w: World;
  before(async () => {
    w = await getWorld();
  });

  it("anyone can open a table with moons of 1 to 60 minutes", async () => {
    const tx = await w.howl.connect(w.outsider).createTable(ethers.encodeBytes32String("Full moon"), 600, true, true);
    const receipt = (await tx.wait())!;
    const id = events(w, receipt, "TableCreated")[0].args.table as bigint;
    expect(id).to.equal(await w.howl.tableCount());
    const info = await w.views.tableInfo(id);
    expect(ethers.decodeBytes32String(info.name)).to.equal("Full moon");
    expect(info.creator).to.equal(w.outsider.address);
    expect(info.phase).to.equal(Phase.Filling);
    expect(info.moonSecs).to.equal(600n);
    expect(info.verified).to.equal(true);
    expect(info.botsFill).to.equal(true);
    expect(info.taken).to.equal(0n);
    expect(info.dealtAt).to.equal(0n);
    expect(info.moon).to.equal(0n);
    expect(info.nightEnd).to.equal(0n);
    for (const secs of [MIN_MOON_SECS, MAX_MOON_SECS]) {
      await expect(w.howl.createTable(ethers.ZeroHash, secs, false, false)).to.emit(w.howl, "TableCreated");
    }
  });

  it("a moon shorter than 1 minute or longer than 60 is refused", async () => {
    for (const secs of [0, MIN_MOON_SECS - 1, MAX_MOON_SECS + 1]) {
      await expect(w.howl.createTable(ethers.ZeroHash, secs, false, false)).to.be.revertedWithCustomError(
        w.howl,
        "BadMoonLength",
      );
    }
  });

  it("a table number that was never opened is refused, for reads and writes alike", async () => {
    const nope = (await w.howl.tableCount()) + 1n;
    await expect(w.views.tableInfo(nope)).to.be.revertedWithCustomError(w.views, "NoSuchTable");
    await expect(w.views.seatsOf(0)).to.be.revertedWithCustomError(w.views, "NoSuchTable");
    await expect(stake(w, w.players[0], nope)).to.be.revertedWithCustomError(w.howl, "NoSuchTable");
    await expect(w.howl.beginReveal(nope)).to.be.revertedWithCustomError(w.howl, "NoSuchTable");
    await expect(w.howl.cancel(nope)).to.be.revertedWithCustomError(w.howl, "NoSuchTable");
  });

  it("only cUSDT can deliver a stake", async () => {
    const table = await openTable(w);
    const data = ethers.AbiCoder.defaultAbiCoder().encode(
      ["uint256", "tuple(bytes32,bool,uint64,bytes)"],
      [table, [ethers.ZeroHash, false, 0, "0x"]],
    );
    await expect(
      w.howl.connect(w.outsider).onConfidentialTransferReceived(w.outsider.address, w.outsider.address, ethers.ZeroHash, data),
    ).to.be.revertedWithCustomError(w.howl, "OnlyCusdt");
  });

  it("the owner can stop new tables from opening, and tables already open carry on", async () => {
    const open = await openTable(w);
    await expect(w.howl.connect(w.owner).pauseNewTables(true)).to.emit(w.howl, "NewTablesPaused").withArgs(true);
    try {
      await expect(openTable(w)).to.be.revertedWithCustomError(w.howl, "NewTablesArePaused");
      const { seat } = await sit(w, w.players[0], open);
      expect((await w.views.seatsOf(open))[seat].state).to.equal(SeatState.Confirmed);
    } finally {
      await (await w.howl.connect(w.owner).pauseNewTables(false)).wait();
    }
    await openTable(w);
  });
});

describe("Seats", () => {
  let w: World;
  before(async () => {
    w = await getWorld();
  });

  it("a stake of exactly 10 cUSDT takes the lowest free seat as Pending, and a proof that it was 10 confirms it", async () => {
    const table = await openTable(w);
    const [alice] = w.players;
    const before = await balanceOf(w, alice);
    const t = await takeSeat(w, alice, table);
    expect(t.seat).to.equal(0);
    let seat = (await w.views.seatsOf(table))[0];
    expect(seat.player).to.equal(alice.address);
    expect(seat.state).to.equal(SeatState.Pending);
    expect(await balanceOf(w, alice)).to.equal(before - STAKE);
    expect(await w.views.seatOf(table, alice.address)).to.deep.equal([true, 0n]);

    await expect(confirm(w, table, 0, t.stakeCheck)).to.emit(w.howl, "SeatConfirmed").withArgs(table, 0, alice.address);
    seat = (await w.views.seatsOf(table))[0];
    expect(seat.state).to.equal(SeatState.Confirmed);
    const info = await w.views.tableInfo(table);
    expect([info.taken, info.confirmed]).to.deep.equal([1n, 1n]);
  });

  it("anyone can confirm a seat; the proof is what counts, not who sends it", async () => {
    const table = await openTable(w);
    const t = await takeSeat(w, w.players[1], table);
    await expect(confirm(w, table, t.seat, t.stakeCheck, w.outsider)).to.emit(w.howl, "SeatConfirmed");
  });

  it("a short wallet's stake moves nothing, and its seat is refused and freed", async () => {
    const table = await openTable(w);
    expect(await balanceOf(w, w.shorty)).to.equal(cusd(4));
    const t = await takeSeat(w, w.shorty, table); // asks for 10, holds 4: the transfer moves 0
    expect(await balanceOf(w, w.shorty)).to.equal(cusd(4));
    await expect(confirm(w, table, t.seat, t.stakeCheck)).to.emit(w.howl, "SeatRefused").withArgs(table, t.seat, w.shorty.address);
    expect((await w.views.seatsOf(table))[t.seat].state).to.equal(SeatState.Empty);
    expect(await w.views.seatOf(table, w.shorty.address)).to.deep.equal([false, 0n]);
    expect((await w.views.tableInfo(table)).taken).to.equal(0n);
    expect(await balanceOf(w, w.shorty)).to.equal(cusd(4));
  });

  it("a stake of the wrong amount is refunded in full in the same transfer, and its seat is refused", async () => {
    const table = await openTable(w);
    const p = w.players[2];
    for (const amount of [cusd(7), cusd(10.000001), cusd(25)]) {
      const before = await balanceOf(w, p);
      const t = await takeSeat(w, p, table, amount);
      expect(await balanceOf(w, p)).to.equal(before);
      await expect(confirm(w, table, t.seat, t.stakeCheck)).to.emit(w.howl, "SeatRefused");
    }
  });

  it("a forged stake check is refused", async () => {
    const table = await openTable(w);
    const t = await takeSeat(w, w.shorty, table); // the real answer is false
    const pub = await fhevm.publicDecrypt([t.stakeCheck]);
    const lie = ethers.AbiCoder.defaultAbiCoder().encode(["bool"], [true]);
    await expect(w.howl.confirmSeat(table, t.seat, lie, pub.decryptionProof)).to.be.revertedWithCustomError(
      w.protocol,
      "KMSInvalidSigner",
    );
  });

  it("only a pending seat can be confirmed, and seats run from 0 to 14", async () => {
    const table = await openTable(w);
    const t = await takeSeat(w, w.players[3], table);
    await (await confirm(w, table, t.seat, t.stakeCheck)).wait();
    await expect(confirm(w, table, t.seat, t.stakeCheck)).to.be.revertedWithCustomError(w.howl, "SeatNotPending");
    await expect(w.howl.confirmSeat(table, 1, "0x", "0x")).to.be.revertedWithCustomError(w.howl, "SeatNotPending");
    await expect(w.howl.confirmSeat(table, SEATS, "0x", "0x")).to.be.revertedWithCustomError(w.howl, "BadSeatRange");
  });

  it("a player can't take two seats at one table", async () => {
    const table = await openTable(w);
    await takeSeat(w, w.players[4], table);
    await expect(stake(w, w.players[4], table)).to.be.revertedWithCustomError(w.howl, "AlreadySeated");
  });

  it("15 stakes fill the table: a 16th is refused while they're being checked", async () => {
    const table = await openTable(w);
    for (const p of w.players) await takeSeat(w, p, table);
    expect((await w.views.tableInfo(table)).taken).to.equal(BigInt(SEATS));
    await expect(stake(w, w.extras[0], table)).to.be.revertedWithCustomError(w.howl, "TableFull");
  });

  it("a confirmed player can leave before the table fills and gets 10 cUSDT straight back", async () => {
    const table = await openTable(w);
    const p = w.players[5];
    const before = await balanceOf(w, p);
    const { seat } = await sit(w, p, table);
    expect(await balanceOf(w, p)).to.equal(before - STAKE);
    await expect(w.howl.connect(p).leave(table)).to.emit(w.howl, "SeatLeft").withArgs(table, seat, p.address);
    expect(await balanceOf(w, p)).to.equal(before);
    const info = await w.views.tableInfo(table);
    expect([info.taken, info.confirmed]).to.deep.equal([0n, 0n]);
    await expect(w.howl.connect(p).leave(table)).to.be.revertedWithCustomError(w.howl, "NotSeated");
  });

  it("a pending seat can't leave until its stake is confirmed", async () => {
    const table = await openTable(w);
    await takeSeat(w, w.players[6], table);
    await expect(w.howl.connect(w.players[6]).leave(table)).to.be.revertedWithCustomError(w.howl, "StakeNotConfirmed");
  });

  it("a freed seat goes to the next stake: always the lowest free seat", async () => {
    const table = await openTable(w);
    const [a, b, c, d] = w.players;
    await sit(w, a, table); // seat 0
    await sit(w, b, table); // seat 1
    await sit(w, c, table); // seat 2
    await (await w.howl.connect(b).leave(table)).wait();
    expect((await takeSeat(w, d, table)).seat).to.equal(1);
    expect((await takeSeat(w, b, table)).seat).to.equal(3);
  });

  it("only the 15th confirmation deals, and then nobody can join, leave or confirm", async () => {
    const table = await openTable(w);
    const t = await takeSeat(w, w.shorty, table); // a refused stake doesn't count towards 15
    await (await confirm(w, table, t.seat, t.stakeCheck)).wait();
    const filled = await fillTable(w, table);
    for (const r of filled.confirmReceipts.slice(0, SEATS - 1)) expect(events(w, r, "Dealt")).to.have.length(0);
    expect(events(w, filled.dealReceipt, "Dealt")).to.have.length(1);
    const info = await w.views.tableInfo(table);
    expect(info.phase).to.equal(Phase.Night);
    expect(info.confirmed).to.equal(BigInt(SEATS));
    await expect(stake(w, w.extras[0], table)).to.be.revertedWithCustomError(w.howl, "TableNotFilling");
    await expect(w.howl.connect(w.players[0]).leave(table)).to.be.revertedWithCustomError(w.howl, "TableNotFilling");
    await expect(w.howl.confirmSeat(table, 0, "0x", "0x")).to.be.revertedWithCustomError(w.howl, "TableNotFilling");
  });
});

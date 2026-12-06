// The ways out when a game can't finish (cancel, abort), and the little the owner can do.
import { time } from "@nomicfoundation/hardhat-network-helpers";
import { expect } from "chai";
import { ethers, fhevm } from "hardhat";
import { nightEnd } from "../../shared/src/clock.ts";
import { FILL_TIMEOUT_SECS, MOONS, SEATS, SETTLE_TIMEOUT_SECS, STAKE } from "../../shared/src/rules.ts";
import {
  balanceOf, balancesOf, cusd, events, fillTable, getWorld, howlBalance, openTable, revealAndSettle, seal, sit,
  stake, takeSeat, toMoon, type World,
} from "./world";

const Phase = { Night: 2n, Revealing: 3n, Cancelled: 5n, Aborted: 6n } as const;

describe("Cancel: a table that never fills", () => {
  let w: World;
  before(async () => {
    w = await getWorld();
  });

  it("after 24 hours anyone can cancel it; every real stake comes back, and nothing else moves", async () => {
    const table = await openTable(w);
    const createdAt = Number((await w.views.tableInfo(table)).createdAt);
    const [confirmed, pending, wrongAmount] = w.extras;
    const before = await balancesOf(w, [confirmed, pending, wrongAmount, w.shorty]);

    await sit(w, confirmed, table); //                    Confirmed
    await takeSeat(w, pending, table); //                  Pending, really 10 cUSDT
    await takeSeat(w, wrongAmount, table, cusd(12)); //   Pending, 12 sent and handed straight back
    await takeSeat(w, w.shorty, table); //                 Pending, 0 moved (holds only 4)
    const howlBefore = await howlBalance(w);

    await time.setNextBlockTimestamp(createdAt + FILL_TIMEOUT_SECS - 1);
    await expect(w.howl.connect(w.outsider).cancel(table, { gasLimit: 500_000 })).to.be.revertedWithCustomError(
      w.howl,
      "TooEarlyToCancel",
    );
    await time.setNextBlockTimestamp(createdAt + FILL_TIMEOUT_SECS);
    await expect(w.howl.connect(w.outsider).cancel(table)).to.emit(w.howl, "TableCancelled").withArgs(table);
    expect((await w.views.tableInfo(table)).phase).to.equal(Phase.Cancelled);

    // Nothing more can happen at the table except refunds.
    await expect(w.howl.cancel(table)).to.be.revertedWithCustomError(w.howl, "TableNotFilling");
    await expect(stake(w, w.extras[5], table)).to.be.revertedWithCustomError(w.howl, "TableNotFilling");
    await expect(w.howl.connect(confirmed).leave(table)).to.be.revertedWithCustomError(w.howl, "TableNotFilling");
    await expect(w.howl.confirmSeat(table, 1, "0x", "0x")).to.be.revertedWithCustomError(w.howl, "TableNotFilling");

    const r = (await (await w.howl.connect(w.outsider).pay(table, 0, SEATS)).wait())!;
    expect(events(w, r, "Refunded").map((e) => Number(e.args.seat))).to.deep.equal([0, 1, 2, 3]);
    expect(await balancesOf(w, [confirmed, pending, wrongAmount, w.shorty])).to.deep.equal(before);
    expect(howlBefore - (await howlBalance(w))).to.equal(2n * STAKE);

    const again = (await (await w.howl.pay(table, 0, SEATS)).wait())!;
    expect(events(w, again, "Refunded")).to.have.length(0);
  });

  it("a table that has dealt can't be cancelled", async () => {
    const table = await openTable(w);
    await fillTable(w, table);
    const createdAt = Number((await w.views.tableInfo(table)).createdAt);
    await time.increaseTo(createdAt + FILL_TIMEOUT_SECS + 1);
    await expect(w.howl.cancel(table)).to.be.revertedWithCustomError(w.howl, "TableNotFilling");
  });
});

describe("Abort: a game nobody settles", () => {
  let w: World;
  before(async () => {
    w = await getWorld();
  });

  async function stuck(moonSecs = 60) {
    const table = await openTable(w, { moonSecs });
    const filled = await fillTable(w, table);
    const info = await w.views.tableInfo(table);
    return { ...filled, end: nightEnd(Number(info.dealtAt), moonSecs) };
  }

  it("24 hours after Moon 3 sets with no result, anyone can abort, and all 15 stakes come back in full", async () => {
    const g = await stuck();
    await toMoon(w, g.table, 1, 5);
    await (await seal(w, g.seats[0], g.table, 3)).wait();
    const before = await balancesOf(w, g.seats);
    const houseBefore = await w.howl.houseBalance();

    await time.setNextBlockTimestamp(g.end + SETTLE_TIMEOUT_SECS - 1);
    await expect(w.howl.abort(g.table, { gasLimit: 500_000 })).to.be.revertedWithCustomError(w.howl, "TooEarlyToAbort");
    await time.setNextBlockTimestamp(g.end + SETTLE_TIMEOUT_SECS);
    await expect(w.howl.connect(w.outsider).abort(g.table)).to.emit(w.howl, "TableAborted").withArgs(g.table);
    expect((await w.views.tableInfo(g.table)).phase).to.equal(Phase.Aborted);
    await expect(w.howl.beginReveal(g.table)).to.be.revertedWithCustomError(w.howl, "NotInPlay");
    await expect(w.howl.abort(g.table)).to.be.revertedWithCustomError(w.howl, "NotInPlay");

    for (const [from, to] of [[0, 8], [8, 15]]) await (await w.howl.pay(g.table, from, to)).wait();
    const after = await balancesOf(w, g.seats);
    for (let s = 0; s < SEATS; s++) expect(after[s] - before[s], `seat ${s}`).to.equal(STAKE);
    expect(await w.howl.houseBalance()).to.equal(houseBefore); // no fee on an aborted game
  });

  it("a game stuck mid-reveal can be aborted too, and then can't be settled", async () => {
    const g = await stuck();
    await toMoon(w, g.table, MOONS + 1);
    await (await w.howl.beginReveal(g.table)).wait();
    const pub = await fhevm.publicDecrypt([...(await w.views.revealHandles(g.table))]);
    await time.increaseTo(g.end + SETTLE_TIMEOUT_SECS);
    await expect(w.howl.abort(g.table)).to.emit(w.howl, "TableAborted");
    await expect(w.howl.settle(g.table, pub.abiEncodedClearValues, pub.decryptionProof)).to.be.revertedWithCustomError(
      w.howl,
      "NotRevealing",
    );
  });

  it("a table still filling, or a game already settled, can't be aborted", async () => {
    const filling = await openTable(w);
    await expect(w.howl.abort(filling)).to.be.revertedWithCustomError(w.howl, "NotInPlay");
    const g = await stuck();
    await toMoon(w, g.table, MOONS + 1);
    await revealAndSettle(w, g.table);
    await time.increaseTo(g.end + SETTLE_TIMEOUT_SECS);
    await expect(w.howl.abort(g.table)).to.be.revertedWithCustomError(w.howl, "NotInPlay");
  });
});

describe("Owner", () => {
  let w: World;
  before(async () => {
    w = await getWorld();
  });

  it("only the owner can withdraw the house's cut, rotate the pass signer, or pause new tables", async () => {
    const o = w.outsider;
    for (const call of [
      w.howl.connect(o).withdrawHouse(o.address),
      w.howl.connect(o).setPassSigner(o.address),
      w.howl.connect(o).pauseNewTables(true),
    ]) {
      await expect(call).to.be.revertedWithCustomError(w.howl, "OwnableUnauthorizedAccount").withArgs(o.address);
    }
    await expect(w.howl.connect(w.owner).setPassSigner(ethers.ZeroAddress)).to.be.revertedWithCustomError(w.howl, "ZeroAddress");
    await expect(w.howl.connect(w.owner).transferOwnership(ethers.ZeroAddress)).to.be.revertedWithCustomError(
      w.howl,
      "OwnableInvalidOwner",
    );
  });

  it("the owner withdraws exactly what the house has earned, once", async () => {
    // Make sure the house has earned something: settle one game.
    const table = await openTable(w, { moonSecs: 60 });
    await fillTable(w, table);
    await toMoon(w, table, MOONS + 1);
    await revealAndSettle(w, table);

    const earned = await w.howl.houseBalance();
    expect(earned > 0n).to.equal(true);
    const to = w.extras[9];
    const before = await balanceOf(w, to);
    await expect(w.howl.connect(w.owner).withdrawHouse(ethers.ZeroAddress)).to.be.revertedWithCustomError(w.howl, "ZeroAddress");
    await expect(w.howl.connect(w.owner).withdrawHouse(to.address)).to.emit(w.howl, "HouseWithdrawn").withArgs(to.address, earned);
    expect((await balanceOf(w, to)) - before).to.equal(earned);
    expect(await w.howl.houseBalance()).to.equal(0n);
    await expect(w.howl.connect(w.owner).withdrawHouse(to.address)).to.be.revertedWithCustomError(w.howl, "NothingToWithdraw");
  });

  it("Howl can't be deployed with an empty token, pass signer or views address", async () => {
    const Howl = await ethers.getContractFactory("Howl", {
      libraries: {
        HowlSeats: await w.seatsLib.getAddress(),
        HowlNight: await w.nightLib.getAddress(),
        HowlEnd: await w.endLib.getAddress(),
      },
    });
    const ok = [w.cusdtAddr, w.passSigner.address, await w.viewsCode.getAddress(), w.owner.address];
    for (const i of [0, 1, 2]) {
      const args = ok.map((a, j) => (j === i ? ethers.ZeroAddress : a));
      await expect(Howl.deploy(...(args as [string, string, string, string]))).to.be.revertedWithCustomError(Howl, "ZeroAddress");
    }
    await expect(Howl.deploy(ok[0], ok[1], ok[2], ethers.ZeroAddress)).to.be.revertedWithCustomError(Howl, "OwnableInvalidOwner");
  });
});

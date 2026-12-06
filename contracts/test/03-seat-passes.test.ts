// Seat passes: one seat per X account per table, signed by Howl's server (EIP-712).
import { time } from "@nomicfoundation/hardhat-network-helpers";
import { expect } from "chai";
import { confirm, getWorld, NO_PASS, openTable, signPass, sit, stake, takeSeat, type World } from "./world";

describe("Seat passes", () => {
  let w: World;
  before(async () => {
    w = await getWorld();
  });

  it("a verified table refuses a stake that carries no seat pass", async () => {
    const table = await openTable(w, { verified: true });
    await expect(stake(w, w.players[0], table)).to.be.revertedWithCustomError(w.howl, "SeatPassRequired");
  });

  it("a verified table seats a player whose pass the pass signer signed for that table and wallet", async () => {
    const table = await openTable(w, { verified: true });
    const p = w.players[0];
    const { seat } = await sit(w, p, table, await signPass(w, table, p.address, "x:1001"));
    const s = (await w.views.seatsOf(table))[seat];
    expect(s.player).to.equal(p.address);
    expect(s.blind).to.equal(false);
  });

  it("a pass works at an open table too, and still binds the X account", async () => {
    const table = await openTable(w);
    await sit(w, w.players[1], table, await signPass(w, table, w.players[1].address, "x:1002"));
    const again = await signPass(w, table, w.players[2].address, "x:1002");
    await expect(stake(w, w.players[2], table, undefined, again)).to.be.revertedWithCustomError(w.howl, "XAccountAlreadySeated");
  });

  it("a pass signed by anyone but the pass signer is refused", async () => {
    const table = await openTable(w, { verified: true });
    const p = w.players[0];
    const fake = await signPass(w, table, p.address, "x:1003", { signer: w.outsider });
    await expect(stake(w, p, table, undefined, fake)).to.be.revertedWithCustomError(w.howl, "SeatPassInvalid");
    const broken = { ...(await signPass(w, table, p.address, "x:1003")), signature: "0x1234" as const };
    await expect(stake(w, p, table, undefined, broken)).to.be.revertedWithCustomError(w.howl, "SeatPassInvalid");
  });

  it("a pass is good for one wallet, one table and one contract only", async () => {
    const table = await openTable(w, { verified: true });
    const other = await openTable(w, { verified: true });
    const [p, q] = w.players;
    const forP = await signPass(w, table, p.address, "x:1004");
    await expect(stake(w, q, table, undefined, forP)).to.be.revertedWithCustomError(w.howl, "SeatPassInvalid");
    await expect(stake(w, p, other, undefined, forP)).to.be.revertedWithCustomError(w.howl, "SeatPassInvalid");
    const elsewhere = await signPass(w, table, p.address, "x:1004", { verifyingContract: w.cusdtAddr });
    await expect(stake(w, p, table, undefined, elsewhere)).to.be.revertedWithCustomError(w.howl, "SeatPassInvalid");
    // Tampering with any signed field breaks it.
    await expect(stake(w, p, table, undefined, { ...forP, deadline: forP.deadline + 1n })).to.be.revertedWithCustomError(
      w.howl,
      "SeatPassInvalid",
    );
  });

  it("a pass with an empty X account is refused, even if properly signed", async () => {
    const table = await openTable(w, { verified: true });
    const p = w.players[0];
    const zeroed = await signPass(w, table, p.address, "", { xIdHash: NO_PASS.xIdHash });
    await expect(stake(w, p, table, undefined, zeroed)).to.be.revertedWithCustomError(w.howl, "SeatPassInvalid");
  });

  it("an expired pass is refused", async () => {
    const table = await openTable(w, { verified: true });
    const p = w.players[0];
    const deadline = BigInt(await time.latest()) + 60n;
    const pass = await signPass(w, table, p.address, "x:1005", { deadline });
    await time.increaseTo(deadline + 1n);
    await expect(stake(w, p, table, undefined, pass)).to.be.revertedWithCustomError(w.howl, "SeatPassExpired");
  });

  it("one X account gets one seat per table, but may sit at other tables", async () => {
    const table = await openTable(w, { verified: true });
    const other = await openTable(w, { verified: true });
    const [p, q] = w.players;
    await takeSeat(w, p, table, undefined, await signPass(w, table, p.address, "x:1006"));
    const second = await signPass(w, table, q.address, "x:1006");
    await expect(stake(w, q, table, undefined, second)).to.be.revertedWithCustomError(w.howl, "XAccountAlreadySeated");
    await takeSeat(w, q, other, undefined, await signPass(w, other, q.address, "x:1006"));
  });

  it("an X account whose seat is freed (left or refused) can sit again", async () => {
    const table = await openTable(w, { verified: true });
    const [p, q] = w.players;
    await sit(w, p, table, await signPass(w, table, p.address, "x:1007"));
    await (await w.howl.connect(p).leave(table)).wait();
    await sit(w, q, table, await signPass(w, table, q.address, "x:1007"));

    // A refused stake (the short wallet) frees its X account too.
    const t = await takeSeat(w, w.shorty, table, undefined, await signPass(w, table, w.shorty.address, "x:1008"));
    await expect(confirm(w, table, t.seat, t.stakeCheck)).to.emit(w.howl, "SeatRefused");
    await takeSeat(w, w.players[2], table, undefined, await signPass(w, table, w.players[2].address, "x:1008"));
  });

  it("a bot pass needs a table that takes bots, and seats the bot blind", async () => {
    const noBots = await openTable(w, { verified: true, botsFill: false });
    const bots = await openTable(w, { verified: true, botsFill: true });
    const bot = w.extras[0];
    const refused = await signPass(w, noBots, bot.address, "bot:1", { isBot: true });
    await expect(stake(w, bot, noBots, undefined, refused)).to.be.revertedWithCustomError(w.howl, "NoBotsAtThisTable");
    const { seat } = await sit(w, bot, bots, await signPass(w, bots, bot.address, "bot:1", { isBot: true }));
    expect((await w.views.seatsOf(bots))[seat].blind).to.equal(true);
  });

  it("the owner can rotate the pass signer, and passes from the old signer stop working at once", async () => {
    const table = await openTable(w, { verified: true });
    const p = w.players[3];
    const old = await signPass(w, table, p.address, "x:1009");
    await expect(w.howl.connect(w.owner).setPassSigner(w.extras[9].address))
      .to.emit(w.howl, "PassSignerSet")
      .withArgs(w.extras[9].address);
    try {
      await expect(stake(w, p, table, undefined, old)).to.be.revertedWithCustomError(w.howl, "SeatPassInvalid");
      await takeSeat(w, p, table, undefined, await signPass(w, table, p.address, "x:1009", { signer: w.extras[9] }));
    } finally {
      await (await w.howl.connect(w.owner).setPassSigner(w.passSigner.address)).wait();
    }
    expect(await w.howl.passSigner()).to.equal(w.passSigner.address);
  });
});

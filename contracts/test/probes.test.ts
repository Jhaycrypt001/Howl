// The FHE probes, run against Zama's local mock coprocessor first (free), then for real on Sepolia.
//   npm test
import { FhevmType } from "@fhevm/hardhat-plugin";
import type { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";
import { expect } from "chai";
import { ethers, fhevm } from "hardhat";

const STAKE = 10_000_000n; // 10 cUSDT
const usd = (n: number) => BigInt(n) * 1_000_000n;

let signers: HardhatEthersSigner[];

before(async function () {
  if (!fhevm.isMock) this.skip(); // these tests use the mock; Sepolia runs use scripts/probes
  signers = await ethers.getSigners();
});

describe("Probe 1: hello FHE", () => {
  it("encrypts, stores, user-decrypts, opens and proves a number", async () => {
    const [alice, mallory] = signers;
    const hello = await ethers.deployContract("ProbeHello");
    const addr = await hello.getAddress();

    const enc = await fhevm.createEncryptedInput(addr, alice.address).add64(42n).encrypt();
    await (await hello.connect(alice).store(enc.handles[0], enc.inputProof)).wait();
    const handle = await hello.secret();

    expect(await fhevm.userDecryptEuint(FhevmType.euint64, handle, addr, alice)).to.equal(42n);
    // Someone who was never granted the handle can't read it.
    await expect(fhevm.userDecryptEuint(FhevmType.euint64, handle, addr, mallory)).to.be.rejected;

    await (await hello.connect(alice).reveal()).wait();
    const pub = await fhevm.publicDecrypt([handle]);

    // A forged answer is refused by the KMS signature check...
    const forged = ethers.AbiCoder.defaultAbiCoder().encode(["uint64"], [43n]);
    await expect(hello.prove(forged, pub.decryptionProof)).to.be.reverted;
    // ...and the real one is accepted.
    await (await hello.prove(pub.abiEncodedClearValues, pub.decryptionProof)).wait();
    expect(await hello.proven()).to.equal(true);
    expect(await hello.provenValue()).to.equal(42n);
  });
});

describe("Probe 2: the short stake", () => {
  it("seats exactly 10 cUSDT, refuses short and wrong stakes, and never moves a short player's money", async () => {
    const [deployer, alice, bob, carol] = signers;
    const usdt = await ethers.deployContract("TestUSDT");
    const cusdt = await ethers.deployContract("TestCUSDT", [await usdt.getAddress()]);
    const probe = await ethers.deployContract("ProbeStake", [await cusdt.getAddress()]);
    const cAddr = await cusdt.getAddress();
    const pAddr = await probe.getAddress();

    async function fund(who: HardhatEthersSigner, amount: bigint) {
      await (await usdt.mint(who.address, amount)).wait();
      await (await usdt.connect(who).approve(cAddr, amount)).wait();
      await (await cusdt.connect(who).wrap(who.address, amount)).wait();
    }
    const balance = async (who: HardhatEthersSigner) =>
      fhevm.userDecryptEuint(FhevmType.euint64, await cusdt.confidentialBalanceOf(who.address), cAddr, who);

    async function stake(who: HardhatEthersSigner, amount: bigint) {
      const enc = await fhevm.createEncryptedInput(cAddr, who.address).add64(amount).encrypt();
      const tx = await cusdt
        .connect(who)
        ["confidentialTransferAndCall(address,bytes32,bytes,bytes)"](pAddr, enc.handles[0], enc.inputProof, "0x");
      await tx.wait();
      const [ok, open] = await probe.pendingOf(who.address);
      expect(open).to.equal(true);
      const pub = await fhevm.publicDecrypt([ok]);
      await (await probe.connect(deployer).confirmSeat(who.address, pub.abiEncodedClearValues, pub.decryptionProof)).wait();
      return probe.seated(who.address);
    }

    await fund(alice, usd(25));
    await fund(bob, usd(4));
    await fund(carol, usd(25));

    expect(await stake(alice, STAKE)).to.equal(true); // exact 10: seated
    expect(await balance(alice)).to.equal(usd(15));

    expect(await stake(bob, STAKE)).to.equal(false); // only has 4: nothing moves, no seat
    expect(await balance(bob)).to.equal(usd(4));

    expect(await stake(carol, usd(7))).to.equal(false); // wrong amount: refunded, no seat
    expect(await balance(carol)).to.equal(usd(25));

    // A seated player can't stake twice.
    const enc = await fhevm.createEncryptedInput(cAddr, alice.address).add64(STAKE).encrypt();
    await expect(
      cusdt
        .connect(alice)
        ["confidentialTransferAndCall(address,bytes32,bytes,bytes)"](pAddr, enc.handles[0], enc.inputProof, "0x"),
    ).to.be.reverted;

    expect(await probe.seatedCount()).to.equal(1n);
    expect(await probe.refusedCount()).to.equal(2n);

    // The pot holds exactly one stake.
    await (await probe.revealPot()).wait();
    const pot = await fhevm.publicDecryptEuint(FhevmType.euint64, await cusdt.confidentialBalanceOf(pAddr));
    expect(pot).to.equal(STAKE);
  });
});

describe("Probe 3: the deal", () => {
  it("deals 15 cards in one transaction: 2 wolves who know each other, 13 villagers", async () => {
    const deal = await ethers.deployContract("ProbeDeal");
    const addr = await deal.getAddress();
    const players = signers.slice(0, 15);
    const addrs = players.map((s) => s.address) as unknown as Parameters<typeof deal.deal>[0];

    const ROUNDS = 12;
    const wolfSeats: number[] = [];
    let hcu = { globalHCU: 0, maxHCUDepth: 0 };
    let gas = 0n;

    for (let r = 0; r < ROUNDS; r++) {
      const receipt = (await (await deal.deal(addrs)).wait())!;
      gas = receipt.gasUsed;
      hcu = fhevm.computeTransactionHCU(receipt);

      const cards: number[] = [];
      for (let i = 0; i < 15; i++) {
        cards.push(Number(await fhevm.userDecryptEuint(FhevmType.euint8, await deal.cardOf(i), addr, players[i])));
      }
      const wolves = cards.map((c, i) => (c > 0 ? i : -1)).filter((i) => i >= 0);
      expect(wolves.length, `deal ${r}: ${cards}`).to.equal(2);
      const [a, b] = wolves;
      expect(cards[a]).to.equal(b + 1); // A is told B's seat
      expect(cards[b]).to.equal(a + 1); // B is told A's seat
      wolfSeats.push(a, b);
    }

    console.log(`      deal: ${gas} gas, ${hcu.globalHCU} HCU total (limit 20,000,000), ${hcu.maxHCUDepth} HCU depth (limit 5,000,000)`);
    console.log(`      wolf seats over ${ROUNDS} deals: ${wolfSeats.join(",")}`);
    expect(hcu.globalHCU).to.be.below(20_000_000);
    expect(hcu.maxHCUDepth).to.be.below(5_000_000);
    expect(new Set(wolfSeats).size, "wolves should land on varied seats").to.be.greaterThan(4);
  });

  it("never shares a bot seat's card with anyone", async () => {
    const deal = await ethers.deployContract("ProbeDeal");
    const addr = await deal.getAddress();
    const addrs = signers.slice(0, 15).map((s) => s.address);
    addrs[14] = ethers.ZeroAddress; // seat 14 is a bot
    await (await deal.deal(addrs as unknown as Parameters<typeof deal.deal>[0])).wait();

    const botCard = await deal.cardOf(14);
    for (const who of [signers[0], signers[14], signers[15]]) {
      await expect(fhevm.userDecryptEuint(FhevmType.euint8, botCard, addr, who)).to.be.rejected;
    }
    // Human seats still read their own card, and only their own.
    expect(await fhevm.userDecryptEuint(FhevmType.euint8, await deal.cardOf(3), addr, signers[3])).to.be.at.most(15n);
    await expect(fhevm.userDecryptEuint(FhevmType.euint8, await deal.cardOf(3), addr, signers[4])).to.be.rejected;
  });
});

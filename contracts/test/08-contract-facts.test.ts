// Facts about Howl itself: it agrees with shared/, every error has a sentence, it fits Sepolia's
// gas cap, its storage is where the docs say, its read path is read-only, and no event leaks a secret.
import { expect } from "chai";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Result } from "ethers";
import { artifacts, ethers } from "hardhat";
import { howlAbi } from "../../shared/src/abi.ts";
import { ERROR_SENTENCES, PROTOCOL_ERRORS } from "../../shared/src/errors.ts";
import * as R from "../../shared/src/rules.ts";
import { buildHowlAbi } from "../scripts/howl-abi";
import { getWorld, openTable, type World } from "./world";

const DEPLOYED = ["Howl", "HowlSeats", "HowlNight", "HowlEnd", "HowlViews"] as const;

type AbiItem = { type: string; name?: string; stateMutability?: string; inputs?: { name: string; type: string }[] };
const abiOf = async (name: string) => (await artifacts.readArtifact(name)).abi as AbiItem[];
const sig = (e: AbiItem) => `${e.name}(${(e.inputs ?? []).map((i) => i.type).join(",")})`;

describe("Contract facts", () => {
  let w: World;
  before(async () => {
    w = await getWorld();
  });

  it("Howl's rules are exactly shared/src/rules.ts", async () => {
    const r = await w.views.rules();
    // typechain types the struct as a plain tuple; at runtime it's an ethers Result.
    expect((r as unknown as Result).toObject()).to.deep.equal({
      seats: BigInt(R.SEATS),
      wolves: BigInt(R.WOLVES),
      stake: R.STAKE,
      houseBps: R.HOUSE_BPS,
      villagerSharePct: R.VILLAGER_SHARE_PCT,
      moons: BigInt(R.MOONS),
      graceSecs: BigInt(R.GRACE_SECS),
      minMoonSecs: BigInt(R.MIN_MOON_SECS),
      maxMoonSecs: BigInt(R.MAX_MOON_SECS),
      fillTimeoutSecs: BigInt(R.FILL_TIMEOUT_SECS),
      settleTimeoutSecs: BigInt(R.SETTLE_TIMEOUT_SECS),
    });
    // The contract scores moon m (1..3) as MOONS + 1 - m.
    expect(R.MOON_WEIGHTS.map((_, i) => R.MOONS - i)).to.deep.equal([...R.MOON_WEIGHTS]);
    expect(R.MAX_POINTS).to.equal(R.MOON_WEIGHTS[0] + R.MOON_WEIGHTS[1]);
    expect(await w.cusdt.decimals()).to.equal(BigInt(R.DECIMALS));
    for (const secs of Object.values(R.MOON_SECS)) {
      expect(secs).to.be.within(R.MIN_MOON_SECS, R.MAX_MOON_SECS);
    }
  });

  it("shared/src/abi.ts is still exactly what the compiled contracts expose at Howl's address", async () => {
    // If this fails the contracts changed after the last deploy: the apps would call the live
    // Howl with an ABI that doesn't match it. Redeploy (npm run deploy) to rewrite the file.
    const built = await buildHowlAbi((n) => artifacts.readArtifact(n), PROTOCOL_ERRORS);
    expect(JSON.parse(JSON.stringify(howlAbi))).to.deep.equal(built);
    // Reads go through the fallback, so they must be in the ABI the apps use.
    const fns = new Set(howlAbi.filter((i) => i.type === "function").map((i) => (i as { name: string }).name));
    for (const f of ["rules", "tableInfo", "revealHandles", "token", "tableCount"]) expect(fns.has(f), f).to.equal(true);
  });

  it("every error Howl, its libraries, cUSDT or Zama's protocol can raise has a plain sentence, and no sentence is stale", async () => {
    const raised = new Set<string>();
    for (const name of [...DEPLOYED, "TestCUSDT"]) {
      for (const e of await abiOf(name)) if (e.type === "error") raised.add(e.name!);
    }
    for (const frag of PROTOCOL_ERRORS) raised.add(ethers.ErrorFragment.from(frag).name);

    const missing = [...raised].filter((n) => !(n in ERROR_SENTENCES));
    expect(missing, "errors with no sentence in shared/src/errors.ts").to.deep.equal([]);
    const stale = Object.keys(ERROR_SENTENCES).filter((n) => !raised.has(n));
    expect(stale, "sentences for errors nothing can raise").to.deep.equal([]);
    for (const [name, s] of Object.entries(ERROR_SENTENCES)) {
      expect(s, name).to.match(/^([A-Z]|cUSDT).*[.]$/);
      expect(s.length, name).to.be.below(110);
    }
  });

  it("every protocol error Howl decodes is really declared by Zama's protocol contracts", async () => {
    const root = dirname(require.resolve("@fhevm/host-contracts/package.json"));
    const declared = new Set<string>();
    const walk = (dir: string) => {
      for (const f of readdirSync(dir)) {
        const p = join(dir, f);
        if (statSync(p).isDirectory()) walk(p);
        else if (f.endsWith(".json") && !f.endsWith(".dbg.json")) {
          const abi = JSON.parse(readFileSync(p, "utf8")).abi as AbiItem[] | undefined;
          for (const e of abi ?? []) if (e.type === "error") declared.add(sig(e));
        }
      }
    };
    walk(join(root, "artifacts", "contracts"));
    expect(declared.size).to.be.greaterThan(20);
    for (const frag of PROTOCOL_ERRORS) {
      const f = ethers.ErrorFragment.from(frag);
      expect(declared.has(f.format("sighash")), frag).to.equal(true);
    }
  });

  it("every contract fits under Sepolia's 16,777,216 gas per transaction", async () => {
    // Measured on Sepolia 2026-11-25 (scripts/estimate-deploy.ts): a deploy costs about
    // 276,000 + 1,866 gas per byte of runtime code, and Howl's constructor adds about 709,000.
    const CAP = 16_777_216;
    for (const name of DEPLOYED) {
      const bytes = ((await artifacts.readArtifact(name)).deployedBytecode.length - 2) / 2; // may hold __$lib$__ placeholders
      const gas = 276_000 + 1_866 * bytes + (name === "Howl" ? 709_000 : 0);
      console.log(`      ${name.padEnd(10)} ${String(bytes).padStart(5)} bytes  ~${gas.toLocaleString("en-US")} gas  (${Math.round((100 * (CAP - gas)) / CAP)}% headroom)`);
      expect(gas, name).to.be.below(CAP * 0.95);
    }
  });

  it("tables live at the ERC-7201 slot for howl.storage.tables, creator first", async () => {
    const inner = BigInt(ethers.id("howl.storage.tables")) - 1n;
    const slot = BigInt(ethers.keccak256(ethers.AbiCoder.defaultAbiCoder().encode(["uint256"], [inner]))) & ~0xffn;
    expect(ethers.toBeHex(slot, 32)).to.equal("0x91e3a2288a62db6999158e50697e6ec3528ca50976be0213a911d4bd7084b800");

    const table = await openTable(w, { by: w.outsider });
    const at = ethers.keccak256(ethers.AbiCoder.defaultAbiCoder().encode(["uint256", "uint256"], [table, slot]));
    const word = BigInt(await ethers.provider.getStorage(w.howlAddr, at));
    const info = await w.views.tableInfo(table);
    expect(ethers.getAddress(ethers.toBeHex(word & ((1n << 160n) - 1n), 20))).to.equal(w.outsider.address);
    expect((word >> 160n) & ((1n << 40n) - 1n)).to.equal(info.createdAt);
  });

  it("Howl's read path is read-only, shadows nothing, and reads only through Howl", async () => {
    const views = await abiOf("HowlViews");
    const fns = views.filter((e) => e.type === "function");
    expect(fns.length).to.be.greaterThan(4);
    for (const f of fns) expect(f.stateMutability, f.name).to.be.oneOf(["view", "pure"]);
    expect(views.some((e) => e.type === "fallback" || e.type === "receive")).to.equal(false);

    // No HowlViews selector may also be a Howl function, or the fallback would never see it.
    const howlSigs = new Set((await abiOf("Howl")).filter((e) => e.type === "function").map(sig));
    for (const f of fns) expect(howlSigs.has(sig(f)), sig(f)).to.equal(false);

    // HowlViews on its own has no tables: it only means anything at Howl's address.
    const table = await openTable(w);
    expect((await w.views.tableInfo(table)).creator).to.equal(w.keeper.address);
    await expect(w.viewsCode.tableInfo(table)).to.be.revertedWithCustomError(w.viewsCode, "NoSuchTable");

    // A call Howl doesn't know reverts, and so does sending it ETH.
    await expect(w.outsider.sendTransaction({ to: w.howlAddr, data: "0xdeadbeef" })).to.be.reverted;
    await expect(w.outsider.sendTransaction({ to: w.howlAddr, value: 1n })).to.be.reverted;
  });

  it("no event before the reveal names a card, a role, a wolf, an accusation or a score", async () => {
    const AFTER_REVEAL = new Set(["Settled", "Paid"]);
    const secret = /card|role|wolf|pick|target|accus|point|score|found/i;
    const evs = (await abiOf("Howl")).filter((e) => e.type === "event");
    expect(evs.length).to.be.greaterThan(10);
    for (const e of evs) {
      if (AFTER_REVEAL.has(e.name!)) continue;
      for (const i of e.inputs ?? []) {
        expect(secret.test(i.name), `${e.name}.${i.name}`).to.equal(false);
        // The only ciphertext handle any event carries is the stake check, which is public by design.
        if (i.type === "bytes32" && i.name !== "name") expect(`${e.name}.${i.name}`).to.equal("SeatTaken.stakeCheck");
      }
    }
  });
});

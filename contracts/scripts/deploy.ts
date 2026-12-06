// Deploys Howl to Sepolia: the three libraries, HowlViews, then Howl linked to them.
// Writes contracts/deployments/sepolia.json, shared/src/addresses.ts and shared/src/abi.ts.
//   npm run deploy            (Sepolia; needs DEPLOYER_PRIVATE_KEY and PASS_SIGNER_PRIVATE_KEY in .env)
//   npm run deploy:dry        (the in-memory hardhat chain; writes nothing)
// Safe to re-run: a contract already deployed from the same code (and the same links and
// arguments) is reused, so a run that dies halfway picks up where it stopped. To start over,
// delete contracts/deployments/sepolia.json. Prints addresses, never keys.
import fs from "node:fs";
import path from "node:path";
import { artifacts, ethers, network } from "hardhat";
import { PROTOCOL_ERRORS } from "../../shared/src/errors.ts";
import * as R from "../../shared/src/rules.ts";
import { CUSDT, SEPOLIA_CHAIN_ID } from "../../shared/src/sepolia.ts";
import { buildHowlAbi, HOWL_LIBRARIES as LIBS } from "./howl-abi";

const TX_GAS_CAP = 16_777_216n;
const GWEI = 1_000_000_000n;
// Sepolia blocks are far from full and most tips are under 0.01 gwei, so a small tip is plenty.
// maxFeePerGas only caps the price; a transaction pays base fee + tip.
const TIP = GWEI / 20n; // 0.05 gwei

const DEPLOYMENTS = path.resolve(__dirname, "../deployments/sepolia.json");
const SHARED = path.resolve(__dirname, "../../shared/src");

type Entry = {
  contract: string; // fully qualified, for Etherscan
  address: string;
  txHash: string;
  block: number;
  gasUsed: string;
  bytecodeHash: string; // keccak of the unlinked creation code: a change means "redeploy"
  args: string[];
  libraries: Record<string, string>;
};
type Deployments = {
  network: string;
  chainId: number;
  deployer: string;
  owner: string;
  passSigner: string;
  token: string;
  contracts: Record<string, Entry>;
};

const dry = network.name === "hardhat";
const log = (s: string) => console.log(`  ${s}`);

function passSignerAddress(): string {
  const raw = (process.env.PASS_SIGNER_PRIVATE_KEY ?? "").trim();
  const pk = /^[0-9a-fA-F]{64}$/.test(raw) ? `0x${raw}` : raw;
  if (!/^0x[0-9a-fA-F]{64}$/.test(pk)) throw new Error("PASS_SIGNER_PRIVATE_KEY is missing or malformed in .env");
  return ethers.computeAddress(pk);
}

async function retry<T>(label: string, fn: () => Promise<T>, tries = 20, delayMs = 3_000): Promise<T> {
  let last: unknown;
  for (let i = 0; i < tries; i++) {
    try {
      return await fn();
    } catch (e) {
      last = e;
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }
  throw new Error(`${label} still failing: ${String((last as Error)?.message ?? last)}`);
}

async function main() {
  if (!dry && network.config.chainId !== SEPOLIA_CHAIN_ID) throw new Error(`Run this on sepolia (or hardhat for a dry run), not ${network.name}`);
  const [deployer] = await ethers.getSigners();
  if (!deployer) throw new Error("No deployer: put DEPLOYER_PRIVATE_KEY in .env");
  const provider = ethers.provider;
  const passSigner = passSignerAddress();
  const owner = deployer.address;

  const saved: Deployments | undefined = !dry && fs.existsSync(DEPLOYMENTS) ? JSON.parse(fs.readFileSync(DEPLOYMENTS, "utf8")) : undefined;
  const out: Deployments = {
    network: network.name,
    chainId: Number((await provider.getNetwork()).chainId),
    deployer: deployer.address,
    owner,
    passSigner,
    token: CUSDT,
    contracts: {},
  };

  console.log(`Deploying Howl to ${network.name}${dry ? " (dry run: nothing is written)" : ""}`);
  log(`deployer     ${deployer.address}  ${ethers.formatEther(await provider.getBalance(deployer.address))} ETH`);
  log(`owner        ${owner}`);
  log(`pass signer  ${passSigner}`);
  log(`token        ${CUSDT}  (cUSDT)`);

  // The public RPC is load-balanced and a node can lag a block or two, so nonces are counted
  // here rather than asked for before every transaction.
  let nonce = Math.max(...(await Promise.all([0, 1, 2].map(() => provider.getTransactionCount(deployer.address, "pending")))));
  let lastBlock = 0;
  let spentWei = 0n;

  async function deploy(name: string, args: string[], libraries: Record<string, string> = {}): Promise<string> {
    const art = await artifacts.readArtifact(name);
    const contract = `${art.sourceName}:${art.contractName}`;
    // Hashed as text: Howl's unlinked code holds __$lib$__ placeholders, which aren't hex.
    const bytecodeHash = ethers.id(art.bytecode);
    const old = saved?.contracts[name];
    if (
      old &&
      old.bytecodeHash === bytecodeHash &&
      JSON.stringify(old.args) === JSON.stringify(args) &&
      JSON.stringify(old.libraries) === JSON.stringify(libraries) &&
      (await provider.getCode(old.address)) !== "0x"
    ) {
      out.contracts[name] = old;
      log(`${name.padEnd(10)} ${old.address}  already deployed in block ${old.block}, reused`);
      return old.address;
    }

    const factory = await ethers.getContractFactory(name, { libraries, signer: deployer });
    const { data } = await factory.getDeployTransaction(...args);
    const estimate = await provider.estimateGas({ from: deployer.address, data });
    const gasLimit = [estimate + estimate / 10n, TX_GAS_CAP].reduce((a, b) => (a < b ? a : b));
    if (estimate > TX_GAS_CAP) throw new Error(`${name} needs ${estimate} gas, over Sepolia's cap of ${TX_GAS_CAP}`);
    const block = await provider.getBlock("latest");
    const base = block?.baseFeePerGas ?? GWEI;
    const maxFeePerGas = [3n * base + TIP, 5n * GWEI].reduce((a, b) => (a > b ? a : b));

    const t0 = Date.now();
    const c = await factory.deploy(...args, { nonce, gasLimit, maxFeePerGas, maxPriorityFeePerGas: TIP });
    nonce++;
    const tx = c.deploymentTransaction()!;
    const receipt = await tx.wait(1, 300_000);
    if (!receipt || receipt.status !== 1 || !receipt.contractAddress) throw new Error(`${name} deploy failed: ${tx.hash}`);
    const address = ethers.getAddress(receipt.contractAddress);
    lastBlock = receipt.blockNumber;
    spentWei += receipt.gasUsed * receipt.gasPrice;
    // Don't move on until a node that has the new block can show the code.
    await retry(`code at ${address}`, async () => {
      if ((await provider.getCode(address, lastBlock)) === "0x") throw new Error("no code yet");
    });

    out.contracts[name] = { contract, address, txHash: tx.hash, block: receipt.blockNumber, gasUsed: receipt.gasUsed.toString(), bytecodeHash, args, libraries };
    if (!dry) save(out);
    const secs = ((Date.now() - t0) / 1000).toFixed(1);
    log(`${name.padEnd(10)} ${address}  ${receipt.gasUsed.toLocaleString("en-US")} gas (estimated ${estimate.toLocaleString("en-US")}), block ${receipt.blockNumber}, ${secs}s`);
    if (!dry) log(`           https://sepolia.etherscan.io/tx/${tx.hash}`);
    return address;
  }

  const libraries: Record<string, string> = {};
  for (const lib of LIBS) libraries[lib] = await deploy(lib, []);
  const views = await deploy("HowlViews", []);
  const howlAddr = await deploy("Howl", [CUSDT, passSigner, views, owner], libraries);

  // Read Howl back, at the block of the last write, before writing any file the apps will trust.
  const at = { blockTag: lastBlock || "latest" } as const;
  const howl = await ethers.getContractAt("Howl", howlAddr);
  const read = await ethers.getContractAt("HowlViews", howlAddr);
  const checks: [string, unknown, unknown][] = await retry("read Howl back", async () => [
    ["token", await howl.token(at), CUSDT],
    ["views", await howl.views(at), views],
    ["passSigner", await howl.passSigner(at), passSigner],
    ["owner", await howl.owner(at), owner],
    ["tableCount", await howl.tableCount(at), 0n],
    ["newTablesPaused", await howl.newTablesPaused(at), false],
    ["rules().seats (through the fallback)", (await read.rules(at)).seats, BigInt(R.SEATS)],
    ["rules().stake", (await read.rules(at)).stake, R.STAKE],
  ]);
  let ok = true;
  for (const [what, got, want] of checks) {
    const pass = String(got).toLowerCase() === String(want).toLowerCase();
    ok &&= pass;
    log(`${pass ? "PASS" : "FAIL"}  ${what} = ${got}`);
  }
  if (!ok) throw new Error("Howl doesn't read back as deployed; no shared files written");

  const total = Object.values(out.contracts).reduce((s, e) => s + BigInt(e.gasUsed), 0n);
  log(`total ${total.toLocaleString("en-US")} gas; this run spent ${ethers.formatEther(spentWei)} ETH`);
  if (dry) return;

  save(out);
  writeAddresses(out);
  await writeAbi();
  console.log("Wrote contracts/deployments/sepolia.json, shared/src/addresses.ts and shared/src/abi.ts");
  console.log("Next: npm run verify -w contracts  (needs ETHERSCAN_API_KEY in .env)");
}

function save(d: Deployments) {
  fs.mkdirSync(path.dirname(DEPLOYMENTS), { recursive: true });
  fs.writeFileSync(DEPLOYMENTS, JSON.stringify(d, null, 2) + "\n");
}

function writeAddresses(d: Deployments) {
  const c = d.contracts;
  const howl = c.Howl;
  const date = new Date().toISOString().slice(0, 10);
  const src = `// Written by contracts/scripts/deploy.ts on ${date}. Never edit by hand: redeploy instead.
// Howl on Sepolia. Read tables at HOWL_ADDRESS with the merged ABI in abi.ts.

export const HOWL_ADDRESS = "${howl.address}" as const;

export const DEPLOYMENT = {
  chainId: ${d.chainId},
  /** Scan Howl's events from here. */
  deployBlock: ${howl.block},
  deployTx: "${howl.txHash}",
  howl: "${howl.address}",
  /** HowlViews: Howl's fallback runs this code for every read. Never call it directly. */
  views: "${c.HowlViews.address}",
  libraries: {
${LIBS.map((l) => `    ${l}: "${c[l].address}",`).join("\n")}
  },
  token: "${d.token}",
  owner: "${d.owner}",
  /** The pass signer Howl was deployed with. The owner can rotate it: read passSigner() for the live one. */
  passSigner: "${d.passSigner}",
} as const;
`;
  fs.writeFileSync(path.join(SHARED, "addresses.ts"), src);
}

async function writeAbi() {
  const merged = await buildHowlAbi((n) => artifacts.readArtifact(n), PROTOCOL_ERRORS);
  const src = `// Written by contracts/scripts/deploy.ts from the compiled contracts. Never edit by hand.
// Howl's full ABI at its address: Howl, the reads its fallback serves (HowlViews), the errors and
// events of its libraries, and the Zama protocol errors that can bubble up through it.

export const howlAbi = ${JSON.stringify(merged, null, 2)} as const;
`;
  fs.writeFileSync(path.join(SHARED, "abi.ts"), src);
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});

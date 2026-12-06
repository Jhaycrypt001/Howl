// Verifies every Howl contract on Etherscan, from what deploy.ts saved.
//   npm run verify -w contracts      (needs ETHERSCAN_API_KEY in .env; free at etherscan.io/myapikey)
// Safe to re-run: contracts already verified are skipped.
import fs from "node:fs";
import path from "node:path";
import hre from "hardhat";

const DEPLOYMENTS = path.resolve(__dirname, "../deployments/sepolia.json");
const ORDER = ["HowlSeats", "HowlNight", "HowlEnd", "HowlViews", "Howl"];

type Entry = { contract: string; address: string; args: string[]; libraries: Record<string, string> };

async function main() {
  if (!(process.env.ETHERSCAN_API_KEY ?? "").trim()) {
    throw new Error("ETHERSCAN_API_KEY isn't set in .env. Get a free key at https://etherscan.io/myapikey and add it.");
  }
  if (!fs.existsSync(DEPLOYMENTS)) throw new Error("Nothing to verify yet: run npm run deploy -w contracts first.");
  const contracts = JSON.parse(fs.readFileSync(DEPLOYMENTS, "utf8")).contracts as Record<string, Entry>;

  let failed = 0;
  for (const name of ORDER) {
    const e = contracts[name];
    if (!e) throw new Error(`${name} is missing from deployments/sepolia.json`);
    // Etherscan can take a minute to index fresh code; keep asking until it has.
    for (let attempt = 1; ; attempt++) {
      try {
        await hre.run("verify:verify", {
          address: e.address,
          contract: e.contract,
          constructorArguments: e.args,
          libraries: e.libraries,
        });
        console.log(`  ${name.padEnd(10)} https://sepolia.etherscan.io/address/${e.address}#code`);
        break;
      } catch (err) {
        const msg = String((err as Error)?.message ?? err);
        if (/already verified/i.test(msg)) {
          console.log(`  ${name.padEnd(10)} already verified  https://sepolia.etherscan.io/address/${e.address}#code`);
          break;
        }
        if (/does not have bytecode|unable to locate|not found/i.test(msg) && attempt < 8) {
          await new Promise((r) => setTimeout(r, 15_000));
          continue;
        }
        console.error(`  ${name.padEnd(10)} FAILED: ${msg}`);
        failed++;
        break;
      }
    }
  }
  if (failed) process.exitCode = 1;
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exitCode = 1;
});

// Deploys the three Stage 0 probe contracts to Sepolia from the deployer wallet.
//   npm run compile && node scripts/probes/deploy-probes.mts
import { CUSDT } from "../../../shared/src/sepolia.ts";
import { account, artifact, log, pub, saveDeployment, secs, wallet } from "./lib.mts";

const deployer = account("DEPLOYER_PRIVATE_KEY");
console.log(`Deploying probes from ${deployer.address}`);

for (const [name, args] of [
  ["ProbeHello", []],
  ["ProbeStake", [CUSDT]],
  ["ProbeDeal", []],
] as const) {
  const t0 = Date.now();
  const { abi, bytecode } = artifact(name);
  const hash = await wallet(deployer).deployContract({ abi, bytecode, args: args as readonly unknown[] });
  const receipt = await pub.waitForTransactionReceipt({ hash, timeout: 180_000 });
  if (receipt.status !== "success" || !receipt.contractAddress) throw new Error(`${name} deploy failed: ${hash}`);
  saveDeployment(name, receipt.contractAddress);
  log(`${name.padEnd(11)} ${receipt.contractAddress}  ${receipt.gasUsed} gas, ${secs(t0)}`);
}
console.log("Saved to contracts/deployments/sepolia-probes.json");

// Asks Sepolia what each Howl contract would cost to deploy, without sending anything.
// Sepolia caps a transaction at 16,777,216 gas, so every deploy must come in under that.
//   npx hardhat run scripts/estimate-deploy.ts --network sepolia
import { ethers, network } from "hardhat";

const TX_GAS_CAP = 16_777_216n;
const SEPOLIA_CUSDT = "0x4E7B06D78965594eB5EF5414c357ca21E1554491";

async function main() {
  const [deployer] = await ethers.getSigners();
  // Library addresses only fill the link placeholders here; any non-zero address prices the same.
  const lib = "0x1111111111111111111111111111111111111111";
  const plans: [string, Promise<string>][] = [
    ["HowlSeats", ethers.getContractFactory("HowlSeats").then((f) => f.getDeployTransaction()).then((t) => t.data)],
    ["HowlNight", ethers.getContractFactory("HowlNight").then((f) => f.getDeployTransaction()).then((t) => t.data)],
    ["HowlEnd", ethers.getContractFactory("HowlEnd").then((f) => f.getDeployTransaction()).then((t) => t.data)],
    ["HowlViews", ethers.getContractFactory("HowlViews").then((f) => f.getDeployTransaction()).then((t) => t.data)],
    [
      "Howl",
      ethers
        .getContractFactory("Howl", { libraries: { HowlSeats: lib, HowlNight: lib, HowlEnd: lib } })
        .then((f) => f.getDeployTransaction(SEPOLIA_CUSDT, deployer.address, lib, deployer.address))
        .then((t) => t.data),
    ],
  ];
  console.log(`network ${network.name}, tx cap ${TX_GAS_CAP}`);
  let bad = false;
  for (const [name, dataP] of plans) {
    const data = await dataP;
    const gas = await ethers.provider.estimateGas({ from: deployer.address, data });
    const ok = gas <= TX_GAS_CAP;
    bad ||= !ok;
    console.log(`${name.padEnd(10)} ${String((data.length - 2) / 2).padStart(6)} bytes  ${String(gas).padStart(9)} gas  ${ok ? "fits" : "TOO BIG"}`);
  }
  process.exitCode = bad ? 1 : 0;
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});

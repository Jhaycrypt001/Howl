// Probe 3 on Sepolia: deal 15 encrypted cards in one transaction.
// Seats 0-6 belong to the deployer, 7-13 to the keeper, seat 14 is a bot (nobody may read it).
// Even with one card hidden, the deal can be fully checked: the visible wolves either point at each
// other, or a single visible wolf points at the bot seat.
//   node scripts/probes/probe3-deal.mts [rounds]
import { zeroAddress, type Address, type Hex } from "viem";
import { ZAMA_SEPOLIA } from "../../../shared/src/sepolia.ts";
import { account, artifact, check, clear, deployments, finish, log, read, retry, send, zama } from "./lib.mts";

const address = deployments().ProbeDeal;
if (!address) throw new Error("Deploy first: node scripts/probes/deploy-probes.mts");
const { abi } = artifact("ProbeDeal");
const rounds = Number(process.argv[2] ?? 2);

const deployer = account("DEPLOYER_PRIVATE_KEY");
const keeper = account("KEEPER_PRIVATE_KEY");
const sdkD = zama(deployer);
const sdkK = zama(keeper);
const BOT = 14;
const players: Address[] = Array.from({ length: 15 }, (_, i) => (i === BOT ? zeroAddress : i < 7 ? deployer.address : keeper.address));

console.log(`Probe 3: the deal  (contract ${address}, ${rounds} rounds)`);
try {
  for (let r = 1; r <= rounds; r++) {
    const receipt = await send(deployer, { address, abi, functionName: "deal", args: [players] }, `deal ${r}`);
    const fheOps = receipt.logs.filter((l) => l.address.toLowerCase() === ZAMA_SEPOLIA.coprocessor.toLowerCase()).length;
    const aclEvents = receipt.logs.filter((l) => l.address.toLowerCase() === ZAMA_SEPOLIA.acl.toLowerCase()).length;
    log(`deal ${r}: ${fheOps} coprocessor events, ${aclEvents} ACL events, ${receipt.gasUsed} gas (Sepolia tx cap 16,777,216)`);

    const handles = (await Promise.all(
      Array.from({ length: 15 }, (_, i) => read({ address, abi, functionName: "cardOf", args: [i] })),
    )) as Hex[];
    const mine = (from: number, to: number) => handles.slice(from, to).map((h) => ({ encryptedValue: h, contractAddress: address }));
    const outD = await retry("deployer cards", () => sdkD.decryption.decryptValues(mine(0, 7)));
    const outK = await retry("keeper cards", () => sdkK.decryption.decryptValues(mine(7, 14)));
    const cards = handles.slice(0, 14).map((h, i) => Number(clear(i < 7 ? outD : outK, h) as bigint));

    const wolves = cards.map((c, i) => (c > 0 ? i : -1)).filter((i) => i >= 0);
    log(`deal ${r}: visible cards ${cards.join(" ")}  | bot seat hidden`);
    const valid =
      (wolves.length === 2 && cards[wolves[0]] === wolves[1] + 1 && cards[wolves[1]] === wolves[0] + 1) ||
      (wolves.length === 1 && cards[wolves[0]] === BOT + 1);
    check(valid, `deal ${r}: exactly 2 wolves who know each other (${wolves.length === 2 ? `seats ${wolves.join(" & ")}` : `seat ${wolves[0]} & the bot`})`);

    const botRead = await sdkD.decryption
      .decryptValues([{ encryptedValue: handles[BOT], contractAddress: address }])
      .then(() => true)
      .catch(() => false);
    check(!botRead, `deal ${r}: the deployer cannot read the bot's card`);
    const crossRead = await sdkK.decryption
      .decryptValues([{ encryptedValue: handles[0], contractAddress: address }])
      .then(() => true)
      .catch(() => false);
    check(!crossRead, `deal ${r}: the keeper cannot read seat 0's card`);
  }
} finally {
  finish(sdkD, sdkK);
}

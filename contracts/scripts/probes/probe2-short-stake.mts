// Probe 2 on Sepolia: stake real cUSDT into a seat.
//   wrong amount (7)  -> refunded, no seat
//   exactly 10        -> seated, pot holds 10
//   short (has 4)     -> nothing moves, no seat
//   node scripts/probes/probe2-short-stake.mts
import { parseAbi, type Address, type Hex, type PrivateKeyAccount } from "viem";
import { CUSDT, TEST_USDT } from "../../../shared/src/sepolia.ts";
import { account, artifact, check, clear, deployments, finish, log, read, retry, send, zama } from "./lib.mts";

const probe = deployments().ProbeStake;
if (!probe) throw new Error("Deploy first: node scripts/probes/deploy-probes.mts");
const { abi } = artifact("ProbeStake");
const usdtAbi = parseAbi([
  "function mint(address to, uint256 amount)",
  "function approve(address spender, uint256 amount) returns (bool)",
  "function balanceOf(address) view returns (uint256)",
]);
const cusdtAbi = parseAbi([
  "function wrap(address to, uint256 amount)",
  "function confidentialBalanceOf(address) view returns (bytes32)",
  "function confidentialTransferAndCall(address to, bytes32 encryptedAmount, bytes inputProof, bytes data) returns (bytes32)",
]);
const usd = (n: number) => BigInt(n) * 1_000_000n;

const alice = account("DEPLOYER_PRIVATE_KEY");
const bob = account("KEEPER_PRIVATE_KEY");
const sdks = new Map([alice, bob].map((a) => [a.address, zama(a)]));

async function balance(who: PrivateKeyAccount): Promise<bigint> {
  const handle = (await read({ address: CUSDT, abi: cusdtAbi, functionName: "confidentialBalanceOf", args: [who.address] })) as Hex;
  if (/^0x0+$/.test(handle)) return 0n;
  const out = await retry("balance decrypt", () =>
    sdks.get(who.address)!.decryption.decryptValues([{ encryptedValue: handle, contractAddress: CUSDT }]),
  );
  return clear(out, handle) as bigint;
}

/** Brings `who`'s cUSDT balance to exactly `target` by minting test USDT and wrapping it. */
async function topUp(who: PrivateKeyAccount, target: bigint, name: string) {
  const have = await balance(who);
  if (have > target) throw new Error(`${name} already holds ${have} cUSDT units; this probe needs ${target}. Use a fresh wallet.`);
  const need = target - have;
  if (need === 0n) return;
  await send(who, { address: TEST_USDT, abi: usdtAbi, functionName: "mint", args: [who.address, need] }, `${name}: mint ${need} test USDT`);
  await send(who, { address: TEST_USDT, abi: usdtAbi, functionName: "approve", args: [CUSDT, need] }, `${name}: approve cUSDT`);
  await send(who, { address: CUSDT, abi: cusdtAbi, functionName: "wrap", args: [who.address, need] }, `${name}: wrap into cUSDT`);
}

async function stake(who: PrivateKeyAccount, amount: bigint, name: string): Promise<boolean> {
  const sdk = sdks.get(who.address)!;
  const enc = await sdk.encrypt({ values: [{ value: amount, type: "euint64" }], contractAddress: CUSDT, userAddress: who.address });
  await send(
    who,
    { address: CUSDT, abi: cusdtAbi, functionName: "confidentialTransferAndCall", args: [probe as Address, enc.encryptedValues[0], enc.inputProof, "0x"] },
    `${name}: stake ${amount} (encrypted)`,
  );
  const [ok, open] = (await read({ address: probe, abi, functionName: "pendingOf", args: [who.address] })) as [Hex, boolean];
  if (!open) throw new Error("stake did not register");
  const opened = await retry("seat check decrypt", () => sdk.decryption.decryptPublicValues([ok]));
  log(`${name}: "was it exactly 10?" -> ${clear(opened.clearValues, ok)}`);
  await send(alice, { address: probe, abi, functionName: "confirmSeat", args: [who.address, opened.abiEncodedClearValues, opened.decryptionProof] }, `confirm ${name}`);
  return (await read({ address: probe, abi, functionName: "seated", args: [who.address] })) as boolean;
}

console.log(`Probe 2: the short stake  (contract ${probe})`);
console.log(`  alice = ${alice.address}, bob = ${bob.address}`);
try {
  await topUp(alice, usd(25), "alice");
  await topUp(bob, usd(4), "bob");
  log(`alice holds ${await balance(alice)}, bob holds ${await balance(bob)} (cUSDT units, 6 decimals)`);

  check((await stake(alice, usd(7), "alice")) === false, "alice staking 7: no seat");
  check((await balance(alice)) === usd(25), "alice's 7 came back (balance 25)");

  check((await stake(alice, usd(10), "alice")) === true, "alice staking exactly 10: seated");
  check((await balance(alice)) === usd(15), "alice paid exactly 10 (balance 15)");

  check((await stake(bob, usd(10), "bob")) === false, "bob staking 10 while holding 4: no seat");
  check((await balance(bob)) === usd(4), "bob's 4 never moved (balance 4)");

  const r = await send(alice, { address: probe, abi, functionName: "revealPot" }, "reveal pot");
  void r;
  const potHandle = (await read({ address: CUSDT, abi: cusdtAbi, functionName: "confidentialBalanceOf", args: [probe] })) as Hex;
  const pot = await retry("pot decrypt", () => sdks.get(alice.address)!.decryption.decryptPublicValues([potHandle]));
  check(clear(pot.clearValues, potHandle) === usd(10), `pot holds exactly one stake (${clear(pot.clearValues, potHandle)})`);
  const seated = (await read({ address: probe, abi, functionName: "seatedCount" })) as bigint;
  const refused = (await read({ address: probe, abi, functionName: "refusedCount" })) as bigint;
  check(seated === 1n && refused === 2n, `1 seated, 2 refused (got ${seated}, ${refused})`);
} finally {
  finish(...sdks.values());
}

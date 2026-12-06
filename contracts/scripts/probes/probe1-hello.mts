// Probe 1 on Sepolia: encrypt -> store -> user-decrypt -> open -> prove with KMS signatures.
//   node scripts/probes/probe1-hello.mts
import { encodeAbiParameters, type Hex } from "viem";
import { account, artifact, check, clear, deployments, finish, isZeroHandle, lastWrite, log, pub, read, retry, secs, send, zama } from "./lib.mts";

const me = account("DEPLOYER_PRIVATE_KEY");
const address = deployments().ProbeHello;
if (!address) throw new Error("Deploy first: node scripts/probes/deploy-probes.mts");
const { abi } = artifact("ProbeHello");
const sdk = zama(me);
const SECRET = 424242n;

console.log(`Probe 1: hello FHE  (contract ${address}, player ${me.address})`);
try {
  let t0 = Date.now();
  const enc = await sdk.encrypt({ values: [{ value: SECRET, type: "euint64" }], contractAddress: address, userAddress: me.address });
  log(`encrypted ${SECRET} in ${secs(t0)}`);
  await send(me, { address, abi, functionName: "store", args: [enc.encryptedValues[0], enc.inputProof] }, "store");
  const handle = (await read({ address, abi, functionName: "secret" })) as Hex;
  if (isZeroHandle(handle)) throw new Error("read an empty handle after store");

  t0 = Date.now();
  const mine = await retry("user decrypt", () => sdk.decryption.decryptValues([{ encryptedValue: handle, contractAddress: address }]));
  log(`user decrypt took ${secs(t0)}`);
  check(clear(mine, handle) === SECRET, `owner reads ${SECRET} privately`);

  await send(me, { address, abi, functionName: "reveal" }, "reveal");
  t0 = Date.now();
  const opened = await retry("public decrypt", () => sdk.decryption.decryptPublicValues([handle]));
  log(`public decrypt took ${secs(t0)}`);
  check(clear(opened.clearValues, handle) === SECRET, "anyone can now read it");

  const forged = encodeAbiParameters([{ type: "uint64" }], [SECRET + 1n]);
  const forgedRejected = await pub
    .simulateContract({ address, abi, functionName: "prove", args: [forged, opened.decryptionProof], account: me, ...lastWrite() })
    .then(() => false)
    .catch(() => true);
  check(forgedRejected, "a forged value with the real proof is rejected on chain");

  await send(me, { address, abi, functionName: "prove", args: [opened.abiEncodedClearValues, opened.decryptionProof] }, "prove");
  const proven = (await read({ address, abi, functionName: "provenValue" })) as bigint;
  check(proven === SECRET, `contract accepted the KMS-signed value (${proven})`);
} finally {
  finish(sdk);
}

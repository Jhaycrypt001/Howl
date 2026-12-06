// One encryption worker for e2e-sepolia.mts. It holds no keys: encrypting an input only needs Zama's
// public key and the (contract, user) pair the proof is bound to, so this SDK session has no signer.
// Encrypting is CPU-bound on the calling thread (~20 s of CPU for the zero-knowledge proof), so
// e2e-sepolia.mts runs a few of these side by side to keep up with 15 players.
//
// Messages in:  { id, values: [{ value: string, type }], contract, user }
// Messages out: { ready, ms } once warm, then { id, handles, inputProof, ms } or { id, error }.
import { createConfig, ZamaSDK } from "@zama-fhe/sdk";
import { sepolia as sepoliaFhe } from "@zama-fhe/sdk/chains";
import { node } from "@zama-fhe/sdk/node";
import { ViemProvider } from "@zama-fhe/sdk/viem";
import { createPublicClient, http, type Address, type Hex } from "viem";
import { sepolia } from "viem/chains";

process.env.NODE_TLS_REJECT_UNAUTHORIZED = "1";
const RPC = process.env.SEPOLIA_RPC_URL || "https://ethereum-sepolia-rpc.publicnode.com";

type Job = { id: number; values: { value: string; type: "euint8" | "euint64" }[]; contract: Address; user: Address };

const publicClient = createPublicClient({ chain: sepolia, transport: http(RPC) });
const chain = { ...sepoliaFhe, network: RPC } as const;
const sdk = new ZamaSDK(
  createConfig({
    chains: [chain],
    provider: new ViemProvider({ publicClient }),
    relayers: { [chain.id]: node() },
  }),
);

const reply = (m: unknown) => process.send!(m);

async function encrypt(job: Omit<Job, "id">) {
  const t0 = Date.now();
  const out = await sdk.encrypt({
    values: job.values.map((v) => ({ value: BigInt(v.value), type: v.type })),
    contractAddress: job.contract,
    userAddress: job.user,
  });
  return { handles: out.encryptedValues as Hex[], inputProof: out.inputProof as Hex, ms: Date.now() - t0 };
}

// The first encrypt fetches Zama's public key and warms the proof code, and takes twice as long.
// Do it now, on a throwaway input nobody will ever submit, so the game's first real one is warm.
const warm = Date.now();
const WARM_ADDR = (process.env.E2E_WARM_ADDRESS || "0x0000000000000000000000000000000000000001") as Address;
encrypt({ values: [{ value: "0", type: "euint8" }], contract: WARM_ADDR, user: WARM_ADDR })
  .then(() => reply({ ready: true, ms: Date.now() - warm, rss: process.memoryUsage().rss }))
  .catch((e) => reply({ ready: false, error: String((e as Error)?.message ?? e) }));

let busy: Promise<void> = Promise.resolve();
process.on("message", (job: Job) => {
  // One at a time: parallel calls in one process only queue behind each other anyway.
  busy = busy.then(async () => {
    try {
      reply({ id: job.id, ...(await encrypt(job)) });
    } catch (e) {
      reply({ id: job.id, error: String((e as Error)?.message ?? e) });
    }
  });
});
process.on("disconnect", () => {
  sdk.terminate();
  process.exit(0);
});

// One encryption worker for the bots. It holds NO keys and is given none: encrypting an input needs
// only Zama's public key and the (contract, user) pair the proof is bound to, so this SDK session has
// no signer at all. The parent strips every secret from this process's environment before forking it.
//
// Encrypting is CPU-bound on the calling thread (11-25 s of CPU for the zero-knowledge proof on the
// dev PC), which is why it lives in a child process: the server's own event loop stays free to serve
// players while a bot's proof is being made.
//
// Messages in:  { id, values: [{ value: string, type }], contract, user }
// Messages out: { ready, ms, rss } once warm, then { id, handles, inputProof, ms } or { id, error }.
import { createConfig, ZamaSDK } from "@zama-fhe/sdk";
import { sepolia as sepoliaFhe } from "@zama-fhe/sdk/chains";
import { node } from "@zama-fhe/sdk/node";
import { ViemProvider } from "@zama-fhe/sdk/viem";
import { createPublicClient, fallback, http, type Address, type Hex } from "viem";
import { sepolia } from "viem/chains";

// The machine this was built on sets NODE_TLS_REJECT_UNAUTHORIZED=0 globally. Not in here.
process.env.NODE_TLS_REJECT_UNAUTHORIZED = "1";

const rpcs = (process.env.SEPOLIA_RPC_URLS || process.env.SEPOLIA_RPC_URL || "https://ethereum-sepolia-rpc.publicnode.com")
  .split(",")
  .map((u) => u.trim())
  .filter(Boolean);

type Job = { id: number; values: { value: string; type: "euint8" | "euint64" }[]; contract: Address; user: Address };

const publicClient = createPublicClient({ chain: sepolia, transport: fallback(rpcs.map((u) => http(u))) });
const fheChain = { ...sepoliaFhe, id: sepolia.id };
const sdk = new ZamaSDK(
  createConfig({
    chains: [fheChain],
    provider: new ViemProvider({ publicClient }),
    relayers: { [fheChain.id]: node() },
  }),
);

const reply = (m: unknown) => process.send?.(m);

async function encrypt(job: Omit<Job, "id">) {
  const t0 = Date.now();
  const out = await sdk.encrypt({
    values: job.values.map((v) => ({ value: BigInt(v.value), type: v.type })),
    contractAddress: job.contract,
    userAddress: job.user,
  });
  return { handles: out.encryptedValues as Hex[], inputProof: out.inputProof as Hex, ms: Date.now() - t0 };
}

// The first encrypt fetches Zama's public key and warms the proof code, and takes about twice as
// long. Do it now on a throwaway input bound to address 0x…01, which nobody can ever submit.
const warm = Date.now();
const WARM = "0x0000000000000000000000000000000000000001" as Address;
encrypt({ values: [{ value: "0", type: "euint8" }], contract: WARM, user: WARM })
  .then(() => reply({ ready: true, ms: Date.now() - warm, rss: process.memoryUsage().rss }))
  .catch((e) => reply({ ready: false, error: String((e as Error)?.message ?? e) }));

let busy: Promise<void> = Promise.resolve();
process.on("message", (job: Job) => {
  // One at a time: parallel calls in one process only queue behind each other on the same thread.
  busy = busy.then(async () => {
    try {
      reply({ id: job.id, ...(await encrypt(job)) });
    } catch (e) {
      reply({ id: job.id, error: String((e as Error)?.message ?? e) });
    }
  });
});
process.on("disconnect", () => {
  try {
    sdk.terminate();
  } catch {
    // already gone
  }
  process.exit(0);
});

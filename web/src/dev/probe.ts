// Development only: times one accusation's encryption in this browser, with no wallet and no
// transaction. main.tsx loads it only when Vite builds in development mode, so it never ships.
//
// It answers one question: how long does a player's browser take to encrypt a seat number? A seal
// has to be encrypted, sent and included inside its Moon, so this number decides whether a Moon is
// long enough. Nothing is signed and nothing leaves the browser except Zama's own key download and
// its input-proof request, exactly as in a real seal.
import type { Address } from "viem";
import { HOWL_ADDRESS } from "@howl/shared/addresses.ts";
import { publicClient } from "../lib/chain.ts";
import { encryptInput } from "../lib/encrypt.ts";

export interface ProbeResult {
  offload: boolean | "auto" | "ours";
  isolated: boolean;
  cores: number;
  sdkMs: number;
  keyMs: number;
  firstMs: number;
  secondMs: number;
  /** The longest the page's own thread went without running a 50 ms timer during each encrypt:
   *  how long the 3D village would freeze. */
  firstStallMs: number;
  secondStallMs: number;
}

/** Runs `f`, measuring the longest gap between ticks of a 50 ms timer on this thread meanwhile. */
async function stall(f: () => Promise<unknown>): Promise<number> {
  let last = performance.now();
  let worst = 0;
  const tick = setInterval(() => {
    const now = performance.now();
    worst = Math.max(worst, now - last);
    last = now;
  }, 50);
  try {
    await f();
  } finally {
    clearInterval(tick);
    worst = Math.max(worst, performance.now() - last);
  }
  return Math.round(worst);
}

/** `offload` is the SDK's offloadEncrypt: "auto" (what the game uses) encrypts in Zama's worker,
 *  false encrypts on this page's thread with the relayer SDK's own thread pool. */
export async function probeEncrypt(address: Address, offload: boolean | "auto" | "ours" = "auto"): Promise<ProbeResult> {
  if (offload === "ours") return probeOurs(address);
  const [{ ZamaSDK, memoryStorage }, { web }, { createConfig }, { sepolia: fhe }, { createWalletClient, custom }, { sepolia }] =
    await Promise.all([
      import("@zama-fhe/sdk"),
      import("@zama-fhe/sdk/web"),
      import("@zama-fhe/sdk/viem"),
      import("@zama-fhe/sdk/chains"),
      import("viem"),
      import("viem/chains"),
    ]);
  // A wallet that can say which chain and account it is, and refuses everything else.
  const transport = custom({
    request: async ({ method }: { method: string }) => {
      if (method === "eth_chainId") return "0xaa36a7";
      if (method === "eth_accounts" || method === "eth_requestAccounts") return [address];
      throw new Error(`the encryption probe has no wallet (asked for ${method})`);
    },
  });
  const t0 = performance.now();
  const sdk = new ZamaSDK(
    createConfig({
      chains: [fhe],
      publicClient,
      walletClient: createWalletClient({ chain: sepolia, transport, account: address }),
      relayers: { [fhe.id]: web({ offloadEncrypt: offload, offloadTimeouts: { spawn: 120_000 } }) },
      storage: memoryStorage,
    }),
  );
  const t1 = performance.now();
  await sdk.relayer.fetchFheEncryptionKeyBytes();
  const t2 = performance.now();
  const once = () => sdk.encrypt({ values: [{ type: "euint8", value: 7n }], contractAddress: HOWL_ADDRESS, userAddress: address });
  const firstStallMs = await stall(once);
  const t3 = performance.now();
  const secondStallMs = await stall(once);
  const t4 = performance.now();
  sdk.dispose();
  return {
    offload,
    isolated: globalThis.crossOriginIsolated === true,
    cores: navigator.hardwareConcurrency,
    sdkMs: Math.round(t1 - t0),
    keyMs: Math.round(t2 - t1),
    firstMs: Math.round(t3 - t2),
    secondMs: Math.round(t4 - t3),
    firstStallMs,
    secondStallMs,
  };
}

/** The game's own path: Howl's encryption worker (lib/encrypt.ts). Its first encryption includes
 *  loading the SDK into the worker and fetching the key; the page's thread is timed throughout. */
async function probeOurs(address: Address): Promise<ProbeResult> {
  const once = () => encryptInput({ type: "euint8", value: 7n, contract: HOWL_ADDRESS, user: address });
  const t2 = performance.now();
  const firstStallMs = await stall(once);
  const t3 = performance.now();
  const secondStallMs = await stall(once);
  const t4 = performance.now();
  return {
    offload: "ours",
    isolated: globalThis.crossOriginIsolated === true,
    cores: navigator.hardwareConcurrency,
    sdkMs: 0,
    keyMs: 0,
    firstMs: Math.round(t3 - t2),
    secondMs: Math.round(t4 - t3),
    firstStallMs,
    secondStallMs,
  };
}

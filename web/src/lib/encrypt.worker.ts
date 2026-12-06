// The encryption worker: turns a seat number or a stake into a Zama ciphertext and its proof, on a
// thread of its own. See encrypt.ts for why this exists and what the page sends it.
//
// It holds no key and signs nothing. Encrypting an input needs only Zama's public FHE key and the
// (contract, user) pair the proof is bound to, so the SDK in here is given a stand-in wallet that
// can only say which chain it is on.
/// <reference lib="webworker" />
import type { ZamaSDK } from "@zama-fhe/sdk";
import type { Address, Hex } from "viem";
import { publicClient } from "./chain.ts";
import type { EncryptJob, EncryptReply } from "./encrypt.ts";

declare const self: DedicatedWorkerGlobalScope;

/**
 * Zama's relayer checks each proof in one POST, usually in a few seconds. One that hasn't answered
 * in a minute won't: fail it, so the page can try again, rather than wait on it forever. Only
 * POSTs: the public key is a 50 MB GET that a slow connection may honestly need minutes for.
 */
const RELAYER_POST_MS = 60_000;
const plainFetch = self.fetch.bind(self);
self.fetch = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
  if (method !== "POST") return plainFetch(input, init);
  const limit = AbortSignal.timeout(RELAYER_POST_MS);
  const signal = init?.signal && "any" in AbortSignal ? AbortSignal.any([init.signal, limit]) : (init?.signal ?? limit);
  return plainFetch(input, { ...init, signal });
};

/** Never used to sign: the stand-in wallet refuses everything but its chain and account. */
const NOBODY = "0x0000000000000000000000000000000000000001" as Address;

let sdk: Promise<ZamaSDK> | null = null;

function getSdk(): Promise<ZamaSDK> {
  sdk ??= build();
  // A failed build is not kept: the next job tries again.
  sdk.catch(() => {
    sdk = null;
  });
  return sdk;
}

async function build(): Promise<ZamaSDK> {
  const [{ ZamaSDK, memoryStorage }, { web }, { createConfig }, { sepolia: fhe }, { createWalletClient, custom }, { sepolia }] =
    await Promise.all([
      import("@zama-fhe/sdk"),
      import("@zama-fhe/sdk/web"),
      import("@zama-fhe/sdk/viem"),
      import("@zama-fhe/sdk/chains"),
      import("viem"),
      import("viem/chains"),
    ]);
  const transport = custom({
    request: async ({ method }: { method: string }) => {
      if (method === "eth_chainId") return "0xaa36a7";
      if (method === "eth_accounts") return [NOBODY];
      throw new Error(`the encryption worker has no wallet (asked for ${method})`);
    },
  });
  return new ZamaSDK(
    createConfig({
      chains: [fhe],
      publicClient,
      walletClient: createWalletClient({ chain: sepolia, transport, account: NOBODY }),
      // Not Zama's own encrypt worker: this IS the worker, and theirs measured six times slower
      // (see encrypt.ts). The relayer SDK runs here directly, with its own thread pool when the
      // page is cross-origin isolated.
      relayers: { [fhe.id]: web({ offloadEncrypt: false }) },
      storage: memoryStorage,
    }),
  );
}

const post = (m: EncryptReply): void => self.postMessage(m);

/** Loads the SDK and fetches Zama's public key (about 50 MB the first time). No throwaway
 *  encryption: that would cost Zama's relayer a proof check and a phone half a minute of battery,
 *  to save the first real one about ten seconds. */
async function warm(): Promise<void> {
  const t0 = performance.now();
  const s = await getSdk();
  await s.relayer.fetchFheEncryptionKeyBytes();
  post({ ready: true, ms: Math.round(performance.now() - t0), threads: self.crossOriginIsolated === true });
}

// One job at a time: the proof already uses every thread the pool has.
let queue: Promise<void> = Promise.resolve();
let warming: Promise<void> | null = null;

self.onmessage = (ev: MessageEvent<EncryptJob | { load: true } | { warm: true }>) => {
  const m = ev.data;
  if ("load" in m) {
    getSdk().catch(() => undefined);
    return;
  }
  if ("warm" in m) {
    warming ??= warm().catch((e: unknown) => {
      warming = null;
      post({ ready: false, error: messageOf(e) });
    });
    queue = queue.then(() => warming ?? undefined);
    return;
  }
  queue = queue.then(async () => {
    try {
      const s = await getSdk();
      const out = await s.encrypt({
        values: [{ type: m.type, value: BigInt(m.value) }],
        contractAddress: m.contract,
        userAddress: m.user,
      });
      const handle = out.encryptedValues[0] as Hex | undefined;
      if (!handle) throw new Error("Zama's SDK returned no ciphertext.");
      post({ id: m.id, handle, inputProof: out.inputProof as Hex });
    } catch (e) {
      const code = (e as { code?: unknown } | null)?.code;
      post({ id: m.id, error: messageOf(e), ...(typeof code === "string" ? { code } : {}) });
    }
  });
};

function messageOf(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

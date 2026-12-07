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
 * POSTs: the key files are GETs that a slow connection may honestly need minutes for.
 */
const RELAYER_POST_MS = 60_000;
const plainFetch = self.fetch.bind(self);
self.fetch = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
  if (method !== "POST") {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    return KEY_FILE.test(url) ? keyFile(url, init) : plainFetch(input, init);
  }
  const limit = AbortSignal.timeout(RELAYER_POST_MS);
  const signal = init?.signal && "any" in AbortSignal ? AbortSignal.any([init.signal, limit]) : (init?.signal ?? limit);
  return plainFetch(input, { ...init, signal });
};

/**
 * Zama's public key and its CRS (the proof's public parameters, 4.5 MB), as the relayer's /keyurl
 * names them: files on Zama's S3 bucket, one URL per key id. On 2026-12-07 this PC's line fetched
 * the CRS at 24-180 KB/s, three minutes at worst; the worker that was killed for being "stuck"
 * started the download over, and a seal missed its Moon twice. Worse, a download can simply hang:
 * the CRS stopped at 3.17 of 4.57 MB and sat there for fifteen minutes, no error, no bytes.
 *
 * So the file is fetched here, not by the SDK: a stretch of KEY_STALL_MS with no bytes aborts that
 * request and asks again for the rest only (`Range: bytes=N-`, which S3 answers with 206 and Chrome
 * sends without a preflight). Once whole it is kept in the browser's Cache Storage: a new worker, a
 * reload or tomorrow's game reads it from disk. A new key id is a new URL, so a rotated key is
 * simply fetched again.
 */
const KEY_FILE = /^https:\/\/[^/]*zama[^/]*\.amazonaws\.com\/.*\/(PublicKey|CRS)\//;
const KEY_CACHE = "howl-zama-keys-v1";
const KEY_STALL_MS = 15_000;
const KEY_TRIES = 20;

async function keyFile(url: string, init?: RequestInit): Promise<Response> {
  const cache = "caches" in self ? await caches.open(KEY_CACHE).catch(() => null) : null;
  const hit = await cache?.match(url).catch(() => undefined);
  if (hit) return hit;
  const got = await download(url, init?.signal ?? undefined);
  if (got instanceof Response) return got;
  const whole = new Response(got.bytes, { status: 200, headers: { "content-type": got.type, "content-length": String(got.bytes.size) } });
  if (cache) {
    const kind = /\/(PublicKey|CRS)\//.exec(url)?.[1] ?? "";
    await cache
      .put(url, whole.clone())
      .then(async () => {
        // One key of each kind is enough: drop an older key id of the same kind.
        for (const req of await cache.keys()) if (req.url !== url && req.url.includes(`/${kind}/`)) await cache.delete(req);
      })
      .catch(() => undefined);
  }
  return whole;
}

/** The whole file, resumed after every stall; or the server's own answer when it refuses outright
 *  (a 404, say), for the SDK to report. */
async function download(url: string, outer: AbortSignal | undefined): Promise<{ bytes: Blob; type: string } | Response> {
  const parts: Uint8Array[] = [];
  let got = 0;
  let total = 0;
  let type = "application/octet-stream";
  let told = 0;
  let last: unknown = null;
  for (let attempt = 0; attempt < KEY_TRIES; attempt++) {
    if (outer?.aborted) throw outer.reason;
    if (attempt) await new Promise((r) => setTimeout(r, Math.min(1000 * attempt, 5000)));
    const ctl = new AbortController();
    let idle = setTimeout(() => ctl.abort(new Error("no bytes")), KEY_STALL_MS);
    const touch = () => {
      clearTimeout(idle);
      idle = setTimeout(() => ctl.abort(new Error("no bytes")), KEY_STALL_MS);
    };
    const signal = outer && "any" in AbortSignal ? AbortSignal.any([outer, ctl.signal]) : ctl.signal;
    try {
      const res = await plainFetch(url, { signal, ...(got ? { headers: { Range: `bytes=${got}-` } } : {}) });
      if (got && res.status !== 206) {
        // The range wasn't honoured: this answer is the whole file again, from byte 0.
        parts.length = 0;
        got = 0;
      }
      if (res.status === 416) {
        // The range made no sense to the server: start the file over.
        clearTimeout(idle);
        parts.length = 0;
        got = 0;
        total = 0;
        last = new Error("Zama's key server refused the range");
        continue;
      }
      if (!res.ok) {
        clearTimeout(idle);
        if (res.status < 500) return res;
        last = new Error(`Zama's key server answered ${res.status}`);
        continue;
      }
      type = res.headers.get("content-type") ?? type;
      const len = Number(res.headers.get("content-length")) || 0;
      if (!total && len) total = got + len;
      if (!res.body) throw new Error("no body");
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        touch();
        parts.push(value);
        got += value.byteLength;
        const now = performance.now();
        if (now - told > 250) {
          told = now;
          post({ key: { got, total } });
        }
      }
      clearTimeout(idle);
      if (!total || got >= total) {
        post({ key: { got, total: total || got } });
        return { bytes: new Blob(parts as BlobPart[]), type };
      }
      last = new Error("the download ended early");
    } catch (e) {
      clearTimeout(idle);
      if (outer?.aborted) throw e;
      last = e;
    }
  }
  throw last instanceof Error ? last : new Error("Zama's key file didn't finish downloading.");
}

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

/** Loads the SDK and fetches Zama's key files (about 4.6 MB the first time, from Cache Storage after). No throwaway
 *  encryption: that would cost Zama's relayer a proof check and a phone half a minute of battery,
 *  to save the first real one about ten seconds. */
async function warm(): Promise<void> {
  const t0 = performance.now();
  await keys(await getSdk());
  post({ ready: true, ms: Math.round(performance.now() - t0), threads: self.crossOriginIsolated === true });
}

/** The key, fetched once per worker and shared by the warm-up and every job. A failure isn't kept. */
let keyed: Promise<void> | null = null;
function keys(s: ZamaSDK): Promise<void> {
  keyed ??= s.relayer.fetchFheEncryptionKeyBytes().then(
    () => undefined,
    (e: unknown) => {
      keyed = null;
      throw e;
    },
  );
  return keyed;
}

// One job at a time: the proof already uses every thread the pool has.
let queue: Promise<void> = Promise.resolve();
let warming = false;
/** Jobs the page gave up on before they started (their Moon ran out while the key downloaded). */
const cancelled = new Set<number>();

self.onmessage = (ev: MessageEvent<EncryptJob | { load: true } | { warm: true } | { cancel: number }>) => {
  const m = ev.data;
  if ("load" in m) {
    getSdk().catch(() => undefined);
    return;
  }
  if ("cancel" in m) {
    cancelled.add(m.cancel);
    return;
  }
  if ("warm" in m) {
    if (warming) return;
    warming = true;
    warm().catch((e: unknown) => {
      warming = false;
      post({ ready: false, error: messageOf(e) });
    });
    return;
  }
  queue = queue.then(async () => {
    try {
      const s = await getSdk();
      await keys(s);
      // The page's "stuck" clock starts here, not while the key downloads: a slow line is not stuck.
      if (cancelled.delete(m.id)) return;
      post({ id: m.id, started: true });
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

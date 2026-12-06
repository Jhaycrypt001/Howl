// Encrypting an input (a seal's seat number, a stake's amount), on a worker thread of our own.
//
// Why not just `sdk.encrypt` on the page's SDK: Zama's SDK offers two ways to encrypt in a
// browser, and on a two-core laptop (measured 2026-12-04, i5-7200U, headless Chrome) they were:
//
//   Zama's own encrypt worker (the SDK default)      151-200 s a seat number, whatever the headers
//   the relayer SDK called directly                   25-38 s, threads or not
//
// The direct path is the fast one, but on the page's thread it froze the page for 24-30 s at a
// time: the 3D village would stop, and its presence socket would go quiet long enough for the server
// to drop the player. So it runs here, in a worker of ours, and the page stays live while the proof
// is made. Nothing secret crosses: the page sends a value and the (contract, user) pair the proof is
// bound to, and gets back the ciphertext handle and its proof. The wallet stays on the page.
import type { Address, Hex } from "viem";

export type EncType = "euint8" | "euint64";

/** Page to worker. */
export interface EncryptJob {
  id: number;
  type: EncType;
  /** A decimal string: a bigint can't be relied on to survive every browser's structured clone. */
  value: string;
  contract: Address;
  user: Address;
}

/** Worker to page. */
export type EncryptReply =
  | { id: number; handle: Hex; inputProof: Hex }
  | { id: number; error: string; code?: string }
  | { ready: true; ms: number; threads: boolean }
  | { ready: false; error: string };

export interface Encrypted {
  handle: Hex;
  inputProof: Hex;
}

/** A failed encryption. `code` is the SDK's own (ENCRYPTION_FAILED, RELAYER_REQUEST_FAILED, ...),
 *  so callers can word it the same way they word an SDK error. */
export class EncryptError extends Error {
  readonly code: string | undefined;

  constructor(message: string, code?: string) {
    super(message);
    this.code = code;
  }
}

let worker: Worker | null = null;
const waiting = new Map<number, { resolve: (e: Encrypted) => void; reject: (e: Error) => void }>();
let nextId = 1;

/**
 * The longest one encryption may take before its worker is thrown away. Measured 25-60 s on a
 * two-core laptop; a job past this is stuck (a relayer request that never answered, a key fetch
 * that stalled), not slow. Without it a stuck job held the worker forever, and every job queued
 * behind it with it: on 2026-12-04 a seal sat on "Encrypting" for seven minutes and missed its Moon.
 * The server replaces a bot's stuck worker the same way, at 150 s.
 */
export const ENCRYPT_STUCK_MS = 150_000;

/** Throws the worker away, failing every job in it. The next job starts a fresh one. */
function scrap(w: Worker, why: string, code?: string): void {
  if (worker === w) worker = null;
  w.terminate();
  for (const [, job] of waiting) job.reject(new EncryptError(why, code));
  waiting.clear();
}

function spawn(): Worker {
  if (worker) return worker;
  const w = new Worker(new URL("./encrypt.worker.ts", import.meta.url), { type: "module", name: "howl-encrypt" });
  w.onmessage = (ev: MessageEvent<EncryptReply>) => {
    const m = ev.data;
    if (!("id" in m)) return;
    const job = waiting.get(m.id);
    if (!job) return;
    waiting.delete(m.id);
    if ("error" in m) job.reject(new EncryptError(m.error, m.code));
    else job.resolve({ handle: m.handle, inputProof: m.inputProof });
  };
  // The worker died (it failed to load, or ran out of memory): every job in it fails, and the
  // next one starts a fresh worker.
  w.onerror = (ev) => {
    ev.preventDefault();
    scrap(w, "This browser's encryption worker stopped. Try again.");
  };
  worker = w;
  return w;
}

/** Starts the worker and loads Zama's SDK into it, without the 50 MB key: for a player about to
 *  stake, who may still walk away. */
export function loadEncryptor(): void {
  spawn().postMessage({ load: true });
}

/** Starts the worker and has it fetch Zama's public key, so the first encryption only encrypts.
 *  Safe to call often: the worker fetches once. Never signs, never asks the wallet anything. */
export function warmEncryptor(): void {
  spawn().postMessage({ warm: true });
}

/** Encrypts one value for `contract`, bound to `user`: only `user` can submit it, and only to
 *  `contract`. Fails with code ENCRYPT_STUCK after `stuckMs` (default ENCRYPT_STUCK_MS), and the
 *  worker is replaced, so a retry starts clean. */
export function encryptInput(o: { type: EncType; value: bigint; contract: Address; user: Address; stuckMs?: number }): Promise<Encrypted> {
  const id = nextId++;
  const w = spawn();
  return new Promise<Encrypted>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      if (waiting.has(id)) scrap(w, "Encrypting took too long here, so it was stopped. Nothing was sent.", "ENCRYPT_STUCK");
    }, o.stuckMs ?? ENCRYPT_STUCK_MS);
    const done = <T,>(f: (v: T) => void) => (v: T) => {
      window.clearTimeout(timer);
      f(v);
    };
    waiting.set(id, { resolve: done(resolve), reject: done(reject) });
    const job: EncryptJob = { id, type: o.type, value: o.value.toString(), contract: o.contract, user: o.user };
    w.postMessage(job);
  });
}

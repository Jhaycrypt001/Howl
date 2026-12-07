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
  /** The key is in and this job's proof is being made: the stuck clock starts now. */
  | { id: number; started: true }
  /** Zama's key files arriving, the first time in this browser. */
  | { key: KeyProgress }
  | { ready: true; ms: number; threads: boolean }
  | { ready: false; error: string };

export interface KeyProgress {
  got: number;
  /** 0 when the server didn't say. */
  total: number;
}

/** "1.2 of 4.6 MB", or "1.2 MB" when the size isn't known. */
export function keyBytes(k: KeyProgress): string {
  const mb = (n: number) => (n / 1_000_000).toFixed(1);
  return k.total ? `${mb(k.got)} of ${mb(k.total)} MB` : `${mb(k.got)} MB`;
}

/** What an encryption is doing: fetching Zama's key (first time only) or making the proof. */
export type EncryptPhase = { phase: "key"; got: number; total: number } | { phase: "encrypting" };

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

interface Waiting {
  resolve: (e: Encrypted) => void;
  reject: (e: Error) => void;
  /** The worker said the key is in and the proof is being made. */
  started: () => void;
  phase: ((p: EncryptPhase) => void) | undefined;
}

let worker: Worker | null = null;
const waiting = new Map<number, Waiting>();
let nextId = 1;

/**
 * A safety net for a worker that has wedged: the longest one encryption may take, from the moment
 * the key is in, before its worker is thrown away. Without it a wedged job held the worker forever,
 * and every job queued behind it with it.
 *
 * It is NOT a measure of slow. Once the key is in, the work is CPU (parse the key, make the proof)
 * plus one relayer request, which the worker cuts off itself at RELAYER_POST_MS. On a busy two-core
 * laptop the CPU part took 139 s on 2026-12-07; a 150 s clock here killed it and the retry paid the
 * same 139 s again. A seal is bounded by its Moon instead (`deadlineMs`).
 *
 * The key download is not on this clock either: on 2026-12-07 a 4.5 MB key file took three minutes on
 * this PC's line, and an earlier version of this clock killed the worker mid-download.
 */
export const ENCRYPT_STUCK_MS = 600_000;

/** The longest a job waits for Zama's key before it is given up (the worker keeps downloading). */
export const KEY_WAIT_MS = 600_000;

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
    if ("key" in m) {
      for (const [, job] of waiting) job.phase?.({ phase: "key", ...m.key });
      return;
    }
    if (!("id" in m)) return;
    const job = waiting.get(m.id);
    if (!job) return;
    if ("started" in m) {
      job.started();
      return;
    }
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

/** Starts the worker and loads Zama's SDK into it, without the key files (4.6 MB): for a player about to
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
 *  `contract`.
 *
 *  - `stuckMs` (default ENCRYPT_STUCK_MS) runs from the moment the key is in. Past it the job fails
 *    with ENCRYPT_STUCK and the worker is replaced, so a retry starts clean (and reads the key from
 *    Cache Storage, not the network).
 *  - `deadlineMs` (default KEY_WAIT_MS) runs from now. If it passes while the key is still
 *    downloading, the job fails with KEY_SLOW but the worker is kept, so the download carries on
 *    for the next try. If it passes once the proof is being made, the job fails with ENCRYPT_SLOW
 *    and the worker is replaced (this device was still working when the caller's time ran out).
 *  - `onPhase` hears the key's progress (first time in this browser only) and the switch to the proof. */
export function encryptInput(o: {
  type: EncType;
  value: bigint;
  contract: Address;
  user: Address;
  stuckMs?: number;
  deadlineMs?: number;
  onPhase?: (p: EncryptPhase) => void;
}): Promise<Encrypted> {
  const id = nextId++;
  const w = spawn();
  return new Promise<Encrypted>((resolve, reject) => {
    let started = false;
    let stuck = 0;
    const deadline = window.setTimeout(() => {
      if (!waiting.has(id)) return;
      if (started) {
        scrap(w, "This browser was still encrypting when time ran out. Nothing was sent.", "ENCRYPT_SLOW");
        return;
      }
      waiting.delete(id);
      window.clearTimeout(stuck);
      w.postMessage({ cancel: id });
      reject(new EncryptError("Zama's key is still downloading on this connection. Nothing was sent.", "KEY_SLOW"));
    }, o.deadlineMs ?? KEY_WAIT_MS);
    const done = <T,>(f: (v: T) => void) => (v: T) => {
      window.clearTimeout(deadline);
      window.clearTimeout(stuck);
      f(v);
    };
    waiting.set(id, {
      resolve: done(resolve),
      reject: done(reject),
      started: () => {
        if (started) return;
        started = true;
        o.onPhase?.({ phase: "encrypting" });
        stuck = window.setTimeout(() => {
          if (waiting.has(id)) scrap(w, "Encrypting took too long here, so it was stopped. Nothing was sent.", "ENCRYPT_STUCK");
        }, o.stuckMs ?? ENCRYPT_STUCK_MS);
      },
      phase: o.onPhase,
    });
    const job: EncryptJob = { id, type: o.type, value: o.value.toString(), contract: o.contract, user: o.user };
    w.postMessage(job);
  });
}

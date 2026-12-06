// The bots' encrypted inputs, made in bulk ahead of time.
//
// Encrypting an input for Zama means building a zero-knowledge proof, and on this machine that is
// 10-12 seconds of one core whether the input holds 1 value or 120. So a bot never encrypts one
// value at a time. It encrypts a "sheet":
//
//   * a STAKE sheet: 8 copies of "10 cUSDT", bound to (cUSDT, bot). One per seat taken.
//   * a PICK sheet: 6 slots, each holding every seat number 0-14 once, in a secret shuffled order,
//     bound to (Howl, bot). One slot per accusation.
//
// Why the shuffle: an input proof carries its whole list of handles, and the handle a seal uses
// says where in that list it sits. If slot k held seats 0..14 in order, the position would give the
// accusation away to anyone reading the transaction. Shuffled, the position means nothing, and the
// order lives only in this server's database. Each slot is used once and then abandoned, so two
// accusations are never drawn from one shuffle.
//
// The Zama input verifier keeps nothing between transactions, so one proof can serve each of its
// handles in a different transaction. A sheet is still thrown away after BOT_SHEET_TTL_HOURS:
// nobody promises how long the coprocessor keeps an unused ciphertext.
//
// The encrypting itself happens in child processes (./encrypt-worker.ts) that hold no keys, so the
// server keeps answering players while a proof is being built.
import { fork, type ChildProcess } from "node:child_process";
import { randomInt } from "node:crypto";
import { fileURLToPath } from "node:url";
import type { Address, Hex } from "viem";
import { CUSDT } from "@howl/shared/sepolia.ts";
import { SEATS, STAKE } from "@howl/shared/rules.ts";
import { config } from "../config.ts";
import { all, now, one, run, tx } from "../db.ts";
import { log } from "../log.ts";

const logs = log.child("bots:sheets");

function envNum(name: string, fallback: number): number {
  const v = Number(process.env[name]?.trim());
  return Number.isFinite(v) && v > 0 ? v : fallback;
}

export const STAKES_PER_SHEET = 8;
export const PICK_SLOTS = 6;
const SHEET_TTL_SECS = envNum("BOT_SHEET_TTL_HOURS", 24) * 3600;
/** How long one encryption may take before its worker is presumed stuck and replaced. */
const JOB_TIMEOUT_MS = envNum("BOT_ENCRYPT_TIMEOUT_MS", 150_000);
/** Workers are stopped after this long with nothing to do; each holds ~230 MB. */
const IDLE_STOP_MS = envNum("BOT_ENCRYPT_IDLE_MS", 10 * 60_000);

// ── The worker pool ──────────────────────────────────────────────────────────────────────────────

type EncValue = { value: string; type: "euint8" | "euint64" };
interface Encrypted {
  handles: Hex[];
  inputProof: Hex;
  ms: number;
}
/** 0 = a player is waiting on this; 1 = stocking up ahead of time. */
type Prio = 0 | 1;

interface Job {
  id: number;
  values: EncValue[];
  contract: Address;
  user: Address;
  prio: Prio;
  tries: number;
  resolve: (e: Encrypted) => void;
  reject: (e: Error) => void;
}

interface Worker {
  child: ChildProcess;
  ready: boolean;
  job: Job | null;
  timer: NodeJS.Timeout | null;
  startedAt: number;
}

const WORKER_FILE = fileURLToPath(new URL("./encrypt-worker.ts", import.meta.url));

/** The worker gets the RPC list and nothing secret: no key, no phrase, no API key. */
function workerEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (/KEY|MNEMONIC|SECRET|PASSWORD|TOKEN/i.test(k)) continue;
    env[k] = v;
  }
  env.SEPOLIA_RPC_URLS = config.rpcUrls.join(",");
  return env;
}

/** The parent's node flags, minus any that would load .env back into the child. */
function workerArgv(): string[] {
  return process.execArgv.filter((a) => !/^--env-file/.test(a) && !/^--watch/.test(a) && !/^--inspect/.test(a));
}

class EncryptPool {
  readonly size = Math.max(1, Math.min(4, envNum("BOT_ENCRYPT_WORKERS", 2)));
  private workers: Worker[] = [];
  private queue: Job[] = [];
  private nextId = 1;
  private lastUsed = Date.now();
  done = 0;
  failed = 0;
  lastMs: number | null = null;
  lastError: string | null = null;

  constructor() {
    const t = setInterval(() => this.reapIdle(), 60_000);
    t.unref();
  }

  encrypt(values: EncValue[], contract: Address, user: Address, prio: Prio): Promise<Encrypted> {
    return new Promise((resolve, reject) => {
      this.queue.push({ id: this.nextId++, values, contract, user, prio, tries: 0, resolve, reject });
      this.lastUsed = Date.now();
      this.pump();
    });
  }

  status() {
    return {
      workers: this.workers.length,
      ready: this.workers.filter((w) => w.ready).length,
      busy: this.workers.filter((w) => w.job).length,
      max: this.size,
      waiting: this.queue.filter((j) => j.prio === 0).length,
      stocking: this.queue.filter((j) => j.prio === 1).length,
      done: this.done,
      failed: this.failed,
      lastMs: this.lastMs,
      lastError: this.lastError,
    };
  }

  /** How many urgent jobs are queued or running: the stocker stays out of the way while any are. */
  urgentLoad(): number {
    return this.queue.filter((j) => j.prio === 0).length + this.workers.filter((w) => w.job?.prio === 0).length;
  }

  private spawn(): void {
    const child = fork(WORKER_FILE, [], { env: workerEnv(), execArgv: workerArgv(), stdio: ["ignore", "inherit", "inherit", "ipc"] });
    const w: Worker = { child, ready: false, job: null, timer: null, startedAt: Date.now() };
    this.workers.push(w);
    child.on("message", (m: { ready?: boolean; ms?: number; rss?: number; error?: string; id?: number; handles?: Hex[]; inputProof?: Hex }) => {
      if (m.ready !== undefined && m.id === undefined) {
        if (m.ready) {
          w.ready = true;
          logs.info("an encryption worker is warm", { ms: m.ms, rssMb: Math.round((m.rss ?? 0) / 1e6) });
        } else {
          this.lastError = `worker warm-up failed: ${m.error}`;
          logs.warn("an encryption worker failed to warm up", { err: m.error });
          child.kill();
        }
        this.pump();
        return;
      }
      const job = w.job;
      if (!job || m.id !== job.id) return;
      this.release(w);
      if (m.error || !m.handles || !m.inputProof) {
        this.failed++;
        this.lastError = (m.error ?? "no handles came back").slice(0, 200);
        if (job.tries < 2) {
          job.tries++;
          this.queue.unshift(job);
        } else job.reject(new Error(`encrypting failed: ${this.lastError}`));
      } else {
        this.done++;
        this.lastMs = m.ms ?? null;
        job.resolve({ handles: m.handles, inputProof: m.inputProof, ms: m.ms ?? 0 });
      }
      this.pump();
    });
    child.on("exit", (code) => {
      this.workers = this.workers.filter((x) => x !== w);
      if (w.timer) clearTimeout(w.timer);
      const job = w.job;
      w.job = null;
      if (job) {
        // The worker died under a job: try it once more on a fresh one.
        this.failed++;
        if (job.tries < 2) {
          job.tries++;
          this.queue.unshift(job);
        } else job.reject(new Error(`the encryption worker stopped (code ${code})`));
      }
      this.pump();
    });
  }

  private release(w: Worker): void {
    if (w.timer) clearTimeout(w.timer);
    w.timer = null;
    w.job = null;
  }

  private pump(): void {
    if (!this.queue.length) return;
    // Start workers up to the pool size while there is queued work.
    while (this.workers.length < this.size && this.workers.length < this.queue.length + this.workers.filter((w) => w.job).length) this.spawn();
    for (const w of this.workers) {
      if (!w.ready || w.job) continue;
      const job = this.pick();
      if (!job) return;
      w.job = job;
      w.timer = setTimeout(() => {
        logs.warn("an encryption took too long; replacing its worker", { ms: JOB_TIMEOUT_MS });
        w.child.kill();
      }, JOB_TIMEOUT_MS);
      w.child.send({ id: job.id, values: job.values, contract: job.contract, user: job.user });
    }
  }

  /** The next job to run: urgent first. A stocking job never takes the last free worker when the
   *  pool has more than one, so a player's request never waits behind a stocking one. */
  private pick(): Job | null {
    const urgent = this.queue.findIndex((j) => j.prio === 0);
    if (urgent >= 0) return this.queue.splice(urgent, 1)[0]!;
    const stockingNow = this.workers.filter((w) => w.job?.prio === 1).length;
    if (this.size > 1 && stockingNow >= this.size - 1) return null;
    const i = this.queue.findIndex((j) => j.prio === 1);
    return i >= 0 ? this.queue.splice(i, 1)[0]! : null;
  }

  private reapIdle(): void {
    if (this.queue.length || this.workers.some((w) => w.job)) return;
    if (Date.now() - this.lastUsed < IDLE_STOP_MS) return;
    if (this.workers.length) logs.info("stopping idle encryption workers", { count: this.workers.length });
    for (const w of this.workers) w.child.disconnect();
  }

  stop(): void {
    for (const w of this.workers) {
      try {
        w.child.disconnect();
      } catch {
        w.child.kill();
      }
    }
    for (const j of this.queue) j.reject(new Error("the server is stopping"));
    this.queue = [];
  }
}

export const pool = new EncryptPool();

// ── Sheets ───────────────────────────────────────────────────────────────────────────────────────

export type SheetKind = "stake" | "pick";

interface SheetRow {
  id: number;
  bot: number;
  kind: SheetKind;
  handles: string;
  proof: string;
  vals: string;
  slots: number;
  used: number;
  created_at: number;
}

/** A shuffle of 0..SEATS-1 from the OS's random source: the one thing that hides a bot's picks. */
function shuffledSeats(): number[] {
  const a = Array.from({ length: SEATS }, (_, i) => i);
  for (let i = a.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [a[i], a[j]] = [a[j]!, a[i]!];
  }
  return a;
}

/** Slots left, across a bot's unexpired sheets of one kind. */
export function slotsLeft(bot: number, kind: SheetKind): number {
  const r = one<{ n: number | null }>("SELECT SUM(slots - used) AS n FROM bot_sheets WHERE bot = ? AND kind = ? AND used < slots AND created_at > ?", bot, kind, now() - SHEET_TTL_SECS);
  return Number(r?.n ?? 0);
}

/** Takes the next unused slot of a bot's oldest live sheet, atomically. Null when there is none. */
function takeSlot(bot: number, kind: SheetKind): { row: SheetRow; slot: number } | null {
  return tx(() => {
    const row = one<SheetRow>(
      "SELECT * FROM bot_sheets WHERE bot = ? AND kind = ? AND used < slots AND created_at > ? ORDER BY id LIMIT 1",
      bot,
      kind,
      now() - SHEET_TTL_SECS,
    );
    if (!row) return null;
    run("UPDATE bot_sheets SET used = used + 1 WHERE id = ?", row.id);
    return { row, slot: row.used };
  });
}

/** Encrypts one sheet and stores it. Same work for the pool whichever kind. */
async function makeSheet(bot: number, user: Address, kind: SheetKind, prio: Prio): Promise<void> {
  let values: EncValue[];
  let vals: unknown;
  let slots: number;
  let contract: Address;
  if (kind === "stake") {
    values = Array.from({ length: STAKES_PER_SHEET }, () => ({ value: STAKE.toString(), type: "euint64" as const }));
    vals = null;
    slots = STAKES_PER_SHEET;
    contract = CUSDT;
  } else {
    const perms = Array.from({ length: PICK_SLOTS }, () => shuffledSeats());
    values = perms.flat().map((v) => ({ value: String(v), type: "euint8" as const }));
    vals = perms;
    slots = PICK_SLOTS;
    contract = config.howl;
  }
  const out = await pool.encrypt(values, contract, user, prio);
  if (out.handles.length !== values.length) throw new Error(`asked for ${values.length} encrypted values and got ${out.handles.length}`);
  run(
    "INSERT INTO bot_sheets (bot, kind, handles, proof, vals, slots, used, created_at) VALUES (?,?,?,?,?,?,0,?)",
    bot,
    kind,
    JSON.stringify(out.handles),
    out.inputProof,
    JSON.stringify(vals),
    slots,
    now(),
  );
  logs.info(`made a ${kind} sheet for bot ${bot}`, { ms: out.ms, values: values.length, urgent: prio === 0 });
}

/** One sheet being made per (bot, kind) at a time: two tables wanting a stake from the same bot
 *  at once share one encryption instead of making two. */
const making = new Map<string, Promise<void>>();

function ensureSheet(bot: number, user: Address, kind: SheetKind, prio: Prio): Promise<void> {
  const key = `${bot}:${kind}`;
  let p = making.get(key);
  if (!p) {
    p = makeSheet(bot, user, kind, prio).finally(() => making.delete(key));
    making.set(key, p);
  }
  return p;
}

/** An encrypted 10 cUSDT, bound to (cUSDT, this bot), ready to stake with. */
export async function stakeFor(bot: number, user: Address): Promise<{ handle: Hex; proof: Hex }> {
  for (let i = 0; i < 3; i++) {
    const t = takeSlot(bot, "stake");
    if (t) return { handle: (JSON.parse(t.row.handles) as Hex[])[t.slot]!, proof: t.row.proof as Hex };
    await ensureSheet(bot, user, "stake", 0);
  }
  throw new Error(`bot ${bot} has no encrypted stake and could not make one`);
}

/** An encrypted accusation of `target` (0-based seat), bound to (Howl, this bot). */
export async function pickFor(bot: number, user: Address, target: number): Promise<{ handle: Hex; proof: Hex }> {
  if (!Number.isInteger(target) || target < 0 || target >= SEATS) throw new Error(`seat ${target} isn't a seat`);
  for (let i = 0; i < 3; i++) {
    const t = takeSlot(bot, "pick");
    if (t) {
      const perms = JSON.parse(t.row.vals) as number[][];
      const at = perms[t.slot]!.indexOf(target);
      return { handle: (JSON.parse(t.row.handles) as Hex[])[t.slot * SEATS + at]!, proof: t.row.proof as Hex };
    }
    await ensureSheet(bot, user, "pick", 0);
  }
  throw new Error(`bot ${bot} has no encrypted accusation and could not make one`);
}

// ── Stocking up ahead of time ────────────────────────────────────────────────────────────────────

/** Keep at least this many slots per bot, so a game never waits on a proof being built. */
const KEEP = { stake: 2, pick: 3 } as const;

/** Starts one sheet for the first bot that's running low. Called every driver tick; does nothing
 *  while a player is waiting on an encryption, or while the pool is already busy stocking. */
export function stockUp(bots: { n: number; address: Address }[]): void {
  if (pool.urgentLoad() > 0) return;
  // Leave a worker free for a player who is waiting, and queue no deeper than the pool can run.
  if (making.size >= Math.max(1, pool.size - 1)) return;
  for (const kind of ["stake", "pick"] as const) {
    for (const b of bots) {
      if (making.has(`${b.n}:${kind}`)) continue;
      if (slotsLeft(b.n, kind) >= KEEP[kind]) continue;
      void ensureSheet(b.n, b.address, kind, 1).catch((e) => logs.warn(`stocking a ${kind} sheet for bot ${b.n} failed`, { err: String(e?.message ?? e).slice(0, 200) }));
      return; // one at a time: stocking is background work
    }
  }
}

/** What's in stock, for /bots/status. */
export function stockSummary(): { stakes: number; picks: number; bots: number } {
  const rows = all<{ kind: string; n: number | null }>(
    "SELECT kind, SUM(slots - used) AS n FROM bot_sheets WHERE used < slots AND created_at > ? GROUP BY kind",
    now() - SHEET_TTL_SECS,
  );
  const of = (k: string) => Number(rows.find((r) => r.kind === k)?.n ?? 0);
  const bots = one<{ n: number }>("SELECT COUNT(DISTINCT bot) AS n FROM bot_sheets WHERE used < slots AND created_at > ?", now() - SHEET_TTL_SECS);
  return { stakes: of("stake"), picks: of("pick"), bots: Number(bots?.n ?? 0) };
}

/** Old sheets are only clutter (and their secret order is no longer needed): drop them. */
export function sweepSheets(): void {
  run("DELETE FROM bot_sheets WHERE created_at < ? OR used >= slots", now() - SHEET_TTL_SECS - 3600);
}

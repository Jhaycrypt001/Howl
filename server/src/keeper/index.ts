// The keeper: the only part of Howl that sends transactions on its own.
//
// Step 2.1 builds the loop and the table cache. Step 2.6 adds the actions -- confirming pending
// seats, beginReveal, decrypt + settle, pay, cancel, abort, and creating scheduled tables.
//
// The loop is deliberately boring: read every open table, decide what is due, do one thing at a
// time. Every transaction it sends is written to keeper_jobs first, so a crash mid-send is
// recoverable and a call that already landed is never sent twice.
import { PHASES, SEATS } from "@howl/shared/rules.ts";
import { nightEnd } from "@howl/shared/clock.ts";
import { config } from "../config.ts";
import { all, now, run, tx } from "../db.ts";
import { keeper, msgOf, readHowl, short, sleep } from "../chain.ts";
import { log } from "../log.ts";
import { ensureFullMoon, FULL_MOON } from "./schedule.ts";

const logk = log.child("keeper");

/** What tableInfo() returns, as viem decodes it. */
export interface TableInfo {
  name: `0x${string}`;
  creator: `0x${string}`;
  phase: number;
  moonSecs: number;
  verified: boolean;
  botsFill: boolean;
  taken: number;
  confirmed: number;
  createdAt: number;
  dealtAt: number;
  moon: number;
  nightEnd: number;
  wolfA: number;
  wolfB: number;
  house: bigint;
}

export const phaseName = (phase: number): string => PHASES[phase] ?? `phase${phase}`;

/** bytes32 -> the table's name. Howl stores names as a padded bytes32. */
export function decodeName(name: string): string {
  const hex = name.startsWith("0x") ? name.slice(2) : name;
  const bytes = Buffer.from(hex, "hex");
  const end = bytes.indexOf(0);
  return bytes.subarray(0, end === -1 ? bytes.length : end).toString("utf8");
}

/** Reads a table from the chain and writes it into the cache the lobby reads. */
export async function syncTable(id: number): Promise<TableInfo> {
  const t = await readHowl<TableInfo>("tableInfo", [BigInt(id)]);
  cacheTable(id, t);
  return t;
}

/** Writes one table's on-chain facts into the cache. */
export function cacheTable(id: number, t: TableInfo): void {
  run(
    `INSERT INTO tables (id, name, creator, phase, moon_secs, verified, bots_fill, taken, confirmed,
                         created_at, dealt_at, night_end, synced_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
     ON CONFLICT(id) DO UPDATE SET
       name = excluded.name, creator = excluded.creator, phase = excluded.phase,
       moon_secs = excluded.moon_secs, verified = excluded.verified, bots_fill = excluded.bots_fill,
       taken = excluded.taken, confirmed = excluded.confirmed, dealt_at = excluded.dealt_at,
       night_end = excluded.night_end, synced_at = excluded.synced_at`,
    id,
    decodeName(t.name),
    t.creator.toLowerCase(),
    t.phase,
    t.moonSecs,
    t.verified ? 1 : 0,
    t.botsFill ? 1 : 0,
    t.taken,
    t.confirmed,
    t.createdAt,
    t.dealtAt,
    t.dealtAt ? nightEnd(t.dealtAt, t.moonSecs) : 0,
    now(),
  );
}

/** Phases that still need the keeper's attention. Settled, Cancelled and Aborted are finished. */
function isLive(phase: number): boolean {
  const name = phaseName(phase);
  return name === "Filling" || name === "Night" || name === "Revealing";
}

/** Writes a job row, or returns null if that exact call is already pending, sent or done. */
export function claimJob(tableId: number, kind: string, arg: string | null): number | null {
  return tx(() => {
    const t = now();
    // An empty string, never NULL. In SQL `NULL != NULL`, so a UNIQUE index treats every NULL as
    // distinct and refuses nothing -- which silently disabled this guard for exactly the calls that
    // carry no argument: beginReveal, settle, cancel and abort. The keeper would have re-sent
    // `beginReveal` on every tick for as long as the table stayed in Night.
    const key = arg ?? "";
    try {
      const r = run(
        "INSERT INTO keeper_jobs (table_id, kind, arg, status, created_at, updated_at) VALUES (?,?,?,'pending',?,?)",
        tableId,
        kind,
        key,
        t,
        t,
      );
      return r.lastInsertRowid;
    } catch {
      // The partial UNIQUE index refused it: this call is already in flight or finished.
      return null;
    }
  });
}

/** True when a call is already pending or done, so nobody needs to start on it. */
export function jobTaken(tableId: number, kind: string, arg: string | null): boolean {
  return !!all("SELECT id FROM keeper_jobs WHERE table_id = ? AND kind = ? AND arg = ? AND status IN ('pending','sent','done') LIMIT 1", tableId, kind, arg ?? "").length;
}

/** The job key for confirming one stake. The seat alone is not enough: a seat whose stake check
 *  failed is freed and can be taken again, and that second stake needs a confirm of its own. Its
 *  stake-check handle is new, so keying on it keeps the two apart. The keeper and the bots both
 *  use this, so whichever claims first confirms, and the other leaves it alone. */
export function confirmJobArg(seat: number, stakeCheck: string): string {
  return `${seat}:${stakeCheck.toLowerCase()}`;
}

export function finishJob(id: number, status: "done" | "failed", fields: { txHash?: string; gasUsed?: bigint; error?: string } = {}): void {
  run(
    "UPDATE keeper_jobs SET status = ?, tx_hash = ?, gas_used = ?, error = ?, attempts = attempts + 1, updated_at = ? WHERE id = ?",
    status,
    fields.txHash ?? null,
    fields.gasUsed === undefined ? null : Number(fields.gasUsed),
    fields.error ?? null,
    now(),
    id,
  );
}

/** One pass over every table the chain knows about. Step 2.6 adds the "and act on it" half. */
export async function tick(): Promise<void> {
  const count = Number(await readHowl<bigint>("tableCount"));
  if (!count) return;

  // Only re-read tables that can still change: a settled table never moves again.
  const finished = new Set(
    all<{ id: number }>("SELECT id FROM tables WHERE phase NOT IN (1,2,3)").map((r) => r.id),
  );
  const live: { id: number; info: TableInfo }[] = [];
  for (let id = 1; id <= count; id++) {
    if (finished.has(id)) continue;
    try {
      const info = await syncTable(id);
      if (isLive(info.phase)) live.push({ id, info });
    } catch (e) {
      logk.warn(`could not read table ${id}`, { err: msgOf(e) });
    }
  }
  if (live.length) {
    logk.info("swept", {
      tables: live.length,
      detail: live.map(({ id, info }) => `#${id} ${phaseName(info.phase)} ${info.confirmed}/${SEATS}`).join(" "),
    });
  }
  await act(live);
}

/** Replaced by step 2.6. Here so 2.1 runs end to end on its own. */
let actions: (live: { id: number; info: TableInfo }[]) => Promise<void> = async () => {};

export function setActions(fn: (live: { id: number; info: TableInfo }[]) => Promise<void>): void {
  actions = fn;
}

async function act(live: { id: number; info: TableInfo }[]): Promise<void> {
  await actions(live);
}

/** Starts the loop. Returns the function that stops it. */
export async function startKeeper(): Promise<() => Promise<void>> {
  const who = keeper();
  logk.info("keeper wallet", { address: short(who.address) });
  try {
    ensureFullMoon();
    if (FULL_MOON.on) logk.info(`Full Moon: daily at ${FULL_MOON.atUtc} UTC, bots fill after ${FULL_MOON.holdSecs}s`);
  } catch (e) {
    logk.error("could not put the Full Moon on the schedule", { err: msgOf(e) });
  }

  let stopped = false;
  // Lets a shutdown cut the wait between ticks short, instead of making the operator sit through
  // a full tick interval before the process exits.
  let wake: (() => void) | null = null;

  const pause = (ms: number) =>
    new Promise<void>((resolve) => {
      const t = setTimeout(resolve, ms);
      wake = () => {
        clearTimeout(t);
        resolve();
      };
    });

  const loop = async () => {
    while (!stopped) {
      const started = Date.now();
      try {
        await tick();
      } catch (e) {
        logk.error("tick failed", { err: msgOf(e) });
      }
      if (stopped) break;
      const left = config.keeperTickMs - (Date.now() - started);
      if (left > 0) await pause(left);
    }
  };

  const running = loop();
  logk.info("running", { everyMs: config.keeperTickMs });

  return async () => {
    stopped = true;
    wake?.();
    // A tick can be mid-RPC, and an RPC can take 20 seconds. Don't hold the process open for it:
    // every transaction the keeper sends is recorded in keeper_jobs before it goes out, so the
    // next start picks up whatever this one left in flight.
    await Promise.race([running, sleep(3_000)]);
    logk.info("stopped");
  };
}

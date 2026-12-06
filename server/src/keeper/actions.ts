// What the keeper actually does: the six calls that move a table along without anyone asking.
//
// The rule this file is built around: EVERY ONE OF THESE CALLS IS OPEN TO ANYONE ON CHAIN. The
// keeper is a convenience, not an authority. If it is down, a player can call `beginReveal`,
// `settle`, `pay`, `cancel` or `abort` themselves and the game still finishes. Nothing here is a
// permission the keeper holds -- which is why it is safe to run unattended, and why a bug in this
// file can delay a game but cannot take anyone's money.
//
// Each action follows the same four steps:
//   1. Decide from the CHAIN's own state whether the call is due. Never from our cache alone.
//   2. Claim a job row, which is what stops the same call going out twice. The unique index does
//      the work: a second claim for the same (table, kind, arg) returns null and we skip.
//   3. Send, with a gas floor where an estimate cannot see the real path.
//   4. Record the outcome, and re-read the table so the next tick sees the truth.
//
// One action per table per tick, deliberately. A table that needs three things gets them over
// three ticks, which keeps a single stuck table from starving the other fourteen, keeps one nonce
// in flight at a time, and makes the log readable.
import { FILL_TIMEOUT_SECS, SEATS, SEAT_STATES, SETTLE_TIMEOUT_SECS, formatCusdt } from "@howl/shared/rules.ts";
import { nightEnd } from "@howl/shared/clock.ts";
import { all, one, run } from "../db.ts";
import { keeper, msgOf, pub, readHowl, sendHowl } from "../chain.ts";
import { log } from "../log.ts";
import { publicDecrypt } from "./decrypt.ts";
import { claimJob, confirmJobArg, finishJob, jobTaken, phaseName, syncTable, type TableInfo } from "./index.ts";
import { openDue } from "./schedule.ts";
import type { Hex } from "viem";

const loga = log.child("keeper:act");

/** Gas floors for the calls whose real path an estimate cannot see.
 *
 *  These are not padding. `sendHowl` already pads every estimate by 20%. These exist because an
 *  estimate prices only the branch the CURRENT state takes, and two of these calls do far more
 *  work than the state at estimate time implies:
 *
 *    * The 15th `confirmSeat` DEALS THE CARDS in the same transaction. The estimate cannot see
 *      that (the confirm has to succeed first), and in Stage 1 it returned 482,792 against a real
 *      7,518,212. Starved FHE code reverts with EMPTY revert data, so without a floor this fails
 *      in the most confusing way available.
 *    * `beginReveal` publishes every ciphertext for the table and measured 5.54M in Stage 1.
 *
 *  Measured in the Stage 1 e2e on real Sepolia, then rounded up. The per-transaction cap is
 *  16,777,216, and `sendHowl` clamps to it.
 */
const GAS_FLOOR = {
  /** An ordinary confirm is ~480k; the 15th deals as well. Floor covers the dealing case. */
  confirmSeat: 9_000_000n,
  beginReveal: 7_000_000n,
  settle: 3_000_000n,
  /** Five seats of cUSDT transfers per batch, measured at ~3.60M. */
  pay: 5_000_000n,
  cancel: 200_000n,
  abort: 200_000n,
} as const;

/** How many seats one `pay` call handles. Stage 1 measured a batch of 5 at ~3.60M gas; 15 in one
 *  call would be near the block limit, and a batch that reverts for size is a table nobody gets
 *  paid from. */
const PAY_BATCH = 5;

/** `SeatState.Empty`: nobody sat here. */
const SEAT_EMPTY = SEAT_STATES.indexOf("Empty");

/** What `seatsOf` returns per seat. */
interface SeatRow {
  player: Hex;
  state: number;
  blind: boolean;
  paid: boolean;
  sealedMask: number;
  owed: bigint;
}

/** A seat's handles, as `handlesOf` returns them: [stakeCheck, card, points, picks[MOONS]]. */
type Handles = readonly [Hex, Hex, Hex, readonly Hex[]];

const isZero = (h: string): boolean => /^0x0*$/.test(h);

/** Chain time, not our clock. A keeper whose clock runs a minute fast would call `beginReveal`
 *  early and collect `NightNotOver` every tick; the node's own timestamp is what the contract
 *  compares against, so it is the only clock worth asking. */
async function chainNow(): Promise<number> {
  const block = await pub().getBlock();
  return Number(block.timestamp);
}

/** Runs one action: claims the job, sends, records. Returns true if it sent something. */
async function doJob(
  tableId: number,
  kind: string,
  arg: string | null,
  fn: string,
  args: readonly unknown[],
  minGas: bigint,
): Promise<boolean> {
  const jobId = claimJob(tableId, kind, arg);
  // null means this exact call is already pending, sent or done. Not an error: the common case is
  // a tick starting while the last one's transaction is still being mined.
  if (jobId === null) return false;

  const label = `${kind}${arg ? ` ${arg}` : ""} on table ${tableId}`;
  let sent: Awaited<ReturnType<typeof sendHowl>>;
  try {
    sent = await sendHowl(keeper(), fn, args, label, { minGas });
  } catch (e) {
    const err = msgOf(e);
    finishJob(jobId, "failed", { error: err });
    // A failed job's row is marked `failed`, which drops out of the unique index, so the next tick
    // may try again. That is what we want for an RPC hiccup. A call that is genuinely not due yet
    // (TooEarlyToCancel, NightNotOver) also lands here -- harmless, because the precondition checks
    // above mean it should be rare, and retrying costs one estimate.
    loga.warn(`could not ${label}`, { err });
    return false;
  }

  // Closed the moment the transaction lands, and NOT inside the try above. Two bugs live in the
  // other arrangement, and the gate check caught both:
  //   * a `syncTable` that threw after a successful send flipped this row from `done` to `failed`,
  //     wiping the record of a transaction that had actually been mined -- so the next tick sent
  //     it again. For `pay` that is a double payment attempt, not a harmless retry.
  //   * and it returned false, so `actOnTable` fell through to the NEXT action and sent a second,
  //     different call on the same table in the same tick.
  // The send succeeded; nothing that happens afterwards can make that untrue.
  finishJob(jobId, "done", { txHash: sent.hash, gasUsed: sent.gasUsed });
  loga.info(`did ${label}`, { gasUsed: sent.gasUsed, hash: sent.hash });

  // Best-effort: refreshing our cache is a convenience for the next tick, which re-reads the chain
  // anyway. A stale row delays a decision by one tick; it never loses a transaction.
  try {
    await syncTable(tableId);
  } catch (e) {
    loga.warn(`${label} landed but the table could not be re-read`, { err: msgOf(e) });
  }
  return true;
}

// ── The six actions ─────────────────────────────────────────────────────────

/** Confirm seats whose stake has been checked but not yet acted on.
 *
 *  A player stakes, the contract records an encrypted "was it exactly 10?", and SOMEBODY has to
 *  hand the KMS-signed answer back. Until that happens the seat sits `Pending` and the table cannot
 *  fill. A player could do it; expecting fifteen strangers to is how a table dies half-full. */
async function confirmPending(id: number, info: TableInfo): Promise<boolean> {
  if (phaseName(info.phase) !== "Filling") return false;

  const seats = await readHowl<readonly SeatRow[]>("seatsOf", [BigInt(id)]);
  const pending = seats
    .map((s, seat) => ({ seat, state: SEAT_STATES[s.state] }))
    .filter((s) => s.state === "Pending");
  if (!pending.length) return false;

  for (const { seat } of pending) {
    // The handle to decrypt is the seat's own stake check, which `take` made publicly decryptable.
    const handles = await readHowl<Handles>("handlesOf", [BigInt(id), seat]);
    const stakeCheck = handles[0];
    if (isZero(stakeCheck)) {
      loga.warn(`seat ${seat} on table ${id} is pending with no stake check`, {});
      continue;
    }
    // A bot confirms its own seat, and claims the job before it decrypts. Don't spend a decrypt on
    // a stake someone is already confirming.
    const arg = confirmJobArg(seat, stakeCheck);
    if (jobTaken(id, "confirmSeat", arg)) continue;
    let opened;
    try {
      opened = await publicDecrypt([stakeCheck], `stake check for seat ${seat} on table ${id}`);
    } catch (e) {
      loga.warn(`could not decrypt the stake check for seat ${seat} on table ${id}`, { err: msgOf(e) });
      continue;
    }
    // Logged either way: a refusal frees the seat, and a player who staked the wrong amount will
    // want to know why their seat vanished.
    const ok = opened.values[0] === 1n;
    loga.info(`stake check on table ${id} seat ${seat}`, { ok });
    // The 15th confirm deals in the same transaction, which is why the floor is 9M and not 600k.
    const did = await doJob(
      id,
      "confirmSeat",
      arg,
      "confirmSeat",
      [BigInt(id), seat, opened.cleartexts, opened.proof],
      GAS_FLOOR.confirmSeat,
    );
    // One send per tick, so a table with fifteen pending seats doesn't hold the loop for a minute.
    if (did) return true;
  }
  return false;
}

/** Moon 3 has set, so publish every ciphertext the settle will need. */
async function beginReveal(id: number, info: TableInfo, at: number): Promise<boolean> {
  if (phaseName(info.phase) !== "Night") return false;
  const end = info.dealtAt ? nightEnd(info.dealtAt, info.moonSecs) : 0;
  // The contract reverts `NightNotOver` before this, so there is nothing to gain by being early.
  if (!end || at < end) return false;
  loga.info(`night is over on table ${id}`, { endedSecsAgo: at - end });
  return doJob(id, "beginReveal", null, "beginReveal", [BigInt(id)], GAS_FLOOR.beginReveal);
}

/** Decrypt the reveal list and settle, which is what decides who is owed what.
 *
 *  The order of the list is the contract's, from `revealHandles`: the two wolves, then -- if anyone
 *  sealed an accusation -- the two finders and one points value per sealing seat. We pass the
 *  cleartexts straight through; the contract checks the KMS signatures itself and does its own
 *  arithmetic with them, so a keeper that passed junk would simply be rejected. */
async function settle(id: number, info: TableInfo): Promise<boolean> {
  if (phaseName(info.phase) !== "Revealing") return false;

  const list = await readHowl<readonly Hex[]>("revealHandles", [BigInt(id)]);
  if (!list.length) {
    loga.warn(`table ${id} is Revealing with an empty reveal list`, {});
    return false;
  }
  let opened;
  try {
    opened = await publicDecrypt([...list], `reveal list for table ${id}`);
  } catch (e) {
    // Worth being loud: the table is stuck here until this succeeds, and after 24 hours past the
    // night's end `abort` becomes callable and refunds everyone, which is the safety net.
    loga.error(`could not decrypt the reveal list for table ${id}`, { err: msgOf(e) });
    return false;
  }
  const [wolfA, wolfB] = opened.values;
  loga.info(`table ${id} reveal decrypted`, { wolves: `${wolfA},${wolfB}`, values: opened.values.length });
  return doJob(id, "settle", null, "settle", [BigInt(id), opened.cleartexts, opened.proof], GAS_FLOOR.settle);
}

/** Send what every seat is owed, five at a time.
 *
 *  Runs after `settle` (winnings) and after `cancel`/`abort` (full refunds) alike -- the contract
 *  decides which; we only have to call it. Each seat is paid once, enforced on chain by the `paid`
 *  flag, so a repeated call cannot double-pay. */
async function payOut(id: number, info: TableInfo): Promise<boolean> {
  const phase = phaseName(info.phase);
  if (phase !== "Settled" && phase !== "Cancelled" && phase !== "Aborted") return false;

  const seats = await readHowl<readonly SeatRow[]>("seatsOf", [BigInt(id)]);
  // What `pay` still has to handle: a seat someone sat in that isn't marked paid. Settled, only one
  // with winnings matters. Never an empty seat: the contract skips those without marking them
  // paid, so counting them would leave a cancelled table "unpaid" for ever, re-read every tick.
  const due = (s: SeatRow) => !s.paid && s.state !== SEAT_EMPTY && (s.owed > 0n || phase !== "Settled");
  if (!seats.some(due)) return false;

  for (let from = 0; from < SEATS; from += PAY_BATCH) {
    const to = Math.min(from + PAY_BATCH, SEATS);
    const batch = seats.slice(from, to);
    if (!batch.some(due)) continue;
    const owed = batch.reduce((sum, s) => sum + (s.paid ? 0n : s.owed), 0n);
    loga.info(`paying seats ${from}-${to - 1} on table ${id}`, { cusdt: formatCusdt(owed) });
    const did = await doJob(id, "pay", `${from}-${to}`, "pay", [BigInt(id), from, to], GAS_FLOOR.pay);
    if (did) return true;
  }
  return false;
}

/** A table that never filled: 24 hours after it opened, give everyone their stake back. */
async function cancelStale(id: number, info: TableInfo, at: number): Promise<boolean> {
  if (phaseName(info.phase) !== "Filling") return false;
  const due = info.createdAt + FILL_TIMEOUT_SECS;
  if (at < due) return false;
  loga.info(`table ${id} never filled`, { confirmed: `${info.confirmed}/${SEATS}`, overdueSecs: at - due });
  return doJob(id, "cancel", null, "cancel", [BigInt(id)], GAS_FLOOR.cancel);
}

/** The safety net. If a game is somehow still unsettled 24 hours after Moon 3 set -- the relayer
 *  gone, the keeper down, a bug in this very file -- anyone can abort it and `pay` then refunds
 *  every stake in full, with the house taking nothing. The keeper calling it is a courtesy; the
 *  guarantee is that the call is open to the players. */
async function abortStuck(id: number, info: TableInfo, at: number): Promise<boolean> {
  const phase = phaseName(info.phase);
  if (phase !== "Night" && phase !== "Revealing") return false;
  const end = info.dealtAt ? nightEnd(info.dealtAt, info.moonSecs) : 0;
  if (!end) return false;
  const due = end + SETTLE_TIMEOUT_SECS;
  if (at < due) return false;
  loga.warn(`table ${id} is stuck in ${phase} a day after the night ended; aborting so stakes refund`, {
    overdueSecs: at - due,
  });
  return doJob(id, "abort", null, "abort", [BigInt(id)], GAS_FLOOR.abort);
}

// ── What is due ─────────────────────────────────────────────────────────────

/** Decides and runs at most one action for one table.
 *
 *  Order matters, and it is ordered by what a player is waiting for. Abort and cancel come first
 *  because a table that has run out of time should stop pretending to be a game. */
export async function actOnTable(id: number, info: TableInfo, at: number): Promise<boolean> {
  if (await abortStuck(id, info, at)) return true;
  if (await cancelStale(id, info, at)) return true;
  if (await confirmPending(id, info)) return true;
  if (await beginReveal(id, info, at)) return true;
  if (await settle(id, info)) return true;
  if (await payOut(id, info)) return true;
  return false;
}

/** The whole of the keeper's acting half, handed to the loop via `setActions`. */
export async function actions(live: { id: number; info: TableInfo }[]): Promise<void> {
  // Tables that finished still need paying, so they are not in `live` -- the loop drops them once
  // settled. Pick them up here: a settled table with an unpaid seat is somebody's winnings.
  const owing = await unpaidTables();
  const seen = new Set(live.map((l) => l.id));
  const todo = [...live, ...owing.filter((o) => !seen.has(o.id))];

  const at = await chainNow();

  // The scheduled tables. Before the per-table work, so a table due at 20:00 opens at 20:00 even
  // when fourteen other tables need attention in the same tick.
  try {
    await openDue(at);
  } catch (e) {
    loga.error("opening scheduled tables failed", { err: msgOf(e) });
  }

  if (!todo.length) return;
  for (const { id, info } of todo) {
    try {
      await actOnTable(id, info, at);
    } catch (e) {
      // One table's problem must never stop the others: a thrown error here would skip every table
      // after it in the list, every tick, for as long as the problem lasted.
      loga.error(`acting on table ${id} failed`, { err: msgOf(e) });
    }
  }
}

/** Finished tables that still owe somebody. Read from our cache, then checked on chain. */
async function unpaidTables(): Promise<{ id: number; info: TableInfo }[]> {
  const rows = all<{ id: number }>(
    // 4 Settled, 5 Cancelled, 6 Aborted: the phases where pay() still has work.
    "SELECT id FROM tables WHERE phase IN (4,5,6) AND paid_out = 0 ORDER BY id",
  );
  const out: { id: number; info: TableInfo }[] = [];
  for (const { id } of rows) {
    try {
      const info = await readHowl<TableInfo>("tableInfo", [BigInt(id)]);
      const seats = await readHowl<readonly SeatRow[]>("seatsOf", [BigInt(id)]);
      const phase = phaseName(info.phase);
      const left = seats.some((s) => !s.paid && (s.owed > 0n || phase !== "Settled"));
      if (left) {
        out.push({ id, info });
      } else {
        // Nothing left to pay: stop re-reading this table every tick, forever.
        run("UPDATE tables SET paid_out = 1 WHERE id = ?", id);
        loga.info(`table ${id} is fully paid out`, {});
      }
    } catch (e) {
      loga.warn(`could not check payouts on table ${id}`, { err: msgOf(e) });
    }
  }
  return out;
}

/** A one-line summary of what the keeper has done, for /health and the operator. */
export function keeperSummary(): { done: number; failed: number; pending: number; lastError: string | null } {
  const row = one<{ done: number; failed: number; pending: number }>(
    `SELECT
       SUM(status = 'done')    AS done,
       SUM(status = 'failed')  AS failed,
       SUM(status = 'pending') AS pending
     FROM keeper_jobs`,
  );
  const last = one<{ error: string }>(
    "SELECT error FROM keeper_jobs WHERE status = 'failed' AND error IS NOT NULL ORDER BY id DESC LIMIT 1",
  );
  return {
    done: Number(row?.done ?? 0),
    failed: Number(row?.failed ?? 0),
    pending: Number(row?.pending ?? 0),
    lastError: last?.error ?? null,
  };
}

export { GAS_FLOOR, PAY_BATCH };

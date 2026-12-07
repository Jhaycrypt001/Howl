// The faucet. A player who has logged in with X but has no Sepolia ETH can't pay gas to take a
// seat, and telling a new player to go find a public faucet is where most of them leave.
//
// Howl drips a little ETH, once per X account per day, behind a proof-of-work, under a hard daily
// budget. The layers do different jobs and only one of them is a real limit:
//
//   * One claim per X account per day is the fairness rule. It is also the weakest: X accounts can
//     be bought. It stops a careless player, not an attacker.
//   * The proof-of-work makes a hundred-account script pay CPU per claim. It buys time, not safety.
//   * THE DAILY BUDGET CAP is the only hard limit. Whatever else fails, the faucet cannot spend
//     more than FAUCET_DAILY_BUDGET_WEI in a UTC day. It is checked inside the same transaction
//     that records the claim, so two simultaneous requests cannot both slip past it.
//
// The faucet wallet holds a little on purpose. A leak costs what is in it and nothing else.
import { formatEther, isAddress, type Hex } from "viem";
import { all, now, one, run, tx, utcDay } from "../db.ts";
import { config } from "../config.ts";
import { faucet as faucetAccount, msgOf, pub, sendRaw } from "../chain.ts";
import { HttpError } from "../http.ts";
import { log } from "../log.ts";
import type { Session } from "../auth/x.ts";
import { newChallenge, sameString, solves } from "./pow.ts";

const logf = log.child("faucet");

/** A plain ETH transfer to an address that has never been seen costs 207,391 gas on Sepolia (Stage
 *  1 measured it), because the account has to be created. 21,000 is the empty-account number and
 *  would strand the send. The estimate covers it, but the floor means a stale estimate can't. */
const TRANSFER_MIN_GAS = 250_000n;

/** How many unsolved, unexpired challenges one account may hold at once. */
const MAX_OPEN_CHALLENGES = 8;

/** Challenges expire. Long enough for a slow phone to solve one, short enough to be worthless later. */
export const CHALLENGE_TTL_SECS = 900;

/** How the drip actually leaves: `sendRaw`, except in the gate check.
 *
 *  An explicit seam, rather than the test reaching into the chain module. ESM bindings are
 *  immutable, so a test that reassigned `chain.sendRaw` would not change what this file calls --
 *  it would pass while testing nothing. The cap tests must fire bursts without spending real ETH,
 *  and this is the honest way to let them. */
export type Sender = (to: Hex, wei: bigint, label: string, onHash?: (hash: Hex) => void) => Promise<{ hash: Hex }>;

const liveSender: Sender = (to, wei, label, onHash) =>
  sendRaw(faucetAccount(), to, undefined, label, { value: wei, minGas: TRANSFER_MIN_GAS, ...(onHash ? { onHash } : {}) });

let sender: Sender = liveSender;

/** Swaps the sender out, and returns a function that puts the real one back. Tests only. */
export function setSenderForTests(fn: Sender): () => void {
  sender = fn;
  return () => {
    sender = liveSender;
  };
}

/** Reading a wallet's balance, the same seam for the same reason: the cap tests need a player who
 *  is reliably broke, and the "you already have gas" test needs one who isn't. */
export type BalanceReader = (addr: Hex) => Promise<bigint>;

const liveBalance: BalanceReader = (addr) => pub().getBalance({ address: addr });

let balanceOf: BalanceReader = liveBalance;

export function setBalanceReaderForTests(fn: BalanceReader): () => void {
  balanceOf = fn;
  return () => {
    balanceOf = liveBalance;
  };
}

export interface Challenge {
  challenge: string;
  bits: number;
  expiresAt: number;
  /** What the player gets if they solve it, so the browser can say so before the work starts. */
  dripWei: string;
}

export interface DripResult {
  sent: boolean;
  txHash: Hex | null;
  wei: string;
  eth: string;
  to: Hex;
  /** Why nothing was sent, when the answer is a cheerful no. */
  reason?: string;
}

export interface FaucetStatus {
  dripWei: string;
  eth: string;
  powBits: number;
  perDay: number;
  /** How many claims this account has left today. */
  remainingToday: number;
  /** True when the faucet itself can still pay today. */
  open: boolean;
  /** The faucet wallet's own balance, which is public anyway. */
  balanceWei: string;
  nextResetUtc: string;
}

/** Midnight UTC after now, as an ISO string: when the per-day counters roll over. */
function nextResetUtc(): string {
  const d = new Date();
  d.setUTCHours(24, 0, 0, 0);
  return d.toISOString();
}

/** What the faucet has committed today: sent plus still-in-flight, because a pending send will
 *  land. Counting only confirmed drips would let a burst overspend while the first ones mine. */
function spentTodayWei(): bigint {
  const rows = all<{ wei: string }>("SELECT wei FROM faucet_drips WHERE day = ? AND status IN ('pending','sent')", utcDay());
  return rows.reduce((sum, r) => sum + BigInt(r.wei), 0n);
}

function claimsToday(xId: string): number {
  return Number(
    one<{ n: number }>(
      "SELECT COUNT(*) AS n FROM faucet_drips WHERE x_id = ? AND day = ? AND status IN ('pending','sent')",
      xId,
      utcDay(),
    )?.n ?? 0,
  );
}

/** Hands out a challenge for this account to solve. */
export function challengeFor(session: Session | null): Challenge {
  if (!session) throw new HttpError(401, "Log in with X first.", "not_logged_in");
  // Unsolved challenges are rows: cap how many one account can hold open, or a loop fills the disk.
  const open = Number(
    one<{ n: number }>(
      "SELECT COUNT(*) AS n FROM faucet_challenges WHERE x_id = ? AND used_at IS NULL AND created_at > ?",
      session.xId,
      now() - CHALLENGE_TTL_SECS,
    )?.n ?? 0,
  );
  if (open >= MAX_OPEN_CHALLENGES) {
    throw new HttpError(429, "You already have challenges waiting. Solve one, or wait a few minutes.", "too_many_challenges");
  }
  const bits = config.faucet.powBits;
  const challenge = newChallenge();
  run(
    "INSERT INTO faucet_challenges (nonce, x_id, bits, created_at) VALUES (?,?,?,?)",
    challenge,
    session.xId,
    bits,
    now(),
  );
  return { challenge, bits, expiresAt: now() + CHALLENGE_TTL_SECS, dripWei: config.faucet.dripWei.toString() };
}

export async function status(session: Session | null): Promise<FaucetStatus> {
  const spent = spentTodayWei();
  const budgetLeft = config.faucet.dailyBudgetWei - spent;
  let balance = 0n;
  try {
    balance = await balanceOf(faucetAccount().address);
  } catch (e) {
    // A faucet that can't read its own balance should say it is shut, not crash the lobby.
    logf.warn("couldn't read the faucet balance", { err: msgOf(e) });
  }
  return {
    dripWei: config.faucet.dripWei.toString(),
    eth: formatEther(config.faucet.dripWei),
    powBits: config.faucet.powBits,
    perDay: config.faucet.perDay,
    remainingToday: session ? Math.max(0, config.faucet.perDay - claimsToday(session.xId)) : config.faucet.perDay,
    open: budgetLeft >= config.faucet.dripWei && balance >= config.faucet.dripWei,
    balanceWei: balance.toString(),
    nextResetUtc: nextResetUtc(),
  };
}

export interface DripRequest {
  to: string;
  challenge: string;
  solution: string;
}

/** Reserves a claim, or throws. Everything that must be decided atomically happens in here: the
 *  challenge is spent, the per-account count is re-read, and the budget is re-checked, all in one
 *  transaction. Two requests arriving together cannot both pass. */
function reserve(session: Session, to: Hex): number {
  return tx(() => {
    const mine = claimsToday(session.xId);
    if (mine >= config.faucet.perDay) {
      throw new HttpError(
        429,
        `The faucet gives ${config.faucet.perDay === 1 ? "one drip" : `${config.faucet.perDay} drips`} per X account per day. Yours resets at midnight UTC.`,
        "already_claimed",
      );
    }
    // Per wallet too: many X accounts pointed at one wallet is one person farming the budget.
    const toAddr = Number(
      one<{ n: number }>(
        "SELECT COUNT(*) AS n FROM faucet_drips WHERE to_addr = ? AND day = ? AND status IN ('pending','sent')",
        to,
        utcDay(),
      )?.n ?? 0,
    );
    if (toAddr >= config.faucet.perDay) {
      throw new HttpError(429, "That wallet has already had its gas from the faucet today. It resets at midnight UTC.", "address_claimed");
    }
    const spent = spentTodayWei();
    if (spent + config.faucet.dripWei > config.faucet.dailyBudgetWei) {
      throw new HttpError(
        503,
        "The faucet has given out everything it had for today. It refills at midnight UTC.",
        "budget_spent",
      );
    }
    const r = run(
      "INSERT INTO faucet_drips (x_id, to_addr, wei, day, created_at, status) VALUES (?,?,?,?,?, 'pending')",
      session.xId,
      to,
      config.faucet.dripWei.toString(),
      utcDay(),
      now(),
    );
    return r.lastInsertRowid;
  });
}

/** Spends the challenge, so one solution can't buy two drips. Returns false if it was already used,
 *  expired, unknown, or belongs to someone else. */
function spendChallenge(session: Session, req: DripRequest): boolean {
  const row = one<{ nonce: string; x_id: string; bits: number; created_at: number; used_at: number | null }>(
    "SELECT nonce, x_id, bits, created_at, used_at FROM faucet_challenges WHERE nonce = ?",
    req.challenge,
  );
  if (!row || row.used_at !== null) return false;
  if (!sameString(row.x_id, session.xId)) return false;
  if (now() - row.created_at > CHALLENGE_TTL_SECS) return false;
  if (!solves(row.nonce, req.solution, row.bits)) return false;
  // Marking it used only where it is still unused makes the UPDATE itself the race winner: a
  // second request with the same solution changes 0 rows and is refused.
  const marked = run("UPDATE faucet_challenges SET used_at = ? WHERE nonce = ? AND used_at IS NULL", now(), row.nonce);
  return marked.changes === 1;
}

/** Sends the drip. Returns a cheerful no rather than throwing when the player simply doesn't need
 *  it -- a wallet that already has gas is not an error. */
export async function drip(session: Session | null, req: DripRequest): Promise<DripResult> {
  if (!session) throw new HttpError(401, "Log in with X first.", "not_logged_in");
  if (!isAddress(req.to)) throw new HttpError(400, `"${req.to}" isn't an Ethereum address.`, "bad_address");
  // The chain compares bytes, and a mixed-case address would make two rows for one wallet.
  const to = req.to.toLowerCase() as Hex;
  if (!req.challenge || !req.solution) {
    throw new HttpError(400, "Ask for a challenge first, then send its solution.", "missing_pow");
  }
  if (!spendChallenge(session, req)) {
    throw new HttpError(400, "That proof of work wasn't valid, or it was already used. Ask for a new challenge.", "bad_pow");
  }

  // A player who already has gas doesn't need ours, and this is the cheap check that saves most of
  // the budget in practice: a reload of the lobby shouldn't cost 0.02 ETH.
  const have = await balanceOf(to);
  if (have >= config.faucet.dripWei) {
    logf.info("no drip needed", { to, have: have.toString() });
    return {
      sent: false,
      txHash: null,
      wei: "0",
      eth: "0",
      to,
      reason: `That wallet already holds ${formatEther(have)} ETH, which is enough to play.`,
    };
  }

  const id = reserve(session, to);
  // An object, not a let: TypeScript can't see a callback assign a let, and would narrow it to null.
  const out: { hash: Hex | null } = { hash: null };
  try {
    const sent = await sender(to, config.faucet.dripWei, `faucet drip to ${to}`, (hash) => {
      out.hash = hash;
      run("UPDATE faucet_drips SET status = 'sent', tx_hash = ? WHERE id = ?", hash, id);
    });
    run("UPDATE faucet_drips SET status = 'sent', tx_hash = ? WHERE id = ?", sent.hash, id);
    logf.info("dripped", { to, handle: session.handle, wei: config.faucet.dripWei.toString(), tx: sent.hash });
    return {
      sent: true,
      txHash: sent.hash,
      wei: config.faucet.dripWei.toString(),
      eth: formatEther(config.faucet.dripWei),
      to,
    };
  } catch (e) {
    if (out.hash !== null) {
      // It went out: the receipt wait timed out or the RPC stumbled afterwards. The ETH may well land,
      // so the drip stays counted against the claim and the budget; refunding it here is how a slow
      // RPC would let the faucet pay past its daily cap.
      logf.warn("drip sent, receipt not confirmed", { to, tx: out.hash, err: msgOf(e) });
      return { sent: true, txHash: out.hash, wei: config.faucet.dripWei.toString(), eth: formatEther(config.faucet.dripWei), to };
    }
    // Nothing was broadcast, so the claim must not count against the player. Marking it 'failed' both
    // frees their daily claim and takes the amount back out of today's budget, because both
    // counters only add up 'pending' and 'sent'.
    run("UPDATE faucet_drips SET status = 'failed' WHERE id = ?", id);
    logf.error("drip failed", { to, err: msgOf(e) });
    throw new HttpError(502, "The faucet couldn't send that just now. Try again in a minute.", "send_failed");
  }
}

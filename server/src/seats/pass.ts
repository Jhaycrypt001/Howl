// The seat-pass signer: one seat per X account per table.
//
// A verified table refuses any stake that doesn't carry a pass signed by the address the Howl
// contract holds in `passSigner`. The pass is EIP-712 typed data bound to (table, wallet, X
// account), so it cannot be moved to another wallet, replayed at another table, or used after its
// deadline. HowlSeats.take() does the checking; this file only decides who deserves one.
//
// Two rules, enforced in two places on purpose:
//   * ON CHAIN, `xIdUsed[xIdHash]` is the real rule. A second seat for one X account reverts with
//     XAccountAlreadySeated, whatever this server believes. That is what makes the guarantee worth
//     anything -- a compromised server still cannot seat an account twice.
//   * HERE, a partial unique index on (table_id, x_id) refuses to issue the second pass at all.
//     This is not the guarantee; it is the courtesy. It turns a confusing failed transaction, paid
//     for in gas, into a clear "you already have a seat at this table" before the player spends.
//
// The signing key is the pass signer's and nothing else's. It is deliberately NOT the keeper's:
// the keeper sends transactions all day and its key is the one most exposed, while this key only
// ever signs 32 bytes offline and never needs an ETH balance.
import { encodeAbiParameters, isAddress, keccak256, parseAbiParameters, toHex, verifyTypedData, type Hex } from "viem";
import {
  NO_PASS,
  SEAT_PASS_TTL_SECS,
  SEAT_PASS_TYPES,
  seatPassDomain,
  type SeatPass,
  type SeatPassMessage,
} from "@howl/shared/seatpass.ts";
import { PHASES } from "@howl/shared/rules.ts";
import { config } from "../config.ts";
import { now, one, run, tx } from "../db.ts";
import { passSigner, readHowl } from "../chain.ts";
import { HttpError } from "../http.ts";
import { log } from "../log.ts";
import type { Session } from "../auth/x.ts";
import { assertMayJoin } from "../tables/lobby.ts";

const logp = log.child("seats:pass");

/** Phase 1. A table only fills while it is Filling. */
const FILLING = PHASES.indexOf("Filling");

export interface IssuedPass {
  /** The pass itself, as HowlSeats.take() expects it. */
  pass: SeatPass;
  /** abi.encode(uint256 table, SeatPass) -- what the browser sends as the stake transfer's data. */
  stakeData: Hex;
  tableId: number;
  player: Hex;
  deadline: number;
}

/** The table facts a pass decision needs. Read fresh: a table fills in seconds. */
interface TableFacts {
  phase: number;
  verified: boolean;
  botsFill: boolean;
  taken: number;
}

async function tableFacts(tableId: number): Promise<TableFacts> {
  const count = await readHowl<bigint>("tableCount");
  if (tableId < 1 || BigInt(tableId) > count) {
    throw new HttpError(404, `There is no table ${tableId}.`, "no_such_table");
  }
  const v = await readHowl<TableFacts>("tableInfo", [BigInt(tableId)]);
  return { phase: Number(v.phase), verified: v.verified, botsFill: v.botsFill, taken: Number(v.taken) };
}

/**
 * Checks that the key in .env is the one the deployed contract will accept. A mismatch makes every
 * pass this server signs revert with SeatPassInvalid, which is a baffling failure to debug from the
 * player's side -- so it is caught once, at the first request, with a message that names the cause.
 */
let signerChecked = false;
export async function assertSignerMatchesChain(): Promise<void> {
  if (signerChecked) return;
  const onChain = (await readHowl<Hex>("passSigner")).toLowerCase();
  const ours = passSigner().address.toLowerCase();
  if (onChain !== ours) {
    throw new HttpError(
      500,
      "This server's seat-pass key isn't the one Howl accepts, so no seat pass it signs would work. " +
        `Howl expects ${onChain}; PASS_SIGNER_PRIVATE_KEY is ${ours}.`,
      "pass_signer_mismatch",
    );
  }
  signerChecked = true;
  logp.info("the pass signer matches the contract", { address: ours });
}

/** The row that already holds this account's seat at this table, if there is one. */
function existingPass(tableId: number, xId: string) {
  return one<{ id: number; player: string; deadline: number; signature: string; is_bot: number }>(
    "SELECT id, player, deadline, signature, is_bot FROM seat_passes WHERE table_id = ? AND x_id = ? AND revoked = 0",
    tableId,
    xId,
  );
}

/** Builds the stake transfer's data: abi.encode(uint256 table, SeatPass). */
export function encodeStakeData(tableId: number, pass: SeatPass): Hex {
  return encodeAbiParameters(
    parseAbiParameters("uint256 table, (bytes32 xIdHash, bool isBot, uint64 deadline, bytes signature) pass"),
    [BigInt(tableId), { xIdHash: pass.xIdHash, isBot: pass.isBot, deadline: pass.deadline, signature: pass.signature }],
  );
}

/** Signs one pass. Nothing here decides policy -- `issue` does that first. */
async function sign(message: SeatPassMessage): Promise<Hex> {
  const account = passSigner();
  if (!account.signTypedData) throw new HttpError(500, "The seat-pass key can't sign.", "cannot_sign");
  return account.signTypedData({
    domain: seatPassDomain(config.chainId, config.howl),
    types: SEAT_PASS_TYPES,
    primaryType: "SeatPass",
    message,
  });
}

export interface IssueRequest {
  tableId: number;
  /** The wallet that will send the stake. The pass is useless to any other address. */
  player: Hex;
  isBot?: boolean;
  /** A bot's own identity, in place of a session. Only the server itself passes this. */
  botXId?: string;
  /** A private table's invite code. Without the right one, no pass. */
  code?: string;
}

/**
 * Issues a seat pass, or explains why not. Every refusal mirrors a rule HowlSeats.take() would
 * enforce anyway, so the player hears it before paying gas rather than after.
 */
export async function issue(session: Session | null, req: IssueRequest): Promise<IssuedPass> {
  const { tableId } = req;
  if (!Number.isInteger(tableId) || tableId < 1) throw new HttpError(400, "That isn't a table number.", "bad_table");
  if (!isAddress(req.player)) throw new HttpError(400, "That isn't a wallet address.", "bad_address");
  // Checksums differ by case; the chain compares bytes. Store and compare one casing throughout.
  const player = req.player.toLowerCase() as Hex;

  const isBot = req.isBot === true;
  const xId = isBot ? req.botXId : session?.xId;
  if (!xId) throw new HttpError(401, "Log in with X to take a seat.", "not_logged_in");
  const xIdHash = (isBot ? botIdHash(xId) : (session as Session).xIdHash) as Hex;

  await assertSignerMatchesChain();
  const t = await tableFacts(tableId);
  // A private table seats only people holding its invite code. Bots are the server's own, and the
  // server only seats them at a table whose creator asked for them.
  if (!isBot) assertMayJoin(tableId, req.code);

  if (t.phase !== FILLING) {
    const phase = PHASES[t.phase] ?? "unknown";
    throw new HttpError(409, `Table ${tableId} isn't filling any more (it's ${phase}).`, "not_filling");
  }
  if (t.taken >= 15) throw new HttpError(409, `Table ${tableId} is full.`, "table_full");
  if (isBot && !t.botsFill) {
    // take() reverts with NoBotsAtThisTable. Say so before the stake, not after.
    throw new HttpError(409, `Table ${tableId} doesn't take bots.`, "no_bots_here");
  }

  // Already holding a seat at this table? The chain will refuse a second one; so do we.
  const held = existingPass(tableId, xId);
  if (held) {
    if (held.player !== player) {
      throw new HttpError(
        409,
        `You already have a seat at table ${tableId}, taken with a different wallet. One seat per X account.`,
        "already_seated",
      );
    }
    // The same account and the same wallet asking again is the ordinary case: a reloaded page, or
    // a stake that never landed. Re-sign rather than refuse, so a player can't be locked out by a
    // pass that expired before they got round to staking.
    if (held.deadline > now() + 60) {
      logp.info("reissued the pass it already had", { table: tableId, player });
      const pass: SeatPass = { xIdHash, isBot, deadline: BigInt(held.deadline), signature: held.signature as Hex };
      return { pass, stakeData: encodeStakeData(tableId, pass), tableId, player, deadline: held.deadline };
    }
  }

  // The wallet itself can only hold one seat, whoever is driving it.
  const [seated] = await readHowl<[boolean, number]>("seatOf", [BigInt(tableId), player]);
  if (seated) throw new HttpError(409, "That wallet already has a seat at this table.", "wallet_seated");

  const deadline = now() + SEAT_PASS_TTL_SECS;
  const message: SeatPassMessage = {
    table: BigInt(tableId),
    player,
    xIdHash,
    isBot,
    deadline: BigInt(deadline),
  };
  const signature = await sign(message);

  // Prove what we just signed verifies against our own address before handing it out. A pass that
  // doesn't recover costs the player a failed stake to discover.
  const good = await verifyTypedData({
    address: passSigner().address,
    domain: seatPassDomain(config.chainId, config.howl),
    types: SEAT_PASS_TYPES,
    primaryType: "SeatPass",
    message,
    signature,
  });
  if (!good) throw new HttpError(500, "The seat pass we signed didn't verify.", "bad_signature");

  // The unique index is the race-proof part: two tabs asking at once, only one row is written.
  try {
    tx(() => {
      if (held) run("UPDATE seat_passes SET revoked = 1 WHERE id = ?", held.id);
      run(
        "INSERT INTO seat_passes (table_id, x_id, player, is_bot, deadline, signature, issued_at) VALUES (?,?,?,?,?,?,?)",
        tableId,
        xId,
        player,
        isBot ? 1 : 0,
        deadline,
        signature,
        now(),
      );
    });
  } catch (e) {
    if (String(e).includes("UNIQUE")) {
      throw new HttpError(409, `You already have a seat at table ${tableId}.`, "already_seated");
    }
    throw e;
  }

  logp.info("issued a seat pass", { table: tableId, player, isBot, deadline });
  const pass: SeatPass = { xIdHash, isBot, deadline: BigInt(deadline), signature };
  return { pass, stakeData: encodeStakeData(tableId, pass), tableId, player, deadline };
}

/**
 * A bot's X id hash. Bots have no X account, so they get a namespaced id of their own that can
 * never collide with a real one: X ids are decimal digits, and this is not.
 */
export function botIdHash(botId: string): Hex {
  return keccak256(toHex(`howl:bot:${botId}`));
}

/**
 * Gives up a pass that was never used, so the player can take a seat with a different wallet.
 * It does NOT free a seat already taken on chain -- nothing off-chain can.
 */
export async function release(session: Session, tableId: number): Promise<{ released: boolean }> {
  const held = existingPass(tableId, session.xId);
  if (!held) return { released: false };
  const [seated] = await readHowl<[boolean, number]>("seatOf", [BigInt(tableId), held.player as Hex]);
  if (seated) {
    throw new HttpError(
      409,
      "That seat is already taken on chain, so it can't be given up here. It frees when the table settles or is cancelled.",
      "seat_is_on_chain",
    );
  }
  run("UPDATE seat_passes SET revoked = 1 WHERE id = ?", held.id);
  logp.info("released an unused pass", { table: tableId, player: held.player });
  return { released: true };
}

/** What the browser needs to stake at a table that asks for no pass. */
export function noPass(tableId: number): IssuedPass {
  return {
    pass: NO_PASS,
    stakeData: encodeStakeData(tableId, NO_PASS),
    tableId,
    player: "0x0000000000000000000000000000000000000000",
    deadline: 0,
  };
}

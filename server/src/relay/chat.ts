// Table chat. The relay's job is narrow on purpose.
//
// It checks a message is signed by the key that holds the seat, that the seat is at this table,
// that the player isn't flooding, and that the text isn't a phishing link. Then it stores it and
// passes it on with the signature attached. It does NOT vouch for anything: every browser
// re-verifies every signature it is shown, so the relay cannot put words in a player's mouth and
// cannot quietly doctor the history. That property is what makes chat usable as evidence in an
// argument about who is a wolf, which is the whole game.
//
// The seat check is against the CHAIN, not our cache: `seatOf(table, player)` is the only thing
// that can say a wallet holds a seat. The answer is cached for a few seconds because a seat does
// not change hands mid-sentence, but the first word a player says always costs one real read.
import { recoverTypedDataAddress, type Hex } from "viem";
import {
  CHAT_CLOCK_SKEW_SECS,
  CHAT_KEY_TTL_SECS,
  CHAT_MAX_CHARS,
  CHAT_MIN_GAP_MS,
  CHAT_TYPES,
  CHAT_KEY_TYPES,
  chatDomain,
  hasLink,
  normalizeBody,
  type ChatGrant,
  type StoredChat,
} from "@howl/shared/chat.ts";
import { MOONS, PHASES, SEATS } from "@howl/shared/rules.ts";
import { FIRE_BIT, HEARD_ALL, seatBit } from "@howl/shared/night.ts";
import { moonAt } from "@howl/shared/clock.ts";
import { botFace } from "@howl/shared/bots.ts";
import { config } from "../config.ts";
import { all, now, one, run } from "../db.ts";
import { msgOf, readHowl } from "../chain.ts";
import { log } from "../log.ts";
import type { Session } from "../auth/x.ts";
import { heardMask } from "./hear.ts";

const logc = log.child("relay:chat");

/** Refusals a player can see. Each one is a sentence, not a code name, because it is shown to them. */
export class ChatError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

// ── Who holds a seat ────────────────────────────────────────────────────────

interface SeatFact {
  seated: boolean;
  seat: number;
  at: number;
}

const seatCache = new Map<string, SeatFact>();
const SEAT_CACHE_MS = 5_000;

/** The chain's answer to "does this wallet hold a seat here". */
export type SeatLookup = (tableId: number, player: Hex) => Promise<{ seated: boolean; seat: number }>;

const chainSeatLookup: SeatLookup = async (tableId, player) => {
  const [seated, seat] = await readHowl<[boolean, number]>("seatOf", [BigInt(tableId), player]);
  return { seated, seat: Number(seat) };
};

let seatLookup: SeatLookup = chainSeatLookup;

/** An explicit seam, not module patching: ESM bindings are immutable, so reassigning an imported
 *  function from a test is a silent no-op that leaves the test passing while testing nothing. The
 *  live tables have no seats we hold the keys for, so the smoke test stands a seat table in here --
 *  everything built on top of it (the signatures, the limits, the storage) stays real. */
export function setSeatLookupForTests(fn: SeatLookup): () => void {
  seatLookup = fn;
  seatCache.clear();
  return () => {
    seatLookup = chainSeatLookup;
    seatCache.clear();
  };
}

/** Asks the chain whether `player` holds a seat at `tableId`. Cached briefly: a seat does not
 *  change hands mid-sentence, and 15 players typing is otherwise 15 RPC reads a second. */
export async function seatOf(tableId: number, player: Hex): Promise<{ seated: boolean; seat: number }> {
  const key = `${tableId}:${player.toLowerCase()}`;
  const hit = seatCache.get(key);
  if (hit && Date.now() - hit.at < SEAT_CACHE_MS) return { seated: hit.seated, seat: hit.seat };
  const { seated, seat } = await seatLookup(tableId, player);
  seatCache.set(key, { seated, seat: Number(seat), at: Date.now() });
  return { seated, seat: Number(seat) };
}

/** Forgets a cached seat, so a seat taken a moment ago can speak at once. */
export function forgetSeat(tableId: number, player: Hex): void {
  seatCache.delete(`${tableId}:${player.toLowerCase()}`);
}

// ── The one-time chat key ───────────────────────────────────────────────────

/** Records a grant: "this throwaway key may speak for my seat at this table until it expires".
 *
 *  Signed once by the wallet that holds the seat, so a MetaMask player gets one popup an evening
 *  instead of one per sentence. The grant names the table, so the key is worthless anywhere else. */
export async function grantChatKey(input: {
  tableId: number;
  player: string;
  chatKey: string;
  expiresAt: number;
  signature: string;
}): Promise<{ ok: true; seat: number; expiresAt: number }> {
  const tableId = Number(input.tableId);
  if (!Number.isInteger(tableId) || tableId < 1) throw new ChatError("bad_table", "That isn't a table number.");
  const player = String(input.player).toLowerCase() as Hex;
  const chatKey = String(input.chatKey).toLowerCase() as Hex;
  if (!/^0x[0-9a-f]{40}$/.test(player)) throw new ChatError("bad_address", "That player address isn't an address.");
  if (!/^0x[0-9a-f]{40}$/.test(chatKey)) throw new ChatError("bad_address", "That chat key isn't an address.");

  const expiresAt = Number(input.expiresAt);
  const maxExpiry = now() + CHAT_KEY_TTL_SECS;
  if (!Number.isInteger(expiresAt) || expiresAt <= now()) {
    throw new ChatError("expired_grant", "That chat key has already expired.");
  }
  if (expiresAt > maxExpiry) {
    // A grant good for a year is a standing authorisation the player will never remember giving.
    throw new ChatError("grant_too_long", `A chat key may last at most ${CHAT_KEY_TTL_SECS / 3600} hours.`);
  }

  // The seat must be real before we record anything.
  const { seated, seat } = await seatOf(tableId, player);
  if (!seated) throw new ChatError("not_seated", "That wallet doesn't hold a seat at this table.");

  let signer: string;
  try {
    signer = await recoverTypedDataAddress({
      domain: chatDomain(config.chainId, config.howl),
      types: CHAT_KEY_TYPES,
      primaryType: "ChatKey",
      message: { table: BigInt(tableId), chatKey, expiresAt: BigInt(expiresAt) },
      signature: input.signature as Hex,
    });
  } catch (e) {
    throw new ChatError("bad_signature", `That signature couldn't be read: ${msgOf(e)}`);
  }
  if (signer.toLowerCase() !== player) {
    // Anyone may ask; only the seat holder's own key may authorise.
    throw new ChatError("wrong_signer", "That grant was signed by a different wallet than the seat holder.");
  }

  run(
    `INSERT INTO chat_keys (table_id, player, chat_addr, signature, created_at, expires_at)
     VALUES (?,?,?,?,?,?)
     ON CONFLICT(table_id, player) DO UPDATE SET
       chat_addr = excluded.chat_addr, signature = excluded.signature,
       created_at = excluded.created_at, expires_at = excluded.expires_at`,
    tableId,
    player,
    chatKey,
    input.signature,
    now(),
    expiresAt,
  );
  logc.info("chat key granted", { tableId, seat, player, chatKey, expiresAt });
  return { ok: true, seat, expiresAt };
}

/** The seat a signer may speak for: either it holds the seat itself, or it is a live chat key, in
 *  which case the grant comes back too, to be stored with the message for browsers to check. The
 *  night room (server/src/night) asks the same question of a signed seat proof. */
export async function speakerFor(tableId: number, signer: Hex): Promise<{ seat: number; player: Hex; grant: ChatGrant | null } | null> {
  const direct = await seatOf(tableId, signer);
  if (direct.seated) return { seat: direct.seat, player: signer, grant: null };

  const row = one<{ player: string; chat_addr: string; signature: string; expires_at: number }>(
    "SELECT player, chat_addr, signature, expires_at FROM chat_keys WHERE table_id = ? AND chat_addr = ?",
    tableId,
    signer.toLowerCase(),
  );
  if (!row) return null;
  if (row.expires_at <= now()) return null;
  const owner = row.player as Hex;
  const viaKey = await seatOf(tableId, owner);
  // The grant is only as good as the seat behind it: if the seat was given up, the key goes quiet.
  if (!viaKey.seated) return null;
  return {
    seat: viaKey.seat,
    player: owner,
    grant: { player: owner, chatKey: row.chat_addr as Hex, expiresAt: row.expires_at, signature: row.signature as Hex },
  };
}

// ── Rate limiting ───────────────────────────────────────────────────────────

/** Last accepted message per (table, seat), in ms. Memory only: a restart forgiving one message
 *  is better than a database write on the hot path. */
const lastAt = new Map<string, number>();

/** Nonces already used by a seat, so one signature can never be replayed. */
const usedNonces = new Map<string, Set<string>>();

function rateKey(tableId: number, seat: number): string {
  return `${tableId}:${seat}`;
}

// ── Sending ─────────────────────────────────────────────────────────────────

export interface IncomingChat {
  tableId: number;
  seat: number;
  sentAt: number;
  nonce: number;
  body: string;
  signature: string;
}

export type { StoredChat };

/** Checks a message and stores it. Returns what the relay will broadcast. */
export async function accept(session: Session | null, input: IncomingChat): Promise<StoredChat> {
  const tableId = Number(input.tableId);
  if (!Number.isInteger(tableId) || tableId < 1) throw new ChatError("bad_table", "That isn't a table number.");

  // Shape first: never spend an RPC read on a message that can't be valid anyway.
  const seat = Number(input.seat);
  if (!Number.isInteger(seat) || seat < 0 || seat >= SEATS) {
    throw new ChatError("bad_seat", `A seat is 0 to ${SEATS - 1}.`);
  }
  const sentAt = Number(input.sentAt);
  const nonce = Number(input.nonce);
  if (!Number.isInteger(sentAt) || !Number.isInteger(nonce) || nonce < 0) {
    throw new ChatError("bad_message", "That message's timestamp or nonce isn't a whole number.");
  }
  const drift = Math.abs(now() - sentAt);
  if (drift > CHAT_CLOCK_SKEW_SECS) {
    // Generous, because a laptop clock being minutes out is not the player's fault. The point is
    // only to stop a signature being hoarded and replayed hours later.
    throw new ChatError("bad_clock", "Your clock is a long way off ours, so that message was refused.");
  }

  const raw = String(input.body ?? "");
  // Cheap first: never normalise or split a body that is far over the limit.
  if (raw.length > CHAT_MAX_CHARS * 4) throw new ChatError("too_long", `The limit is ${CHAT_MAX_CHARS} characters.`);
  const body = normalizeBody(raw);
  if (!body) throw new ChatError("empty", "An empty message isn't worth sending.");
  // Counted in code points, not UTF-16 units, so an emoji costs one character rather than two.
  const chars = [...body].length;
  if (chars > CHAT_MAX_CHARS) {
    throw new ChatError("too_long", `That's ${chars} characters; the limit is ${CHAT_MAX_CHARS}.`);
  }
  if (hasLink(body)) {
    throw new ChatError("no_links", "Links aren't allowed in table chat.");
  }

  // The signature decides who is speaking. Recover first, then ask the chain about that address:
  // the claimed seat in the message is only a hint, and a mismatch is a refusal.
  let signer: Hex;
  try {
    signer = (await recoverTypedDataAddress({
      domain: chatDomain(config.chainId, config.howl),
      types: CHAT_TYPES,
      primaryType: "Chat",
      message: { table: BigInt(tableId), seat, sentAt: BigInt(sentAt), nonce: BigInt(nonce), body },
      signature: input.signature as Hex,
    })) as Hex;
  } catch (e) {
    throw new ChatError("bad_signature", `That signature couldn't be read: ${msgOf(e)}`);
  }

  const speaker = await speakerFor(tableId, signer);
  if (!speaker) {
    throw new ChatError("not_seated", "That key doesn't hold a seat at this table, and has no chat key here.");
  }
  if (speaker.seat !== seat) {
    // The body is signed WITH the seat number, so this means the player signed a claim to a seat
    // they don't hold. Refusing on the chain's answer, not theirs, is the whole point.
    throw new ChatError("wrong_seat", `That key holds seat ${speaker.seat}, not seat ${seat}.`);
  }

  // The table must be one where talking makes sense.
  const phase = await tablePhase(tableId);
  if (phase.name !== "Night" && phase.name !== "Revealing") {
    throw new ChatError("not_talking", `Nobody is talking at a table that is ${phase.name}.`);
  }

  // Replay: the nonce is inside the signature, so reusing one means resending the exact message.
  const nk = rateKey(tableId, seat);
  const seen = usedNonces.get(nk) ?? new Set<string>();
  if (seen.has(String(nonce))) throw new ChatError("replay", "That message was already sent.");
  // The memory set is empty after a restart, and a line's signature is public once it's out: the
  // database remembers every nonce a seat has used, so a copied line can't be sent again.
  if (one("SELECT 1 AS x FROM messages WHERE table_id = ? AND seat = ? AND nonce = ?", tableId, seat, nonce)) {
    throw new ChatError("replay", "That message was already sent.");
  }

  // Flood control, per seat rather than per socket: opening a second tab must not double the rate.
  const prev = lastAt.get(nk) ?? 0;
  const gap = Date.now() - prev;
  if (gap < CHAT_MIN_GAP_MS) {
    throw new ChatError("too_fast", `One message every ${CHAT_MIN_GAP_MS / 1000} seconds. Wait ${((CHAT_MIN_GAP_MS - gap) / 1000).toFixed(1)}s.`);
  }

  const recvAt = now();
  const moon = phase.moon;
  // 5b.5 While the Moons are up a voice carries only so far: who stood near enough to hear this.
  const heard = hushed(phase) ? heardMask(tableId, seat) : HEARD_ALL;
  const r = run(
    `INSERT INTO messages (table_id, seat, signer, x_id, body, signature, sent_at, nonce, grant_json, recv_at, moon, heard)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    tableId,
    seat,
    signer.toLowerCase(),
    session?.xId ?? null,
    body,
    input.signature,
    sentAt,
    nonce,
    speaker.grant ? JSON.stringify(speaker.grant) : null,
    recvAt,
    moon,
    heard,
  );

  lastAt.set(nk, Date.now());
  seen.add(String(nonce));
  // One seat can send at most a few hundred messages a game at 1 per 2s, so this set stays small;
  // cap it anyway rather than let a long-running table grow it without limit.
  if (seen.size > 2_000) {
    for (const old of [...seen].slice(0, 1_000)) seen.delete(old);
  }
  usedNonces.set(nk, seen);

  return {
    id: r.lastInsertRowid,
    tableId,
    seat,
    signer: signer.toLowerCase(),
    body,
    signature: input.signature as Hex,
    sentAt,
    nonce,
    grant: speaker.grant,
    recvAt,
    moon,
    handle: session?.handle ?? handleOfSigner(tableId, seat),
    heard,
  };
}

/** The X handle behind a seat, if that seat ever logged in to get its pass. Decoration only:
 *  nothing is trusted on the strength of it, and chat works without it. */
function handleOfSigner(tableId: number, seat: number): string | null {
  const row = one<{ handle: string }>(
    `SELECT a.handle FROM seat_passes p JOIN accounts a ON a.x_id = p.x_id
     WHERE p.table_id = ? AND p.seat = ? AND p.revoked = 0 LIMIT 1`,
    tableId,
    seat,
  );
  return row?.handle ?? null;
}

/** The table's phase and current moon, from the cache the keeper keeps warm, falling back to a
 *  read. Chat needs this to stamp each message with the moon it was said in. */
export type PhaseLookup = (tableId: number) => Promise<{ name: string; moon: number }>;

let phaseLookup: PhaseLookup | null = null;

/** The same kind of seam as `setSeatLookupForTests`, for the one thing a test can't arrange: a
 *  table sitting in a chosen phase. Talking is only allowed in Night and Revealing, and the live
 *  tables are not going to move through those on request. */
export function setPhaseLookupForTests(fn: PhaseLookup): () => void {
  phaseLookup = fn;
  return () => {
    phaseLookup = null;
  };
}

/** From the deal until the last Moon sets, a line reaches only those near enough to hear it. Before
 *  that nobody is talking; after it (the Moons have set, the cards are being revealed) every line,
 *  whispers included, is shown to everyone. */
const hushed = (p: { name: string; moon: number }): boolean => p.name === "Night" && p.moon <= MOONS;

/** Whether a table's lines are still being kept to those who heard them. */
export async function isHushed(tableId: number): Promise<boolean> {
  return hushed(await tablePhase(tableId));
}

async function tablePhase(tableId: number): Promise<{ name: string; moon: number }> {
  if (phaseLookup) return phaseLookup(tableId);
  const row = one<{ phase: number; dealt_at: number; moon_secs: number; synced_at: number }>(
    "SELECT phase, dealt_at, moon_secs, synced_at FROM tables WHERE id = ?",
    tableId,
  );
  // The keeper sweeps every 5 seconds; anything older than a minute means it is not running, so
  // ask the chain rather than trust a stale row.
  if (row && now() - row.synced_at < 60) {
    const name = PHASES[row.phase] ?? `phase${row.phase}`;
    const moon = row.dealt_at ? moonAt(row.dealt_at, row.moon_secs, now()).moon : 0;
    return { name, moon };
  }
  const info = await readHowl<{ phase: number; dealtAt: number; moonSecs: number }>("tableInfo", [BigInt(tableId)]);
  const name = PHASES[Number(info.phase)] ?? `phase${info.phase}`;
  const moon = Number(info.dealtAt) ? moonAt(Number(info.dealtAt), Number(info.moonSecs), now()).moon : 0;
  return { name, moon };
}

// ── Reading, muting, reporting ──────────────────────────────────────────────

/** A table's recent messages, oldest first, with anything the asker has muted left out.
 *
 *  A mute is the asker's own view, applied at read time. Hiding the message for everyone would be
 *  moderation; this is just not having to read someone. */
export function history(
  tableId: number,
  opts: { forXId?: string | null; limit?: number; after?: number; hearer?: { seat: number | null } } = {},
): StoredChat[] {
  const asked = Number(opts.limit ?? config.chat.historyPerTable);
  // NaN would reach SQLite as a LIMIT it rejects; anything not a number means the default.
  const limit = Number.isFinite(asked) ? Math.min(Math.max(Math.floor(asked), 1), config.chat.historyPerTable) : config.chat.historyPerTable;
  const afterRaw = Number(opts.after ?? 0);
  const after = Number.isFinite(afterRaw) ? afterRaw : 0;
  const rows = all<{
    id: number;
    table_id: number;
    seat: number;
    signer: string;
    body: string;
    signature: string;
    sent_at: number;
    nonce: number | null;
    grant_json: string | null;
    recv_at: number;
    moon: number;
    heard: number;
    x_id: string | null;
    handle: string | null;
  }>(
    `SELECT m.id, m.table_id, m.seat, m.signer, m.body, m.signature, m.sent_at, m.nonce, m.grant_json, m.recv_at, m.moon,
            m.heard, m.x_id, a.handle
       FROM messages m
       LEFT JOIN accounts a ON a.x_id = m.x_id
      WHERE m.table_id = ? AND m.id > ? AND m.hidden = 0 AND (m.heard & ?) != 0
        AND (? IS NULL OR m.x_id IS NULL OR m.x_id NOT IN (SELECT muted_x_id FROM mutes WHERE x_id = ?))
      ORDER BY m.id DESC
      LIMIT ?`,
    tableId,
    after,
    // 5b.5 a hearer sees only the lines it heard: a seat by its bit, a spectator what was said at the fire
    opts.hearer ? (opts.hearer.seat === null ? FIRE_BIT : seatBit(opts.hearer.seat)) : HEARD_ALL,
    opts.forXId ?? null,
    opts.forXId ?? null,
    limit,
  );
  return rows.reverse().map((r) => ({
    id: r.id,
    tableId: r.table_id,
    seat: r.seat,
    signer: r.signer,
    body: r.body,
    signature: r.signature as Hex,
    sentAt: r.sent_at,
    nonce: r.nonce,
    grant: grantOf(r.grant_json),
    recvAt: r.recv_at,
    moon: r.moon,
    // A bot has no X account; its id is "bot:<n>" and its name is its own.
    handle: r.handle ?? botName(r.x_id),
    heard: r.heard,
  }));
}

function botName(xId: string | null): string | null {
  const m = /^bot:(\d+)$/.exec(xId ?? "");
  return m ? (botFace(Number(m[1]))?.name ?? null) : null;
}

function grantOf(json: string | null): ChatGrant | null {
  if (!json) return null;
  try {
    return JSON.parse(json) as ChatGrant;
  } catch {
    return null;
  }
}

/** Each mute and report is a row someone else's typing can't create, but a script could. */
const MAX_MUTES = 200;
const MAX_REPORTS_PER_DAY = 50;

export function mute(session: Session, mutedXId: string): { muted: string[] } {
  if (!mutedXId) throw new ChatError("bad_mute", "Who do you want to mute?");
  if (mutedXId === session.xId) throw new ChatError("bad_mute", "You can't mute yourself.");
  if (mutedXId.length > 64) throw new ChatError("bad_mute", "That isn't an account id.");
  const n = Number(one<{ n: number }>("SELECT COUNT(*) AS n FROM mutes WHERE x_id = ?", session.xId)?.n ?? 0);
  if (n >= MAX_MUTES) throw new ChatError("too_many_mutes", `You can mute up to ${MAX_MUTES} people. Unmute someone first.`);
  run(
    "INSERT INTO mutes (x_id, muted_x_id, created_at) VALUES (?,?,?) ON CONFLICT DO NOTHING",
    session.xId,
    mutedXId,
    now(),
  );
  return muteList(session);
}

export function unmute(session: Session, mutedXId: string): { muted: string[] } {
  run("DELETE FROM mutes WHERE x_id = ? AND muted_x_id = ?", session.xId, mutedXId);
  return muteList(session);
}

export function muteList(session: Session): { muted: string[] } {
  return { muted: all<{ muted_x_id: string }>("SELECT muted_x_id FROM mutes WHERE x_id = ?", session.xId).map((r) => r.muted_x_id) };
}

/** Files a report. It hides nothing by itself -- a report that let one player silence another
 *  would be the griefing tool, not the remedy. It records the message for a human to look at. */
export function report(session: Session, messageId: number, reason?: string): { reported: number } {
  const msg = one<{ id: number }>("SELECT id FROM messages WHERE id = ?", messageId);
  if (!msg) throw new ChatError("no_message", "There's no message with that id.");
  if (one("SELECT 1 AS x FROM reports WHERE message_id = ? AND by_x_id = ?", messageId, session.xId)) return { reported: messageId };
  const today = Number(one<{ n: number }>("SELECT COUNT(*) AS n FROM reports WHERE by_x_id = ? AND created_at > ?", session.xId, now() - 86_400)?.n ?? 0);
  if (today >= MAX_REPORTS_PER_DAY) throw new ChatError("too_many_reports", "That's a lot of reports for one day. A person will look at the ones you've sent.");
  run(
    "INSERT INTO reports (message_id, by_x_id, reason, created_at) VALUES (?,?,?,?)",
    messageId,
    session.xId,
    reason?.slice(0, 500) ?? null,
    now(),
  );
  logc.warn("message reported", { messageId, by: session.handle, reason: reason?.slice(0, 120) });
  return { reported: messageId };
}

/** Clears the in-memory limiter state. Tests only. */
export function resetLimitsForTests(): void {
  lastAt.clear();
  usedNonces.clear();
  seatCache.clear();
}

/** Clears ONLY the one-message-every-2s gap, leaving the used nonces in place.
 *
 *  Tests only, and it exists because of a trap: a test that wants to prove a replay is refused has
 *  to get past the gap limiter first, and clearing everything to do that erases the very nonce
 *  record it is about to test. That made the replay test pass vacuously. */
export function resetGapForTests(): void {
  lastAt.clear();
}

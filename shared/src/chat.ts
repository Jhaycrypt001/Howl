// The chat message format, shared by the relay and the browser.
//
// Why a signature on every message at all: the fun of werewolf is that what a player SAID is
// evidence. If the relay could forge a line, every accusation would be worth nothing -- "the
// server made that up" would be an unanswerable defence. So each message is signed by the key
// that holds the seat, and every browser re-checks every signature it is shown. The relay can
// drop a message or refuse one, but it cannot put words in a player's mouth, and it cannot
// quietly rewrite history: a doctored log fails verification in all fifteen browsers.
//
// It is EIP-712 so a wallet shows the player something readable rather than a hex blob, and so
// one table's messages can never be replayed at another.
import type { Hex } from "./seatpass.ts";

/** The message a player signs. `sentAt` and `nonce` together make each one unique. */
export interface ChatMessage {
  table: bigint;
  seat: number;
  /** Unix seconds, from the player's own clock. The relay checks it is roughly now. */
  sentAt: bigint;
  /** Per-seat counter, so two identical lines in the same second are still distinct signatures. */
  nonce: bigint;
  body: string;
}

export const CHAT_TYPES = {
  Chat: [
    { name: "table", type: "uint256" },
    { name: "seat", type: "uint8" },
    { name: "sentAt", type: "uint64" },
    { name: "nonce", type: "uint64" },
    { name: "body", type: "string" },
  ],
} as const;

/** The domain for chat. Deliberately NOT Howl's own domain: a chat signature must never be
 *  mistakable for a seat pass, a stake authorisation, or anything else the contract would act on.
 *  A different name means the two type hashes can never collide. */
export function chatDomain(chainId: number, howl: Hex) {
  return { name: "Howl Chat", version: "1", chainId, verifyingContract: howl } as const;
}

/** A one-time key, so a MetaMask player isn't asked to sign all evening.
 *
 *  The player signs this ONCE with the wallet that holds their seat, authorising a throwaway key
 *  the browser generates and keeps in memory. Every message is then signed by the throwaway key
 *  with no popup. The authorisation names the table, so the key is useless anywhere else, and it
 *  carries an expiry so a key left behind in a closed tab dies on its own. */
export interface ChatKeyGrant {
  table: bigint;
  /** The throwaway key's address. */
  chatKey: Hex;
  expiresAt: bigint;
}

export const CHAT_KEY_TYPES = {
  ChatKey: [
    { name: "table", type: "uint256" },
    { name: "chatKey", type: "address" },
    { name: "expiresAt", type: "uint64" },
  ],
} as const;

/** The longest a message may be. Werewolf is an argument, not an essay. */
export const CHAT_MAX_CHARS = 280;

/** One message per this many milliseconds, per seat. */
export const CHAT_MIN_GAP_MS = 2_000;

/** How far a message's own timestamp may be from the relay's clock, in seconds. Generous, because
 *  a player's laptop clock is often minutes out and that is not their fault. */
export const CHAT_CLOCK_SKEW_SECS = 300;

/** How long a chat-key grant may last. Longer than a game, shorter than forever. */
export const CHAT_KEY_TTL_SECS = 6 * 60 * 60;

/** Collapses the tricks that smuggle a link or an impersonation past a naive filter: zero-width
 *  characters, right-to-left overrides, and the lookalike letters of a homograph domain. */
export function normalizeBody(raw: string): string {
  return (
    raw
      // NFKC folds fullwidth and other compatibility forms, so ｗｗｗ．ｅｖｉｌ．ｃｏｍ becomes www.evil.com
      // and can then be caught by the same link test as the plain spelling.
      .normalize("NFKC")
      // Zero-width and bidi control characters are invisible, so they can hide a word inside
      // another or reverse what the eye reads. Nothing legitimate in chat needs them.
      // Zero-width joiners are the one exception: between two pictographs they are what builds a single
      // emoji out of several (the farmer is person + ZWJ + sheaf of rice), so there they stay. A ZWJ next
      // to a letter still goes, so it can never hide a word.
      .replace(/[\u200B\u200C\u200E\u200F\u202A-\u202E\u2060-\u2064\uFEFF]/g, "")
      .replace(/(?<![\p{Extended_Pictographic}\u{1F3FB}-\u{1F3FF}\uFE0F])\u200D|\u200D(?!\p{Extended_Pictographic})/gu, "")
      // Any run of whitespace, including newlines, becomes one space: a message cannot be a wall.
      .replace(/\s+/g, " ")
      .trim()
  );
}

/** The suffixes a bare domain must end in to count as a link. Not every TLD that exists -- the
 *  point is to catch what a scam actually uses while letting an unspaced sentence through. */
const LINKY_TLDS = [
  "com", "net", "org", "io", "co", "app", "xyz", "finance", "live", "me", "gg", "ly", "to", "cc",
  "biz", "info", "site", "online", "click", "link", "page", "dev", "fi", "tk", "ml", "ga", "cf",
  "ru", "cn", "top", "vip", "win", "fun", "store", "shop", "pro", "icu", "cash", "money", "gift",
];

/** True if the text contains something a player could click or copy as a link.
 *
 *  Chat in a game with money in it is a phishing surface: "claim your winnings at howl-payout.app".
 *  Nobody needs to send a URL to argue about who is a wolf, so the whole category is refused
 *  rather than filtered -- a blocklist of bad domains would be a losing game. */
export function hasLink(normalized: string): boolean {
  const s = normalized.toLowerCase();
  if (/[a-z][a-z0-9+.-]*:\/\//.test(s)) return true; // http://, https://, ipfs://, anything://
  if (/\b(?:www|t\.me|discord\.gg|bit\.ly)\b/.test(s)) return true;
  // A bare domain. Matching any ".xx" would fail an honest "no way.you are the wolf", which is
  // exactly how a player types when they are in a hurry, so the suffix must be a real TLD. The
  // list covers what a scammer reaches for; anything exotic still needs a scheme or a www, which
  // the tests above catch.
  if (new RegExp(`\\b[a-z0-9][a-z0-9-]*(?:\\.[a-z0-9-]+)*\\.(?:${LINKY_TLDS.join("|")})\\b`).test(s)) return true;
  // "evil dot com" and "evil(.)com" are the usual ways round a dot test. A bare "." must NOT be
  // an alternative here: it would match any unspaced sentence ("no way.you are the wolf"), which
  // is how a player types when they are arguing. The plain spelling is the rule above's job.
  if (/\b[a-z0-9-]{2,}\s*(?:\(|\[)\s*(?:dot|\.)\s*(?:\)|\])\s*[a-z]{2,24}\b/.test(s)) return true;
  if (/\b[a-z0-9-]{2,}\s+(?:dot|punto)\s+[a-z]{2,24}\b/.test(s)) return true;
  // An @handle is fine; an email address is a contact detail, which is the same phishing surface.
  if (/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/.test(s)) return true;
  return false;
}

/** A chat-key grant, carried by every message a chat key signed: the seat's own signature over
 *  "this key may speak for me at this table", so a browser can check it without asking anyone. */
export interface ChatGrant {
  /** The wallet that holds the seat, and signed the grant. */
  player: Hex;
  chatKey: Hex;
  expiresAt: number;
  signature: Hex;
}

/** One message, as the relay stores and passes it on: everything a browser needs to re-check the
 *  signature itself, so the relay is trusted for nothing but delivery. */
export interface StoredChat {
  id: number;
  tableId: number;
  seat: number;
  /** The address the relay recovered: the seat's wallet, or a chat key it granted. */
  signer: string;
  body: string;
  signature: Hex;
  sentAt: number;
  /** Null only for a message stored before the relay kept nonces: it can't be checked again. */
  nonce: number | null;
  /** Present when a chat key signed it, not the seat's wallet. */
  grant: ChatGrant | null;
  recvAt: number;
  moon: number;
  handle: string | null;
  /** 5b.5 Who was near enough to hear it: one bit a seat, and FIRE_BIT if it was said at the fire.
   *  Every bit for a line said outside the Night. See shared/night.ts. */
  heard: number;
}

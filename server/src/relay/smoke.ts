// Gate check for step 2.5, the chat relay.
//
// The property worth testing is the one the game depends on: the relay cannot put words in a
// player's mouth, and cannot carry a message from someone who doesn't hold the seat they claim.
// So the tests sign with real keys and let the relay recover the signer itself -- a stubbed
// "pretend this is seat 4" would prove nothing.
//
// The seat lookup is stubbed, because the live table has no seats we hold keys for. Everything
// else -- the signatures, the limits, the link filter, the storage, the mutes -- is real. The
// EIP-712 digest is rebuilt by hand in one test, the same discipline 2.3 used, so a drift between
// the shared types and what the relay verifies has to fail rather than pass quietly.
import { createServer } from "node:http";
import { WebSocketServer, WebSocket } from "ws";
import {
  encodeAbiParameters,
  keccak256,
  parseAbiParameters,
  recoverAddress,
  toHex,
  type Hex,
} from "viem";
import { privateKeyToAccount, generatePrivateKey } from "viem/accounts";

let passed = 0;
let failed = 0;

function check(name: string, ok: boolean, detail = ""): void {
  if (ok) {
    passed++;
    console.log(`  ok   ${name}${detail ? `  ${detail}` : ""}`);
  } else {
    failed++;
    console.log(`  FAIL ${name}${detail ? `  ${detail}` : ""}`);
  }
}

const PORT = 8794;
const TABLE = 1;

/** The Chat typehash, written out rather than imported: if shared/chat.ts ever drifts from what
 *  the relay verifies, this must fail instead of drifting with it. */
const CHAT_TYPEHASH = keccak256(toHex("Chat(uint256 table,uint8 seat,uint64 sentAt,uint64 nonce,string body)"));
const EIP712_DOMAIN_TYPEHASH = keccak256(
  toHex("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
);

/** The digest a verifier must compute for a chat message, built from the primitives. */
function chatDigest(chainId: number, howl: Hex, m: { table: bigint; seat: number; sentAt: bigint; nonce: bigint; body: string }): Hex {
  const domainSeparator = keccak256(
    encodeAbiParameters(parseAbiParameters("bytes32, bytes32, bytes32, uint256, address"), [
      EIP712_DOMAIN_TYPEHASH,
      keccak256(toHex("Howl Chat")),
      keccak256(toHex("1")),
      BigInt(chainId),
      howl,
    ]),
  );
  const structHash = keccak256(
    encodeAbiParameters(parseAbiParameters("bytes32, uint256, uint8, uint64, uint64, bytes32"), [
      CHAT_TYPEHASH,
      m.table,
      m.seat,
      m.sentAt,
      m.nonce,
      keccak256(toHex(m.body)),
    ]),
  );
  return keccak256(`0x1901${domainSeparator.slice(2)}${structHash.slice(2)}` as Hex);
}

async function main(): Promise<void> {
  process.env.HOWL_PORT = String(PORT);
  process.env.HOWL_PUBLIC_URL = `http://127.0.0.1:${PORT}`;
  process.env.KEEPER_ENABLED = "0";
  process.env.HOWL_DB = new URL("../../data/smoke-relay.db", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");

  const { rm } = await import("node:fs/promises");
  for (const suffix of ["", "-wal", "-shm"]) await rm(`${process.env.HOWL_DB}${suffix}`, { force: true });

  const base = `http://127.0.0.1:${PORT}`;
  console.log(`2.5 chat relay smoke test against ${base}\n`);

  const { config } = await import("../config.ts");
  const { db, closeDb, one, run, now } = await import("../db.ts");
  const chat = await import("./chat.ts");
  const { Router } = await import("../http.ts");
  const { routes } = await import("../routes.ts");
  const relay = await import("./index.ts");
  await import("./handlers.ts"); // registers the socket handlers via routes.ts
  const sharedChat = await import("@howl/shared/chat.ts");
  const { CHAT_MAX_CHARS, CHAT_MIN_GAP_MS, chatDomain, CHAT_TYPES, CHAT_KEY_TYPES, hasLink, normalizeBody } = sharedChat;

  db();
  const router = new Router();
  routes(router);
  const server = createServer((req, res) => void router.handle(req, res));
  const wss = new WebSocketServer({ noServer: true });
  relay.attachRelay(server, wss);
  await new Promise<void>((r) => server.listen(PORT, "127.0.0.1", r));

  // ── The link filter, where most of the abuse would arrive ────────────────
  const linkCases: [string, boolean][] = [
    ["seat 4 is lying, I watched them", false],
    ["I think it is seat 7. Seat 3 agrees with me", false],
    ["no way.you are the wolf", false],
    ["its 50.50 between 3 and 9", false],
    ["wait...what", false],
    ["@jhayycrypt is seat 1", false],
    ["evil.com", true],
    ["https://evil.com/claim", true],
    ["www.evil.com", true],
    ["EVIL.COM", true],
    ["evil dot com", true],
    ["evil(.)com", true],
    ["evil[.]com", true],
    ["me@evil.com", true],
    ["t.me/howlscam", true],
    ["discord.gg/abc", true],
    ["claim your winnings at howl-payout.app", true],
    ["ipfs://bafyreiabc", true],
  ];
  let linkWrong = 0;
  for (const [raw, want] of linkCases) {
    if (hasLink(normalizeBody(raw)) !== want) {
      console.log(`       (link filter wrong on ${JSON.stringify(raw)}: wanted ${want})`);
      linkWrong++;
    }
  }
  check(`the link filter is right on all ${linkCases.length} cases`, linkWrong === 0, linkWrong ? `${linkWrong} wrong` : "");

  // The evasions that beat a naive filter.
  check("a zero-width space can't hide a domain", hasLink(normalizeBody("free usdt at howl​-pay.com")));
  check("fullwidth letters can't either", hasLink(normalizeBody("ｗｗｗ．ｅｖｉｌ．ｃｏｍ")));
  check("a right-to-left override is stripped", !normalizeBody("abc‮def").includes("‮"));
  check("newlines collapse, so chat can't be a wall", normalizeBody("a\n\n\n\nb") === "a b");
  // A zero-width joiner builds one emoji out of several, so between pictographs it has to survive the
  // normalizer (or the farmer arrives as a person and a sheaf of rice). Next to a letter it still goes.
  check("an emoji built with joiners comes through whole", normalizeBody("morning \u{1F9D1}\u200D\u{1F33E}") === "morning \u{1F9D1}\u200D\u{1F33E}");
  check("a skin-toned one too", normalizeBody("\u{1F9D1}\u{1F3FD}\u200D\u{1F33E}") === "\u{1F9D1}\u{1F3FD}\u200D\u{1F33E}");
  check("a joiner inside a word is stripped", normalizeBody("wo\u200Dlf") === "wolf");
  check("a joiner can't hide a domain either", hasLink(normalizeBody("evil\u200D.com")));

  // ── Keys, and a stubbed seat table ───────────────────────────────────────
  // Seat 3 belongs to alice, seat 8 to bob. carol holds no seat at all.
  const alice = privateKeyToAccount(generatePrivateKey());
  const bob = privateKeyToAccount(generatePrivateKey());
  const carol = privateKeyToAccount(generatePrivateKey());
  const seats = new Map<string, number>([
    [alice.address.toLowerCase(), 3],
    [bob.address.toLowerCase(), 8],
  ]);
  const restoreSeats = chat.setSeatLookupForTests(async (_tableId, player) => {
    const seat = seats.get(player.toLowerCase());
    return seat === undefined ? { seated: false, seat: 0 } : { seated: true, seat };
  });
  // The table has to be in a phase where talking is allowed.
  const restorePhase = chat.setPhaseLookupForTests(async () => ({ name: "Night", moon: 2 }));

  const session = (xId: string, handle: string) => {
    run(
      "INSERT INTO accounts (x_id, x_id_hash, handle, name, created_at, last_seen) VALUES (?,?,?,?,?,?)",
      xId,
      `0x${xId.padStart(64, "0")}`,
      handle,
      handle,
      now(),
      now(),
    );
    return { id: `s-${xId}`, xId, handle, name: handle, avatarUrl: null, xIdHash: `0x${xId.padStart(64, "0")}` };
  };
  const aliceS = session("2001", "alice");
  const bobS = session("2002", "bob");

  let nonce = 0;
  const sign = async (who: typeof alice, seat: number, bodyText: string, over: { sentAt?: number; nonce?: number; table?: number } = {}) => {
    const n = over.nonce ?? ++nonce;
    const sentAt = over.sentAt ?? now();
    const table = over.table ?? TABLE;
    const body = normalizeBody(bodyText);
    const signature = await who.signTypedData({
      domain: chatDomain(config.chainId, config.howl),
      types: CHAT_TYPES,
      primaryType: "Chat",
      message: { table: BigInt(table), seat, sentAt: BigInt(sentAt), nonce: BigInt(n), body },
    });
    return { tableId: table, seat, sentAt, nonce: n, body: bodyText, signature };
  };

  const refuses = async (what: string, fn: () => Promise<unknown>, code: string) => {
    try {
      await fn();
      check(what, false, "it was allowed");
    } catch (e) {
      const got = (e as { code?: string }).code ?? "(no code)";
      check(what, got === code, got === code ? code : `expected ${code}, got ${got}`);
    }
  };

  // ── THE test: the digest the relay verifies is the one a browser computes ──
  const probe = await sign(alice, 3, "seat 8 went quiet the moment I spoke");
  const digest = chatDigest(config.chainId, config.howl, {
    table: BigInt(TABLE),
    seat: 3,
    sentAt: BigInt(probe.sentAt),
    nonce: BigInt(probe.nonce),
    body: normalizeBody(probe.body),
  });
  const recovered = (await recoverAddress({ hash: digest, signature: probe.signature as Hex })).toLowerCase();
  check("a hand-built EIP-712 digest recovers the signer", recovered === alice.address.toLowerCase(), recovered);

  // And the relay accepts that very message.
  const first = await chat.accept(aliceS, probe);
  check("the relay accepts a properly signed message", first.seat === 3 && first.id > 0, `id ${first.id}`);
  check("it keeps the signature, so browsers can re-check it", first.signature === probe.signature);
  check("it records the signer, not the claim", first.signer === alice.address.toLowerCase());
  check("it stamps the moon the line was said in", first.moon === 2, `moon ${first.moon}`);
  check("it attaches the handle for display", first.handle === "alice");
  check("the body is the normalized text", first.body === normalizeBody(probe.body));

  // ── Who may speak ────────────────────────────────────────────────────────
  chat.resetLimitsForTests();
  await refuses(
    "someone with no seat can't speak",
    async () => chat.accept(null, await sign(carol, 3, "trust me, seat 3 here")),
    "not_seated",
  );
  chat.resetLimitsForTests();
  await refuses(
    "a seat holder can't speak as another seat",
    async () => chat.accept(bobS, await sign(bob, 3, "I am seat 3 actually")),
    "wrong_seat",
  );

  // A forged signature: take a real message and change the text under it.
  chat.resetLimitsForTests();
  const tampered = await sign(alice, 3, "seat 8 is innocent");
  await refuses(
    "a message can't be edited after signing",
    () => chat.accept(aliceS, { ...tampered, body: "seat 8 is the wolf" }),
    "not_seated",
  );

  chat.resetLimitsForTests();
  await refuses("rubbish instead of a signature", () => chat.accept(aliceS, { ...tampered, signature: "0xdeadbeef" }), "bad_signature");

  // A signature for a different table must not work here. This is why the table is in the message.
  chat.resetLimitsForTests();
  const otherTable = await sign(alice, 3, "same words, other table", { table: TABLE + 1 });
  await refuses(
    "a signature from another table can't be replayed here",
    () => chat.accept(aliceS, { ...otherTable, tableId: TABLE }),
    "not_seated",
  );

  // ── Limits ───────────────────────────────────────────────────────────────
  chat.resetLimitsForTests();
  const ok1 = await chat.accept(aliceS, await sign(alice, 3, "first"));
  check("a message lands", ok1.id > 0);
  await refuses("and the next one is too fast", async () => chat.accept(aliceS, await sign(alice, 3, "second")), "too_fast");

  // The limit is per SEAT, not per socket: a second tab must not double the rate.
  await refuses(
    "a second connection can't double a seat's rate",
    async () => chat.accept(aliceS, await sign(alice, 3, "third from another tab")),
    "too_fast",
  );
  // But a different seat is unaffected.
  const bobsTurn = await chat.accept(bobS, await sign(bob, 8, "I was reading my card"));
  check("another seat is not rate-limited by the first", bobsTurn.seat === 8);

  // And the limiter releases. A rate limit that never lets go would silence a seat for the night.
  await new Promise((r) => setTimeout(r, CHAT_MIN_GAP_MS + 150));
  const afterWait = await chat.accept(aliceS, await sign(alice, 3, "sorry, go on"));
  check(`a seat can speak again after the ${CHAT_MIN_GAP_MS}ms gap`, afterWait.id > 0);

  // Replay: the same signed message twice.
  chat.resetLimitsForTests();
  const once = await sign(alice, 3, "worth saying once");
  await chat.accept(aliceS, once);
  // Only the 2s gap is cleared, NOT the used nonces: resetLimitsForTests() would wipe the very
  // record this is testing and the replay would sail through, which is exactly what it did first
  // time round.
  chat.resetGapForTests();
  await refuses("the same signed message can't be sent twice", () => chat.accept(aliceS, once), "replay");

  // Length, counted in code points so an emoji is one character.
  chat.resetLimitsForTests();
  await refuses("an over-long message", async () => chat.accept(aliceS, await sign(alice, 3, "x".repeat(CHAT_MAX_CHARS + 1))), "too_long");
  chat.resetLimitsForTests();
  const emoji = "🐺".repeat(CHAT_MAX_CHARS);
  const emojiOk = await chat.accept(aliceS, await sign(alice, 3, emoji));
  check(`${CHAT_MAX_CHARS} emoji count as ${CHAT_MAX_CHARS} characters, not double`, emojiOk.id > 0);

  chat.resetLimitsForTests();
  await refuses("an empty message", async () => chat.accept(aliceS, await sign(alice, 3, "   ")), "empty");
  chat.resetLimitsForTests();
  await refuses("a link", async () => chat.accept(aliceS, await sign(alice, 3, "claim at howl-pay.xyz")), "no_links");

  // A hoarded signature from hours ago.
  chat.resetLimitsForTests();
  await refuses(
    "a signature from hours ago",
    async () => chat.accept(aliceS, await sign(alice, 3, "stale", { sentAt: now() - 7200 })),
    "bad_clock",
  );

  // A table nobody is talking at.
  chat.resetLimitsForTests();
  const restoreFilling = chat.setPhaseLookupForTests(async () => ({ name: "Filling", moon: 0 }));
  await refuses("chat at a table that hasn't dealt yet", async () => chat.accept(aliceS, await sign(alice, 3, "hello?")), "not_talking");
  restoreFilling();
  chat.setPhaseLookupForTests(async () => ({ name: "Night", moon: 2 }));

  // ── The one-time chat key ────────────────────────────────────────────────
  chat.resetLimitsForTests();
  const throwaway = privateKeyToAccount(generatePrivateKey());
  const expiresAt = now() + 3600;
  const grantSig = await alice.signTypedData({
    domain: chatDomain(config.chainId, config.howl),
    types: CHAT_KEY_TYPES,
    primaryType: "ChatKey",
    message: { table: BigInt(TABLE), chatKey: throwaway.address, expiresAt: BigInt(expiresAt) },
  });
  const granted = await chat.grantChatKey({
    tableId: TABLE,
    player: alice.address,
    chatKey: throwaway.address,
    expiresAt,
    signature: grantSig,
  });
  check("a seat holder can authorise a one-time chat key", granted.seat === 3);

  const viaKey = await chat.accept(aliceS, await sign(throwaway, 3, "signed by the throwaway key"));
  check("the throwaway key then speaks for the seat", viaKey.seat === 3);
  check("and the message records the key as signer, not the wallet", viaKey.signer === throwaway.address.toLowerCase());

  // Nobody else may grant a key for someone else's seat.
  await refuses(
    "a grant signed by the wrong wallet is refused",
    async () => {
      const sig = await carol.signTypedData({
        domain: chatDomain(config.chainId, config.howl),
        types: CHAT_KEY_TYPES,
        primaryType: "ChatKey",
        message: { table: BigInt(TABLE), chatKey: carol.address, expiresAt: BigInt(expiresAt) },
      });
      return chat.grantChatKey({ tableId: TABLE, player: alice.address, chatKey: carol.address, expiresAt, signature: sig });
    },
    "wrong_signer",
  );

  await refuses(
    "a grant for a wallet with no seat is refused",
    async () => {
      const sig = await carol.signTypedData({
        domain: chatDomain(config.chainId, config.howl),
        types: CHAT_KEY_TYPES,
        primaryType: "ChatKey",
        message: { table: BigInt(TABLE), chatKey: throwaway.address, expiresAt: BigInt(expiresAt) },
      });
      return chat.grantChatKey({ tableId: TABLE, player: carol.address, chatKey: throwaway.address, expiresAt, signature: sig });
    },
    "not_seated",
  );

  // An expired grant goes quiet on its own.
  chat.resetLimitsForTests();
  run("UPDATE chat_keys SET expires_at = ? WHERE table_id = ? AND player = ?", now() - 10, TABLE, alice.address.toLowerCase());
  await refuses(
    "an expired chat key stops working",
    async () => chat.accept(aliceS, await sign(throwaway, 3, "still here?")),
    "not_seated",
  );
  run("UPDATE chat_keys SET expires_at = ? WHERE table_id = ? AND player = ?", now() + 3600, TABLE, alice.address.toLowerCase());

  // And if the seat behind the key is given up, the key stops too.
  chat.resetLimitsForTests();
  seats.delete(alice.address.toLowerCase());
  await refuses(
    "a chat key is only as good as the seat behind it",
    async () => chat.accept(aliceS, await sign(throwaway, 3, "I still hold seat 3, honest")),
    "not_seated",
  );
  seats.set(alice.address.toLowerCase(), 3);

  // ── History, mutes, reports ──────────────────────────────────────────────
  const hist = chat.history(TABLE, { forXId: bobS.xId });
  check("history comes back oldest first", hist.length > 1 && hist[0]!.id < hist[hist.length - 1]!.id, `${hist.length} messages`);
  check("every stored message still carries its signature", hist.every((m) => m.signature.startsWith("0x") && m.signature.length === 132));

  // ── What a browser checks for itself ─────────────────────────────────────
  // The relay's word is not the point: every browser re-checks every line against the seat's
  // wallet. That only works if a stored message carries everything signed (the nonce) and, for a
  // chat key, the seat's own grant for that key.
  const { checkChat } = await import("@howl/shared/chatcheck.ts");
  const seatPlayer = (seat: number): string | null => (seat === 3 ? alice.address : seat === 8 ? bob.address : null);
  const verdicts = await Promise.all(hist.map((m) => checkChat(m, seatPlayer(m.seat), config.chainId, config.howl)));
  check(
    "a browser can re-check every stored line on its own",
    verdicts.every((v) => v === "ok"),
    verdicts.filter((v) => v !== "ok").length ? `${verdicts.filter((v) => v !== "ok").length} not ok` : `${verdicts.length} ok`,
  );
  const keyed = hist.find((m) => m.signer === throwaway.address.toLowerCase());
  check(
    "a chat key's line carries the seat's own grant",
    keyed?.grant?.player.toLowerCase() === alice.address.toLowerCase() && keyed.grant.chatKey.toLowerCase() === throwaway.address.toLowerCase(),
  );
  check("and a direct line carries none", hist.filter((m) => m.signer === alice.address.toLowerCase()).every((m) => m.grant === null));
  if (keyed) {
    check("a doctored line fails the check", (await checkChat({ ...keyed, body: keyed.body + "!" }, alice.address, config.chainId, config.howl)) === "bad");
    check("so does a line moved to another seat", (await checkChat(keyed, bob.address, config.chainId, config.howl)) === "bad");
    check(
      "so does a key whose grant was signed by someone else",
      (await checkChat({ ...keyed, grant: { ...keyed.grant!, player: bob.address } }, bob.address, config.chainId, config.howl)) === "bad",
    );
    check(
      "and a key speaking after its grant ran out",
      (await checkChat({ ...keyed, sentAt: keyed.grant!.expiresAt + 3600 }, alice.address, config.chainId, config.howl)) === "bad",
    );
  }
  check("a line stored before nonces were kept says so", (await checkChat({ ...hist[0]!, nonce: null }, alice.address, config.chainId, config.howl)) === "old");

  const beforeMute = chat.history(TABLE, { forXId: bobS.xId }).length;
  chat.mute(bobS, aliceS.xId);
  const afterMute = chat.history(TABLE, { forXId: bobS.xId }).length;
  check("a mute hides that account's lines from the muter", afterMute < beforeMute, `${beforeMute} -> ${afterMute}`);
  check("but not from everyone else", chat.history(TABLE, { forXId: aliceS.xId }).length === beforeMute);
  check("the mute list reports it", chat.mute(bobS, "9999").muted.includes(aliceS.xId));
  chat.unmute(bobS, aliceS.xId);
  check("unmuting brings them back", chat.history(TABLE, { forXId: bobS.xId }).length === beforeMute);
  check("you can't mute yourself", (() => { try { chat.mute(bobS, bobS.xId); return false; } catch (e) { return (e as { code?: string }).code === "bad_mute"; } })());

  const target = hist[0]!.id;
  const rep = chat.report(bobS, target, "spoiling the game");
  check("a message can be reported", rep.reported === target);
  check("the report is stored for a human to read", Number(one<{ n: number }>("SELECT COUNT(*) AS n FROM reports WHERE message_id = ?", target)?.n) === 1);
  // A report must not be a silencing tool, or it becomes the griefing weapon.
  check(
    "reporting does NOT hide the message by itself",
    chat.history(TABLE, { forXId: aliceS.xId }).some((m) => m.id === target),
  );
  check("reporting a message that doesn't exist", (() => { try { chat.report(bobS, 999999); return false; } catch (e) { return (e as { code?: string }).code === "no_message"; } })());

  // ── Over the socket, end to end ──────────────────────────────────────────
  chat.resetLimitsForTests();
  // Every event a socket has received, kept from the moment it is created. The relay sends "hello"
  // synchronously while the upgrade is still being handled -- before `open` fires on this side --
  // so a listener attached after connecting misses it and waits forever. Recording from the start
  // means waitFor can look backwards as well as forwards.
  const seenEvents = new WeakMap<WebSocket, { event: string; data: Record<string, unknown> }[]>();

  const open = (): Promise<WebSocket> =>
    new Promise((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`);
      const inbox: { event: string; data: Record<string, unknown> }[] = [];
      seenEvents.set(ws, inbox);
      ws.on("message", (raw) => inbox.push(JSON.parse(String(raw)) as { event: string; data: Record<string, unknown> }));
      ws.once("open", () => resolve(ws));
      ws.once("error", reject);
    });

  const waitFor = (ws: WebSocket, event: string, ms = 8000): Promise<Record<string, unknown>> => {
    const inbox = seenEvents.get(ws) ?? [];
    const already = inbox.findIndex((m) => m.event === event);
    if (already !== -1) return Promise.resolve(inbox.splice(already, 1)[0]!.data);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`timed out waiting for "${event}"`)), ms);
      const onMsg = (raw: unknown) => {
        const parsed = JSON.parse(String(raw)) as { event: string; data: Record<string, unknown> };
        if (parsed.event !== event) return;
        clearTimeout(timer);
        ws.off("message", onMsg);
        resolve(parsed.data);
      };
      ws.on("message", onMsg);
    });
  };

  const speaker = await open();
  const spectator = await open();
  await Promise.all([waitFor(speaker, "hello"), waitFor(spectator, "hello")]);

  speaker.send(JSON.stringify({ kind: "watch", tableId: TABLE }));
  spectator.send(JSON.stringify({ kind: "watch", tableId: TABLE }));
  await Promise.all([waitFor(speaker, "watching"), waitFor(spectator, "watching")]);
  check("two sockets can watch one table", relay.watchers(TABLE).length === 2, `${relay.watchers(TABLE).length} watchers`);

  // The real Gate 2 shape: one browser speaks, the other receives it.
  const heard = waitFor(spectator, "chat");
  const live = await sign(alice, 3, "the relay carried this to the other browser");
  speaker.send(JSON.stringify({ kind: "chat", ...live }));
  const got = (await heard) as unknown as { seat: number; body: string; signature: string };
  check("a message sent on one socket arrives on the other", got.body === live.body, got.body);
  check("it arrives with its signature intact", got.signature === live.signature);
  check("and the seat the chain says, not the one claimed", got.seat === 3);

  // A spectator holds no seat, so it simply cannot produce a valid message.
  chat.resetLimitsForTests();
  const refusal = waitFor(spectator, "chat_refused");
  const forged = await sign(carol, 3, "I am definitely seat 3");
  spectator.send(JSON.stringify({ kind: "chat", ...forged }));
  const why = (await refusal) as unknown as { code: string };
  check("a spectator's message is refused, with a reason", why.code === "not_seated", why.code);

  // History over the socket.
  const histReq = waitFor(spectator, "chat_history");
  spectator.send(JSON.stringify({ kind: "chat_history", tableId: TABLE, limit: 5 }));
  const histData = (await histReq) as unknown as { messages: unknown[] };
  check("a spectator can read the history", Array.isArray(histData.messages) && histData.messages.length > 0, `${histData.messages.length} messages`);

  speaker.close();
  spectator.close();

  // ── Over HTTP ────────────────────────────────────────────────────────────
  const httpHist = await fetch(`${base}/tables/${TABLE}/chat?limit=3`);
  const httpBody = (await httpHist.json()) as { messages: { signature: string }[] };
  check("history is readable over HTTP without a login", httpHist.status === 200, `status ${httpHist.status}`);
  check("and those messages carry signatures too", httpBody.messages.every((m) => m.signature.length === 132));
  const muteNoAuth = await fetch(`${base}/mutes`);
  check("mutes need a login", muteNoAuth.status === 401, `status ${muteNoAuth.status}`);
  const reportNoAuth = await fetch(`${base}/reports`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ messageId: 1 }),
  });
  check("so does reporting", reportNoAuth.status === 401, `status ${reportNoAuth.status}`);

  restoreSeats();
  restorePhase();
  await new Promise<void>((r) => wss.close(() => r()));
  await new Promise<void>((r) => server.close(() => r()));
  closeDb();

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exitCode = failed ? 1 : 0;
}

await main();

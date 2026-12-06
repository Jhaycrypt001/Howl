// Gate check for 5b.5: at Night you hear only who's near you.
//
// Real sockets against a real server on its own port and its own database. Three seats and a
// spectator: Ann (X login) at seat 3, Ben and Cat (keys of their own) at seats 5 and 9. Everyone
// starts on their log, round the fire, where everyone hears everyone. Then Ann walks to her door,
// out of earshot, and Ben follows her there, and the checks are the ones that matter: a line said
// at the door reaches only who stood near it, live and in the catch-up, and the spectator hears only
// what's said at the fire. When the last Moon sets every line comes out, whispers marked.
import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { keccak256, toHex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { WebSocket, WebSocketServer } from "ws";

let passed = 0;
let failed = 0;
let lastCheck = "(none yet)";
function check(name: string, ok: boolean, detail = ""): void {
  if (ok) passed++;
  else failed++;
  lastCheck = name;
  console.log(`  ${ok ? "ok  " : "FAIL"} ${name}${detail ? `  ${detail}` : ""}`);
}
setTimeout(() => {
  console.log(`\nFAIL the smoke hung for 3 minutes; the last check reached was "${lastCheck}"`);
  console.log(`\n${passed} passed, ${failed + 1} failed`);
  process.exit(1);
}, 180_000).unref();

const PORT = 8798;
const TABLE = 8;

type Msg = { event: string; data: Record<string, unknown> };
type Line = { id: number; seat: number; body: string; heard: number };

async function main(): Promise<void> {
  process.env.HOWL_PORT = String(PORT);
  process.env.HOWL_PUBLIC_URL = `http://127.0.0.1:${PORT}`;
  process.env.KEEPER_ENABLED = "0";
  process.env.BOTS_ENABLED = "0";
  process.env.HOWL_DB = new URL("../../data/smoke-near.db", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
  const { rm } = await import("node:fs/promises");
  for (const suffix of ["", "-wal", "-shm"]) await rm(`${process.env.HOWL_DB}${suffix}`, { force: true });

  console.log(`5b.5 hearing smoke test against http://127.0.0.1:${PORT}\n`);

  // ── An old database, from before lines knew who heard them ───────────────
  {
    const { DatabaseSync } = await import("node:sqlite");
    const old = new DatabaseSync(process.env.HOWL_DB);
    old.exec(`CREATE TABLE messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT, table_id INTEGER NOT NULL, seat INTEGER NOT NULL, signer TEXT NOT NULL,
      x_id TEXT, body TEXT NOT NULL, signature TEXT NOT NULL, sent_at INTEGER NOT NULL, nonce INTEGER, grant_json TEXT,
      recv_at INTEGER NOT NULL, moon INTEGER NOT NULL DEFAULT 0, hidden INTEGER NOT NULL DEFAULT 0)`);
    old.exec("INSERT INTO messages (table_id, seat, signer, body, signature, sent_at, recv_at) VALUES (99, 1, '0x', 'said last week', '0x', 1, 1)");
    old.close();
  }

  const { db, closeDb, run, now, one } = await import("../db.ts");
  const { Router } = await import("../http.ts");
  const { routes } = await import("../routes.ts");
  const relay = await import("../relay/index.ts");
  const chat = await import("../relay/chat.ts");
  const night = await import("./index.ts");
  const { config } = await import("../config.ts");
  const { chatDomain, CHAT_TYPES, normalizeBody } = await import("@howl/shared/chat.ts");
  const { nightProof, HEARD_ALL, FIRE_BIT, seatBit, isWhisper, heardCount } = await import("@howl/shared/night.ts");
  const sq = await import("@howl/shared/square.ts");

  db();
  const cols = (db().prepare("PRAGMA table_info(messages)").all() as { name: string }[]).map((c) => c.name);
  check("an old database gains the heard column", cols.includes("heard"), cols.join(","));
  const oldRow = one<{ heard: number }>("SELECT heard FROM messages WHERE body = 'said last week'");
  check("a line from before is heard by everyone", oldRow?.heard === HEARD_ALL, String(oldRow?.heard));

  const router = new Router();
  routes(router);
  const server = createServer((req, res) => void router.handle(req, res));
  const wss = new WebSocketServer({ noServer: true });
  relay.attachRelay(server, wss);
  await new Promise<void>((r) => server.listen(PORT, "127.0.0.1", r));
  // the walkers stand still for a while during the checks: don't send them home for being quiet
  night.setQuietForTests(120_000);

  const ann = privateKeyToAccount(generatePrivateKey());
  const ben = privateKeyToAccount(generatePrivateKey());
  const cat = privateKeyToAccount(generatePrivateKey());
  const stranger = privateKeyToAccount(generatePrivateKey());
  const seats = new Map<string, number>([
    [ann.address.toLowerCase(), 3],
    [ben.address.toLowerCase(), 5],
    [cat.address.toLowerCase(), 9],
  ]);
  const restoreSeats = chat.setSeatLookupForTests(async (tableId, player) => {
    const seat = tableId === TABLE ? seats.get(player.toLowerCase()) : undefined;
    return seat === undefined ? { seated: false, seat: 0 } : { seated: true, seat };
  });
  let phase = { name: "Night", moon: 1 };
  const restorePhase = chat.setPhaseLookupForTests(async () => phase);

  const sessionFor = (xId: string, handle: string): string => {
    const id = `s-${xId}`;
    const secret = randomBytes(24).toString("base64url");
    run("INSERT INTO accounts (x_id, x_id_hash, handle, name, created_at, last_seen) VALUES (?,?,?,?,?,?)", xId, keccak256(toHex(xId)), handle, handle, now(), now());
    run("INSERT INTO sessions (id, x_id, secret_hash, created_at, expires_at, last_seen) VALUES (?,?,?,?,?,?)", id, xId, createHash("sha256").update(secret).digest("hex"), now(), now() + 3600, now());
    return `howl_session=${id}.${secret}`;
  };
  const ANN_X = "5700001";
  const annCookie = sessionFor(ANN_X, "ann_near");
  run(
    "INSERT INTO seat_passes (table_id, x_id, player, is_bot, deadline, signature, issued_at, seat, revoked) VALUES (?,?,?,?,?,?,?,?,0)",
    TABLE,
    ANN_X,
    ann.address,
    0,
    now() + 3600,
    "0x00",
    now(),
    null,
  );
  const lurkerCookie = sessionFor("5700002", "lurker_near");

  const inboxes = new WeakMap<WebSocket, Msg[]>();
  const sockets: WebSocket[] = [];
  const open = (cookie?: string): Promise<WebSocket> =>
    new Promise((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`, cookie ? { headers: { cookie } } : {});
      const inbox: Msg[] = [];
      inboxes.set(ws, inbox);
      sockets.push(ws);
      ws.on("message", (raw) => inbox.push(JSON.parse(String(raw)) as Msg));
      ws.once("open", () => resolve(ws));
      ws.once("error", reject);
    });
  const say = (ws: WebSocket, kind: string, data: Record<string, unknown> = {}) => ws.send(JSON.stringify({ kind, ...data }));
  const next = (ws: WebSocket, event: string, ok: (d: Record<string, unknown>) => boolean = () => true, ms = 4000): Promise<Record<string, unknown> | null> => {
    const inbox = inboxes.get(ws) ?? [];
    return new Promise((resolve) => {
      const t0 = Date.now();
      const look = () => {
        const i = inbox.findIndex((m) => m.event === event && ok(m.data));
        if (i !== -1) return resolve(inbox.splice(i, 1)[0]!.data);
        if (Date.now() - t0 > ms) return resolve(null);
        setTimeout(look, 20);
      };
      look();
    });
  };
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const signed = async (acct: typeof ann, at = now()) => ({ at, sigs: [await acct.signMessage({ message: nightProof(TABLE, at) })] });
  type Hearing = { tableId: number | null; seat: number | null; why?: string };
  const hear = async (ws: WebSocket, extra: Record<string, unknown> = {}) => {
    say(ws, "hear", { tableId: TABLE, ...extra });
    return (await next(ws, "hearing")) as Hearing | null;
  };
  const watch = async (ws: WebSocket) => {
    say(ws, "watch", { tableId: TABLE });
    await next(ws, "watching");
  };

  let nonce = 0;
  const line = async (who: typeof ann, seat: number, text: string) => {
    const n = ++nonce;
    const sentAt = now();
    const body = normalizeBody(text);
    const signature = await who.signTypedData({
      domain: chatDomain(config.chainId, config.howl),
      types: CHAT_TYPES,
      primaryType: "Chat",
      message: { table: BigInt(TABLE), seat, sentAt: BigInt(sentAt), nonce: BigInt(n), body },
    });
    return { tableId: TABLE, seat, sentAt, nonce: n, body: text, signature };
  };
  /** Says a line from a socket and returns it as the relay stored it (from the speaker's own echo). */
  const speak = async (ws: WebSocket, who: typeof ann, seat: number, text: string): Promise<Line | null> => {
    say(ws, "chat", await line(who, seat, text));
    return (await next(ws, "chat", (d) => d.body === text)) as unknown as Line | null;
  };
  /** Whether a socket was sent a line, waiting a little for it. */
  const got = async (ws: WebSocket, text: string, ms = 600) => (await next(ws, "chat", (d) => d.body === text, ms)) !== null;
  const historyOf = async (ws: WebSocket) => {
    say(ws, "chat_history", { tableId: TABLE });
    const h = (await next(ws, "chat_history")) as { hushed: boolean; messages: Line[] } | null;
    return { hushed: h?.hushed, bodies: (h?.messages ?? []).map((m) => m.body), lines: h?.messages ?? [] };
  };
  /** Walks a seat's figure toward a spot as fast as the room allows, until it's there. */
  const walk = async (ws: WebSocket, seat: number, to: { x: number; z: number }) => {
    for (let i = 0; i < 80; i++) {
      say(ws, "night_pos", { p: [to.x, to.z, 0, 0] });
      await sleep(150);
      const p = night.positionOf(TABLE, seat);
      if (Math.hypot(p.x - to.x, p.z - to.z) < 0.3) return p;
    }
    return night.positionOf(TABLE, seat);
  };

  // ── Proving which seat a chat socket hears as ──────────────────────────────
  const annChat = await open(annCookie);
  await watch(annChat);
  const hA = await hear(annChat);
  check("a chat socket with an X login holding a seat hears as that seat", hA?.seat === 3, JSON.stringify(hA));

  const benChat = await open();
  await watch(benChat);
  const hB = await hear(benChat, await signed(ben));
  check("a chat socket proves its seat with the seat's own key", hB?.seat === 5, JSON.stringify(hB));

  const catChat = await open();
  await watch(catChat);
  const hC = await hear(catChat, await signed(cat));
  check("...and a third seat", hC?.seat === 9, JSON.stringify(hC));

  const spec = await open();
  await watch(spec);
  const hS = await hear(spec);
  check("a socket that proves nothing hears as a spectator", hS?.seat === null && hS.why === "no_proof", JSON.stringify(hS));

  const lurk = await open(lurkerCookie);
  await watch(lurk);
  const hL = await hear(lurk);
  check("an X login with no seat pass here hears as a spectator", hL?.seat === null, JSON.stringify(hL));

  const odd = await open();
  await watch(odd);
  const hO = await hear(odd, await signed(stranger));
  check("a key with no seat here hears as a spectator", hO?.seat === null && hO.why === "not_seated", JSON.stringify(hO));
  const hOld = await hear(odd, await signed(ben, now() - 3600));
  check("an hour-old proof proves nothing", hOld?.seat === null && hOld.why === "bad_clock", JSON.stringify(hOld));

  // ── Round the fire, everyone hears everyone ──────────────────────────────────
  const l1 = await speak(benChat, ben, 5, "who sealed first last moon?");
  check("a line said from a log is heard by every seat and at the fire", l1?.heard === HEARD_ALL, String(l1?.heard));
  check("...it reaches the other seats", (await got(annChat, l1!.body)) && (await got(catChat, l1!.body)));
  check("...and the spectators", (await got(spec, l1!.body)) && (await got(lurk, l1!.body)));

  // ── Ann walks to her door, out of earshot ──────────────────────────────────
  const annWalk = await open(annCookie);
  say(annWalk, "night_join", { tableId: TABLE });
  const wA = await next(annWalk, "night_welcome");
  check("Ann's walking socket holds seat 3", wA?.seat === 3, JSON.stringify(wA));
  const door3 = sq.doorstep(3, 1.2);
  const atDoor = await walk(annWalk, 3, door3);
  const fromFire = Math.hypot(atDoor.x, atDoor.z);
  check("Ann reaches her door, far from the fire", fromFire > 25, `${fromFire.toFixed(1)} m out`);

  const l2 = await speak(annChat, ann, 3, "nobody can hear me out here");
  check("a line said alone at a door is heard only by its speaker", l2?.heard === seatBit(3), String(l2?.heard));
  check("...it is a whisper", !!l2 && isWhisper(l2.heard) && heardCount(l2.heard) === 1);
  check("...it reaches no other seat", !(await got(benChat, l2!.body)) && !(await got(catChat, l2!.body)));
  check("...and no spectator", !(await got(spec, l2!.body)) && !(await got(lurk, l2!.body)));

  // ── Ben follows her ─────────────────────────────────────────────────────────
  const benWalk = await open();
  say(benWalk, "night_join", { tableId: TABLE, ...(await signed(ben)) });
  const wB = await next(benWalk, "night_welcome");
  check("Ben's walking socket holds seat 5", wB?.seat === 5, JSON.stringify(wB));
  const nearAnn = { x: door3.x + 1.5, z: door3.z };
  const benAt = await walk(benWalk, 5, nearAnn);
  check("Ben stands by Ann's door", Math.hypot(benAt.x - atDoor.x, benAt.z - atDoor.z) < 3);

  await sleep(2_100); // a seat may say one line every two seconds
  const l3 = await speak(annChat, ann, 3, "i think it's seat 10. tell nobody");
  check("a line said at the door is heard by whoever stands there", l3?.heard === (seatBit(3) | seatBit(5)), String(l3?.heard));
  check("...Ben hears it", await got(benChat, l3!.body));
  check("...Cat, on her log, doesn't", !(await got(catChat, l3!.body)));
  check("...nor any spectator", !(await got(spec, l3!.body)) && !(await got(lurk, l3!.body)));

  const l4 = await speak(benChat, ben, 5, "deal. i'll push seat 12 at the fire");
  check("Ben's answer reaches Ann and nobody else", (await got(annChat, l4!.body)) && !(await got(catChat, l4!.body)) && !(await got(spec, l4!.body)));

  const l5 = await speak(catChat, cat, 9, "where did 4 and 6 go?");
  check("a line at the fire with two seats away is heard by the rest and the fire", l5?.heard === (HEARD_ALL & ~seatBit(3) & ~seatBit(5)), String(l5?.heard));
  check("...the two at the door don't hear it", !(await got(annChat, l5!.body)) && !(await got(benChat, l5!.body)));
  check("...a spectator does", await got(spec, l5!.body));

  // ── Catching up hears the same ─────────────────────────────────────────────
  const hAnn = await historyOf(annChat);
  check("Ann's catch-up: what she heard, nothing else", hAnn.hushed === true && hAnn.bodies.join("|") === [l1, l2, l3, l4].map((l) => l!.body).join("|"), hAnn.bodies.join(" | "));
  const hCat = await historyOf(catChat);
  check("Cat's catch-up: the fire, not the door", hCat.bodies.join("|") === [l1, l5].map((l) => l!.body).join("|"), hCat.bodies.join(" | "));
  const hSpec = await historyOf(spec);
  check("a spectator's catch-up: only what was said at the fire", hSpec.bodies.join("|") === [l1, l5].map((l) => l!.body).join("|"), hSpec.bodies.join(" | "));
  const http = (await (await fetch(`http://127.0.0.1:${PORT}/tables/${TABLE}/chat`)).json()) as { hushed: boolean; messages: Line[] };
  check("the public page shows what a spectator hears", http.hushed === true && http.messages.map((m) => m.body).join("|") === [l1, l5].map((l) => l!.body).join("|"));
  const fresh = await open();
  await watch(fresh);
  const hF = await historyOf(fresh);
  check("a socket that never said who it is gets the spectator's catch-up", hF.bodies.join("|") === [l1, l5].map((l) => l!.body).join("|"));
  check("every line carries who heard it", hAnn.lines.every((l) => typeof l.heard === "number") && (hAnn.lines[0]?.heard ?? 0) === HEARD_ALL);
  check("the fire bit is what a spectator hears by", (l2!.heard & FIRE_BIT) === 0 && (l5!.heard & FIRE_BIT) !== 0);

  // ── The last Moon sets: every line comes out ──────────────────────────────
  phase = { name: "Night", moon: 4 };
  const after = await historyOf(catChat);
  check("once the last Moon has set, every line is out", after.hushed === false && after.bodies.length === 5, after.bodies.join(" | "));
  check("...with the whispers marked", after.lines.filter((l) => isWhisper(l.heard)).map((l) => l.body).join("|") === [l2, l3, l4, l5].map((l) => l!.body).join("|"));
  const httpAfter = (await (await fetch(`http://127.0.0.1:${PORT}/tables/${TABLE}/chat`)).json()) as { hushed: boolean; messages: Line[] };
  check("...on the public page too", httpAfter.hushed === false && httpAfter.messages.length === 5);

  phase = { name: "Revealing", moon: 4 };
  await sleep(2_100);
  const l6 = await speak(annChat, ann, 3, "so who was it");
  check("a line said while the cards are revealed is heard by everyone, wherever they stand", l6?.heard === HEARD_ALL, String(l6?.heard));
  check("...and reaches everyone", (await got(catChat, l6!.body)) && (await got(spec, l6!.body)) && (await got(benChat, l6!.body)));

  // ── Done ────────────────────────────────────────────────────────────────────
  restoreSeats();
  restorePhase();
  night.setQuietForTests(null);
  for (const ws of sockets) ws.close();
  await sleep(100);
  wss.close();
  server.close();
  closeDb();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  console.log(`\n${passed} passed, ${failed + 1} failed`);
  process.exit(1);
});

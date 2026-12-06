// Gate check for 5.5 (live presence) and 5.6 (the mask kept on the account).
//
// Real sockets against a real server on its own port and its own database: walkers join, move, see
// each other only when near, wave, change masks, leave, and the 61st opens a second Hollow. The
// properties that matter most are the ones a browser could try to break: it can't name itself,
// can't learn anyone's X id, and can't put its figure outside the clearing.
import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { keccak256, toHex } from "viem";
import { WebSocket, WebSocketServer } from "ws";

let passed = 0;
let failed = 0;
/** The last check reached, for the watchdog. */
let lastCheck = "(none yet)";
function check(name: string, ok: boolean, detail = ""): void {
  if (ok) passed++;
  else failed++;
  lastCheck = name;
  console.log(`  ${ok ? "ok  " : "FAIL"} ${name}${detail ? `  ${detail}` : ""}`);
}
// A run takes about a minute. One once sat for an hour, until a test session expired and the server
// closed its socket, so a stuck run now fails loudly and says where it got to.
setTimeout(() => {
  console.log(`\nFAIL the smoke hung for 3 minutes; the last check reached was "${lastCheck}"`);
  console.log(`\n${passed} passed, ${failed + 1} failed`);
  process.exit(1);
}, 180_000).unref();

const PORT = 8795;

type Msg = { event: string; data: Record<string, unknown> };
type Tick = { at: number; here: number; p: (number | null)[][]; meet?: [number, string][]; gone?: number[] };

async function main(): Promise<void> {
  process.env.HOWL_PORT = String(PORT);
  process.env.HOWL_PUBLIC_URL = `http://127.0.0.1:${PORT}`;
  process.env.KEEPER_ENABLED = "0";
  process.env.HOWL_DB = new URL("../../data/smoke-hollow.db", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
  const { rm } = await import("node:fs/promises");
  for (const suffix of ["", "-wal", "-shm"]) await rm(`${process.env.HOWL_DB}${suffix}`, { force: true });

  console.log(`5.5 Hollow presence smoke test against http://127.0.0.1:${PORT}\n`);
  const { db, closeDb, one, run, now } = await import("../db.ts");
  const { Router } = await import("../http.ts");
  const { routes } = await import("../routes.ts");
  const relay = await import("../relay/index.ts");
  const hollow = await import("./index.ts");

  db();
  const router = new Router();
  routes(router);
  const server = createServer((req, res) => void router.handle(req, res));
  const wss = new WebSocketServer({ noServer: true });
  relay.attachRelay(server, wss);
  await new Promise<void>((r) => server.listen(PORT, "127.0.0.1", r));

  const sessionFor = (xId: string, handle: string): string => {
    const id = `s-${xId}`;
    const secret = randomBytes(24).toString("base64url");
    run("INSERT INTO accounts (x_id, x_id_hash, handle, name, created_at, last_seen) VALUES (?,?,?,?,?,?)", xId, keccak256(toHex(xId)), handle, handle, now(), now());
    run(
      "INSERT INTO sessions (id, x_id, secret_hash, created_at, expires_at, last_seen) VALUES (?,?,?,?,?,?)",
      id,
      xId,
      createHash("sha256").update(secret).digest("hex"),
      now(),
      now() + 3600,
      now(),
    );
    return `howl_session=${id}.${secret}`;
  };
  const BOB_X = "5500002";
  // the way a browser really sends it: other cookies around the session one
  const bobCookie = `theme=dark; ${sessionFor(BOB_X, "bob_hollow")}; seen=%E2%9C%93`;

  // every event a socket gets, from the moment it opens (the relay says hello before `open` fires)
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
  /** The next event of this kind matching `ok`, looking back through what already arrived first. */
  const next = (ws: WebSocket, event: string, ok: (d: Record<string, unknown>) => boolean = () => true, ms = 4000): Promise<Record<string, unknown> | null> => {
    const inbox = inboxes.get(ws) ?? [];
    return new Promise((resolve) => {
      const t0 = Date.now();
      const look = () => {
        const i = inbox.findIndex((m) => m.event === event && ok(m.data));
        if (i !== -1) return resolve(inbox.splice(0, i + 1).at(-1)!.data);
        if (Date.now() - t0 > ms) return resolve(null);
        setTimeout(look, 20);
      };
      look();
    });
  };
  const drain = (ws: WebSocket) => inboxes.get(ws)?.splice(0);
  const tickWhere = async (ws: WebSocket, ok: (t: Tick) => boolean, ms = 4000) => (await next(ws, "hollow_tick", (d) => ok(d as unknown as Tick), ms)) as unknown as Tick | null;
  const seen = (t: Tick | null, id: number) => t?.p.find((r) => r[0] === id) ?? null;
  const join = async (ws: WebSocket, x: number, z: number, mask = 0) => {
    say(ws, "hollow_join", { x, z, yaw: 0, mask });
    return (await next(ws, "hollow_welcome")) as { id: number; hollow: number; here: number; cap: number; mask: number; saved: boolean } | null;
  };
  // positions are rate-limited per socket, so each move waits out the gap first
  const move = async (ws: WebSocket, p: unknown[]) => {
    await new Promise((r) => setTimeout(r, 140));
    say(ws, "hollow_pos", { p });
  };

  // ── Joining ──────────────────────────────────────────────────────────────
  const a = await open();
  const b = await open(bobCookie);
  const c = await open();
  const hello = (await next(b, "hello")) as { loggedIn?: boolean; handle?: string } | null;
  check("a socket opened with a real Cookie header is logged in (the session cookie among others)", hello?.loggedIn === true && hello.handle === "bob_hollow", JSON.stringify(hello));
  const wa = await join(a, 20, 0, 3);
  const wb = await join(b, 0, 0, 2);
  const wc = await join(c, -20, 0);
  check("the first walker is in Hollow 1 with a small id", wa?.hollow === 1 && typeof wa.id === "number" && wa.id > 0 && wa.id < 1000, JSON.stringify(wa));
  check("each walker gets its own id", !!wa && !!wb && !!wc && new Set([wa.id, wb.id, wc.id]).size === 3);
  check("the Hollow's size is 60", wa?.cap === 60);
  check("a guest keeps the mask its browser picked", wa?.mask === 3 && wa.saved === false);
  if (!wa || !wb || !wc) throw new Error("joins failed");

  // ── Who sees whom ────────────────────────────────────────────────────────
  // a at +20, b at 0, c at -20: a and c are 40 m apart, beyond the 30 m anyone sees
  const ta = await tickWhere(a, (t) => !!seen(t, wb.id));
  check("a sees b, 20 m away", !!seen(ta, wb.id));
  check("a doesn't see c, 40 m away", ta !== null && !seen(ta, wc.id), JSON.stringify(ta?.p));
  const tb = await tickWhere(b, (t) => !!seen(t, wa.id) && !!seen(t, wc.id));
  check("b, in the middle, sees both", !!tb);
  check("ticks say how many are in this Hollow", ta?.here === 3, String(ta?.here));

  // names: the server's, never the browser's
  drain(a);
  drain(c);
  await move(c, [18, 1, 1.2, 3.5, 0, 5, null, null]); // c walks over to a
  const tc = await tickWhere(a, (t) => !!seen(t, wc.id));
  const cRow = seen(tc, wc.id);
  check("c walking up is seen by a", !!cRow);
  check("with the position it sent", cRow?.[1] === 18 && cRow[2] === 1 && cRow[3] === 1.2 && cRow[4] === 3.5, JSON.stringify(cRow));
  check("and the mask it now wears", cRow?.[6] === 5);
  check("a stranger coming into view arrives with a name", tc?.meet?.some(([id, name]) => id === wc.id && name === "Guest") ?? false, JSON.stringify(tc?.meet));

  // b's name, as everyone else hears it
  const c2 = await open();
  const wc2 = await join(c2, 1, 1);
  const tNames = await tickWhere(c2, (t) => (t.meet ?? []).length >= 1 && !!seen(t, wb.id));
  check("a logged-in walker is named by their X handle", tNames?.meet?.some(([id, name]) => id === wb.id && name === "@bob_hollow") ?? false, JSON.stringify(tNames?.meet));
  check("nothing anyone receives carries an X id", !JSON.stringify(inboxes.get(c2)).includes(BOB_X) && !JSON.stringify(tNames).includes(BOB_X));

  // a browser can't rename itself, or leave the clearing
  drain(a);
  await move(c, [1000, 0, 0, 1, 0, 0, null, null]);
  say(c, "hollow_join", { name: "@jhayycrypt" });
  const tFar = await tickWhere(b, (t) => (seen(t, wc.id)?.[1] ?? 0) > 25);
  const far = seen(tFar, wc.id);
  check("a position outside the clearing is put back on its edge", !!far && Math.hypot(Number(far[1]), Number(far[2])) <= 29.5 + 1e-6, JSON.stringify(far));
  const rejoin = (await next(c, "hollow_welcome")) as { id: number } | null;
  check("joining again keeps the same walker", rejoin?.id === wc.id);
  const tAfter = await tickWhere(c2, () => true);
  check("a name sent by the browser is ignored", !JSON.stringify(inboxes.get(c2)).includes("jhayycrypt") && !JSON.stringify(tAfter).includes("jhayycrypt"));
  await move(c, [Number.NaN, 0, 0, 0, 0]);
  await move(c, ["5", 0, 0, 0, 0]);
  await move(c, [3, 3]);
  await new Promise((r) => setTimeout(r, 450));
  drain(b);
  const tKept = await tickWhere(b, (t) => !!seen(t, wc.id));
  const kept = seen(tKept, wc.id);
  check("NaN, text and short positions are all dropped", kept !== null && Math.hypot(Number(kept[1]), Number(kept[2])) > 25, JSON.stringify(kept));

  // positions faster than ~8 a second are dropped, not queued
  await new Promise((r) => setTimeout(r, 200));
  for (const x of [5, 6, 7, 8, 9]) say(c, "hollow_pos", { p: [x, 2, 0, 1, 0, 0] });
  await new Promise((r) => setTimeout(r, 500));
  drain(b);
  const tBurst = await tickWhere(b, (t) => !!seen(t, wc.id));
  check("a burst of positions keeps only the first", seen(tBurst, wc.id)?.[1] === 5, JSON.stringify(seen(tBurst, wc.id)));

  // ── Leaving view, and leaving ────────────────────────────────────────────
  // c is at (5, 2), 15 m from a: in view. Walk it to the far side.
  await move(a, [20, 0, 0, 0, 0, 3]);
  await tickWhere(a, (t) => !!seen(t, wc.id));
  await move(c, [-20, -5, 0, 2, 0, 0]);
  const tGone = await tickWhere(a, (t) => (t.gone ?? []).includes(wc.id));
  check("someone walking out of range is reported gone", !!tGone && !seen(tGone, wc.id));

  // ── Emotes ───────────────────────────────────────────────────────────────
  drain(a);
  say(b, "hollow_emote", { e: 1 });
  const emA = (await next(a, "hollow_emote")) as { id: number; e: number } | null;
  check("a wave reaches whoever can see you", emA?.id === wb.id && emA.e === 1);
  say(b, "hollow_emote", { e: 2 });
  check("a second emote within a second is dropped", (await next(a, "hollow_emote", () => true, 600)) === null);
  await new Promise((r) => setTimeout(r, 1000));
  say(b, "hollow_emote", { e: 3 });
  check("an emote that isn't a wave or a bow is dropped", (await next(a, "hollow_emote", () => true, 500)) === null);
  say(b, "hollow_emote", { e: 2 });
  check("a bow after the gap goes through", ((await next(a, "hollow_emote")) as { e: number } | null)?.e === 2);

  // ── 5.6 the mask, kept on the account ────────────────────────────────────
  say(a, "hollow_mask", { mask: 4 });
  const ma = (await next(a, "hollow_mask")) as { saved: boolean; reason?: string } | null;
  check("a guest's mask isn't saved anywhere but their browser", ma?.saved === false && ma.reason === "not_logged_in");
  say(b, "hollow_mask", { mask: 15 });
  check("a mask that doesn't exist is refused", ((await next(b, "hollow_mask")) as { reason?: string } | null)?.reason === "bad_mask");
  say(b, "hollow_mask", { mask: 7 });
  const mb = (await next(b, "hollow_mask", (d) => d.saved === true)) as { saved: boolean; mask: number } | null;
  const row = one<{ mask: number | null }>("SELECT mask FROM accounts WHERE x_id = ?", BOB_X);
  check("a logged-in walker's mask is kept on their account", mb?.mask === 7 && row?.mask === 7, JSON.stringify(row));
  const b2 = await open(bobCookie);
  const wb2 = await join(b2, 2, 2, 1);
  check("and it's their mask in another browser, over whatever that browser had", wb2?.mask === 7 && wb2.saved === true, JSON.stringify(wb2));

  // ── Mute over the socket needs the login the cookie fix now carries ──────
  say(b2, "mutes");
  check("a logged-in socket can read its mute list", !!(await next(b2, "mutes")));
  say(a, "mutes");
  check("a guest socket is told to log in", ((await next(a, "chat_refused")) as { code?: string } | null)?.code === "not_logged_in");

  // ── Closing a socket leaves the Hollow ───────────────────────────────────
  drain(a);
  b.close();
  const tLeft = await tickWhere(a, (t) => (t.gone ?? []).includes(wb.id));
  check("a closed socket's figure goes", !!tLeft);

  // ── A tab put away without closing: silence takes its figure out ─────────
  // a keeps talking (the same spot, over and over, as a browser standing still does); c, c2 and b2
  // go quiet. The real wait is 10 s; the seam shortens it so the test doesn't sit through it. Not
  // below 1.5 s: client and server share this one process, and on a busy machine (the bots' proof
  // workers running) a 700 ms window once caught `a` itself in a stall and took it out.
  hollow.setQuietForTests(1500);
  drain(a);
  drain(c);
  const keep = setInterval(() => say(a, "hollow_pos", { p: [20, 0, 0, 0, 0, 3] }), 150);
  const quiet = (await next(c, "hollow_left", () => true, 4000)) as { reason?: string } | null;
  check("a walker silent too long is taken out, and told why", quiet?.reason === "quiet", JSON.stringify(quiet));
  const tQuiet = await tickWhere(a, (t) => !seen(t, wb2!.id) && !seen(t, wc2!.id));
  check("the others stop seeing a silent walker", !!tQuiet, JSON.stringify(tQuiet));
  const aTold = inboxes.get(a)?.some((m) => m.event === "hollow_left") ?? false;
  drain(a);
  const tStill = await tickWhere(a, () => true);
  check("a walker that keeps talking stays, even standing still", !aTold && !!tStill && tStill.here === 1, JSON.stringify({ aTold, here: tStill?.here }));
  clearInterval(keep);
  hollow.setQuietForTests(null);
  const wBack = await join(c, -20, -5);
  check("a tab that wakes up joins again as a newcomer", !!wBack && wBack.id !== wc!.id, JSON.stringify(wBack));

  // ── The 61st walker opens a second Hollow ────────────────────────────────
  const inOne = hollow.hollowCounts().find((h) => h.hollow === 1)?.here ?? 0;
  const extra: WebSocket[] = [];
  for (let k = inOne; k < 60; k++) extra.push(await open());
  const welcomes = await Promise.all(extra.map((ws, k) => join(ws, (k % 10) - 5, Math.floor(k / 10) - 3)));
  check("Hollow 1 fills to 60", welcomes.every((w) => w?.hollow === 1) && hollow.hollowCounts()[0]?.here === 60, JSON.stringify(hollow.hollowCounts()));
  const late = await open();
  const wLate = await join(late, 0, 0);
  check("the 61st walker is in Hollow 2", wLate?.hollow === 2, JSON.stringify(wLate));
  const tLate = await tickWhere(late, () => true);
  check("Hollow 2 sees nobody from Hollow 1, even standing in the same spot", tLate !== null && tLate.p.length === 0 && tLate.here === 1, JSON.stringify(tLate));
  const tCrowd = await tickWhere(extra[0]!, (t) => t.here === 60);
  check("a walker in a full Hollow is sent at most the nearest 40", !!tCrowd && tCrowd.p.length <= 40 && tCrowd.p.length > 0, String(tCrowd?.p.length));
  extra[0]!.close();
  await new Promise((r) => setTimeout(r, 300));
  const again = await open();
  const wAgain = await join(again, 0, 0);
  check("a place freed in Hollow 1 is filled before Hollow 2 grows", wAgain?.hollow === 1, JSON.stringify(wAgain));

  for (const ws of sockets) ws.close();
  await new Promise((r) => setTimeout(r, 400));
  check("everyone gone, no Hollow stays open", hollow.hollowCounts().length === 0, JSON.stringify(hollow.hollowCounts()));

  for (const cl of wss.clients) cl.terminate();
  wss.close();
  await new Promise<void>((r) => server.close(() => r()));
  closeDb();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exitCode = failed ? 1 : 0;
}

await main();

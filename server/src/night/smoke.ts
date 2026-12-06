// Gate check for 5b.4: the square at Night, live.
//
// Real sockets against a real server on its own port and its own database. A seat is proved by an X
// login holding a seat pass, or by a signature from the seat's key; a socket that proves nothing
// only watches. The checks that matter most are the ones a browser could try to break: moving a
// seat it doesn't hold, jumping across the square, standing outside it.
//
// Then the bots, run by hand on the same clock the room uses: the ways they find round the square
// never walk through a log, the hearth or a cottage, no more than four are up at once, some go to
// read their card at their door, and every one of them is back on its log when the Night ends.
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

const PORT = 8796;
const TABLE = 7;

type Msg = { event: string; data: Record<string, unknown> };
type Tick = { at: number; p: number[][] };

async function main(): Promise<void> {
  process.env.HOWL_PORT = String(PORT);
  process.env.HOWL_PUBLIC_URL = `http://127.0.0.1:${PORT}`;
  process.env.KEEPER_ENABLED = "0";
  process.env.BOTS_ENABLED = "0";
  process.env.HOWL_DB = new URL("../../data/smoke-night.db", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
  const { rm } = await import("node:fs/promises");
  for (const suffix of ["", "-wal", "-shm"]) await rm(`${process.env.HOWL_DB}${suffix}`, { force: true });

  console.log(`5b.4 night room smoke test against http://127.0.0.1:${PORT}\n`);
  const { db, closeDb, run, now } = await import("../db.ts");
  const { Router } = await import("../http.ts");
  const { routes } = await import("../routes.ts");
  const relay = await import("../relay/index.ts");
  const chat = await import("../relay/chat.ts");
  const night = await import("./index.ts");
  const { nightProof } = await import("@howl/shared/night.ts");
  const sq = await import("@howl/shared/square.ts");

  db();
  const router = new Router();
  routes(router);
  const server = createServer((req, res) => void router.handle(req, res));
  const wss = new WebSocketServer({ noServer: true });
  relay.attachRelay(server, wss);
  await new Promise<void>((r) => server.listen(PORT, "127.0.0.1", r));

  // The seats, stood in for the chain: Ann (X login) at seat 3, Ben (a key of his own) at seat 5.
  const ann = privateKeyToAccount(generatePrivateKey());
  const ben = privateKeyToAccount(generatePrivateKey());
  const stranger = privateKeyToAccount(generatePrivateKey());
  const seats = new Map<string, number>([
    [ann.address.toLowerCase(), 3],
    [ben.address.toLowerCase(), 5],
  ]);
  const restoreSeats = chat.setSeatLookupForTests(async (tableId, player) => {
    const seat = tableId === TABLE ? seats.get(player.toLowerCase()) : undefined;
    return seat === undefined ? { seated: false, seat: 0 } : { seated: true, seat };
  });

  const sessionFor = (xId: string, handle: string): string => {
    const id = `s-${xId}`;
    const secret = randomBytes(24).toString("base64url");
    run("INSERT INTO accounts (x_id, x_id_hash, handle, name, created_at, last_seen) VALUES (?,?,?,?,?,?)", xId, keccak256(toHex(xId)), handle, handle, now(), now());
    run("INSERT INTO sessions (id, x_id, secret_hash, created_at, expires_at, last_seen) VALUES (?,?,?,?,?,?)", id, xId, createHash("sha256").update(secret).digest("hex"), now(), now() + 3600, now());
    return `howl_session=${id}.${secret}`;
  };
  const ANN_X = "5600001";
  const annCookie = sessionFor(ANN_X, "ann_night");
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
  // logged in, but holding no seat pass at this table
  const lurkerCookie = sessionFor("5600002", "lurker_night");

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
        if (i !== -1) return resolve(inbox.splice(0, i + 1).at(-1)!.data);
        if (Date.now() - t0 > ms) return resolve(null);
        setTimeout(look, 20);
      };
      look();
    });
  };
  const tickWhere = async (ws: WebSocket, ok: (t: Tick) => boolean, ms = 4000) => (await next(ws, "night_tick", (d) => ok(d as unknown as Tick), ms)) as unknown as Tick | null;
  /** The first tick sent after now: anything already waiting is from before. */
  const fresh = (ws: WebSocket, ok: (t: Tick) => boolean = () => true) => {
    inboxes.get(ws)?.splice(0);
    return tickWhere(ws, ok);
  };
  const row = (t: Tick | null, seat: number) => t?.p.find((r) => r[0] === seat) ?? null;
  type Welcome = { tableId: number; seat: number | null; how: string | null; why?: string; tick: number };
  const join = async (ws: WebSocket, extra: Record<string, unknown> = {}) => {
    say(ws, "night_join", { tableId: TABLE, ...extra });
    return (await next(ws, "night_welcome")) as Welcome | null;
  };
  const signed = async (acct: typeof ann, at = now()) => ({ at, sigs: [await acct.signMessage({ message: nightProof(TABLE, at) })] });
  const move = async (ws: WebSocket, p: number[]) => {
    await new Promise((r) => setTimeout(r, 140));
    say(ws, "night_pos", { p });
  };

  // ── Proving a seat ─────────────────────────────────────────────────────────
  const watcher = await open();
  const wWatch = await join(watcher);
  check("a socket that proves nothing watches: no seat", wWatch?.seat === null && wWatch.why === "no_proof", JSON.stringify(wWatch));
  check("the room says how often it ticks", wWatch?.tick === 200);

  const a = await open(annCookie);
  const wa = await join(a);
  check("an X login holding a seat pass is its seat on the chain", wa?.seat === 3 && wa.how === "x", JSON.stringify(wa));

  const b = await open();
  const wb = await join(b, await signed(ben));
  check("a signature from the seat's own key proves the seat", wb?.seat === 5 && wb.how === "signature", JSON.stringify(wb));

  const lurk = await open(lurkerCookie);
  const wl = await join(lurk);
  check("an X login with no seat pass here only watches", wl?.seat === null, JSON.stringify(wl));

  const s = await open();
  const ws1 = await join(s, await signed(stranger));
  check("a signature from a key with no seat only watches", ws1?.seat === null && ws1.why === "not_seated", JSON.stringify(ws1));
  const old = await open();
  const wo = await join(old, await signed(ben, now() - 3600));
  check("an hour-old proof is refused, so a signature can't be kept and replayed", wo?.seat === null && wo.why === "bad_clock", JSON.stringify(wo));
  const forged = await open();
  const proofFor8 = await signed(ben);
  say(forged, "night_join", { tableId: TABLE + 1, ...proofFor8 });
  const wf = (await next(forged, "night_welcome")) as Welcome | null;
  check("a proof signed for one table proves nothing at another", wf?.seat === null, JSON.stringify(wf));
  const counts = night.nightCounts().find((c) => c.table === TABLE);
  check("the room counts who's in it and who's seated", counts?.here === 6 && counts.seated === 2, JSON.stringify(night.nightCounts()));

  // ── Moving ─────────────────────────────────────────────────────────────────
  const [hx, hz] = sq.around(3, sq.RING);
  await move(a, [hx * 0.9, hz * 0.9, 0, 0]);
  const stoodAt = Date.now();
  const t1 = await tickWhere(watcher, (t) => !!row(t, 3));
  check("a seat that stands up is seen by everyone watching", !!t1, JSON.stringify(row(t1, 3)));
  const t1b = await tickWhere(b, (t) => !!row(t, 3));
  check("and by the other seats", !!t1b);
  const t1a = await tickWhere(a, () => true);
  check("but never sent back to itself", !!t1a && !row(t1a, 3), JSON.stringify(t1a?.p));

  const r3 = row(t1, 3)!;

  await move(a, [-30, -20, 0, 0]);
  const gap = (Date.now() - stoodAt) / 1000 + 0.05;
  await new Promise((r) => setTimeout(r, 300));
  const t2 = await fresh(watcher, (t) => !!row(t, 3));
  const jump = Math.hypot(row(t2, 3)![1]! - r3[1]!, row(t2, 3)![2]! - r3[2]!);
  const runCap = 8.5 * Math.min(2, gap) + 0.5;
  check("a jump across the square is cut short to a run", jump > 0.5 && jump <= runCap, `moved ${jump.toFixed(2)} m of ${Math.hypot(-30 - r3[1]!, -20 - r3[2]!).toFixed(1)} (a run in that time: ${runCap.toFixed(2)} m)`);

  // run straight out of the square: the edge holds
  for (let k = 0; k < 30; k++) await move(a, [hx * 8, hz * 8, 0, 0]);
  await new Promise((r) => setTimeout(r, 300));
  const t3 = await fresh(watcher, (t) => !!row(t, 3));
  const out = Math.hypot(row(t3, 3)![1]!, row(t3, 3)![2]!);
  check("nobody stands outside the square", out > sq.SQUARE_BOUND - 1 && out <= sq.SQUARE_BOUND + 0.01, `${out.toFixed(2)} m from the fire`);

  await move(watcher, [0, 0, 0, 0]);
  await move(lurk, [1, 1, 0, 0]);
  await new Promise((r) => setTimeout(r, 300));
  const t4 = await fresh(b);
  check("a watcher's position moves no seat", !!t4 && t4.p.every((r) => r[0] === 3), JSON.stringify(t4?.p));

  say(a, "night_pos", { p: ["x", 1, 2, 0] });
  say(a, "night_pos", { p: [Number.NaN, 1, 2, 0] });
  await new Promise((r) => setTimeout(r, 300));
  const t5 = await fresh(watcher, (t) => !!row(t, 3));
  check("a position that isn't four numbers is dropped", !!t5 && Number.isFinite(row(t5, 3)![1]!), JSON.stringify(row(t5, 3)));

  await move(a, [5, 5, 0, 1]);
  const t6 = await fresh(watcher, (t) => row(t, 3)?.[4] === 1);
  check("sitting down puts the figure on its own log, wherever it said it was", !!t6 && Math.hypot(row(t6, 3)![1]! - hx, row(t6, 3)![2]! - hz) < 0.02, JSON.stringify(row(t6, 3)));
  await new Promise((r) => setTimeout(r, 2_400));
  const t7 = await fresh(watcher);
  check("a seat that has been sitting a while isn't sent any more", !!t7 && !row(t7, 3), JSON.stringify(t7?.p));

  // ── Going quiet, leaving ───────────────────────────────────────────────────
  await move(b, [6, 6, 0, 0.5]);
  await tickWhere(watcher, (t) => !!row(t, 5));
  // A and the watcher keep talking, as a browser does (every 2 s against the real 10 s window): only
  // B goes quiet. Without this the 800 ms window takes all three out, and A sees no tick at all.
  const talk = () => {
    say(a, "night_pos", { p: [hx, hz, 0, 1] });
    say(watcher, "night_pos", { p: [0, 0, 0, 1] });
  };
  talk();
  await new Promise((r) => setTimeout(r, 60));
  const talking = setInterval(talk, 250);
  night.setQuietForTests(800);
  const gone = await next(b, "night_left", () => true, 3000);
  check("a seat the room stops hearing from is taken out", gone?.reason === "quiet", JSON.stringify(gone));
  night.setQuietForTests(null);
  clearInterval(talking);
  const t8 = await fresh(a);
  check("and its figure goes back to its log for everyone", !!t8 && !row(t8, 5), JSON.stringify(t8?.p));

  for (const w of sockets) w.close();
  await new Promise((r) => setTimeout(r, 400));
  check("everyone gone, no room stays open", night.nightCounts().length === 0, JSON.stringify(night.nightCounts()));
  restoreSeats();

  // ── The bots' ways round the square ────────────────────────────────────────
  const touches = (x: number, z: number, r: number): string | null => {
    for (const o of sq.SQUARE_SOLIDS) {
      if (o.kind === "circle") {
        if (Math.hypot(x - o.x, z - o.z) < o.r + r) return `circle at ${o.x.toFixed(1)},${o.z.toFixed(1)}`;
        continue;
      }
      const c = Math.cos(o.ry);
      const sn = Math.sin(o.ry);
      const lx = (x - o.x) * c - (z - o.z) * sn;
      const lz = (x - o.x) * sn + (z - o.z) * c;
      const dx = lx - Math.max(-o.w / 2, Math.min(o.w / 2, lx));
      const dz = lz - Math.max(-o.d / 2, Math.min(o.d / 2, lz));
      if (dx * dx + dz * dz < r * r) return `box at ${o.x.toFixed(1)},${o.z.toFixed(1)}`;
    }
    return null;
  };
  type P = [number, number];
  const spots: { name: string; at: P }[] = [];
  for (let i = 0; i < 15; i++) {
    spots.push({ name: `front of log ${i}`, at: sq.around(i, sq.RING - sq.STAND) });
    spots.push({ name: `before seat ${i}`, at: sq.around(i, sq.RING - 1.5) });
    const d = sq.doorstep(i, 1.0);
    spots.push({ name: `door ${i}`, at: [d.x, d.z] });
  }
  spots.push({ name: "well", at: [Math.sin(2.05) * 17.7, Math.cos(2.05) * 17.7] });
  spots.push({ name: "board", at: [Math.sin(4.32) * 17.8, Math.cos(4.32) * 17.8] });
  for (let k = 0; k < 6; k++) spots.push({ name: `fire ${k}`, at: [Math.sin(k) * 3.4, Math.cos(k) * 3.4] });
  let ways = 0;
  const bad: string[] = [];
  for (const from of spots) {
    for (const to of spots) {
      if (from === to) continue;
      ways++;
      const path = [from.at, ...night.route(from.at, to.at)];
      for (let k = 1; k < path.length && bad.length < 5; k++) {
        const [ax, az] = path[k - 1] as P;
        const [bx, bz] = path[k] as P;
        const n = Math.ceil(Math.hypot(bx - ax, bz - az) / 0.1);
        for (let j = 0; j <= n; j++) {
          const x = ax + ((bx - ax) * j) / n;
          const z = az + ((bz - az) * j) / n;
          const hit = touches(x, z, 0.25);
          if (hit) {
            bad.push(`${from.name} -> ${to.name}: ${hit} at ${x.toFixed(2)},${z.toFixed(2)}`);
            break;
          }
        }
      }
    }
  }
  check(`no way between ${spots.length} places in the square walks through anything (${ways} ways)`, bad.length === 0, bad.join("; "));

  // ── The bots, walking ──────────────────────────────────────────────────────
  // Run on the room's own clock, two minutes at a time, by hand: nothing else steps a room that
  // nobody is in, so the whole run has to happen without an await.
  const moonSecs = 90;
  const botSeats = new Map(Array.from({ length: 14 }, (_, k) => [k + 1, k + 1] as const));
  const simulate = (table: number, dealtAt: number) => {
    night.walkBots(table, { phase: "Night", dealtAt, moonSecs, bots: botSeats, suspect: (seat) => (seat + 7) % 15 });
    let most = 0;
    let farthest = 0;
    const wasUp = new Set<number>();
    const atDoor = new Set<number>();
    const inWalls: string[] = [];
    for (let k = 0; k < 600; k++) {
      night.stepForTests(table, 200);
      let up = 0;
      for (const seat of botSeats.keys()) {
        const p = night.positionOf(table, seat);
        if (!p.up) continue;
        up++;
        wasUp.add(seat);
        farthest = Math.max(farthest, Math.hypot(p.x, p.z));
        const d = sq.doorstep(seat, 1.0);
        if (Math.hypot(p.x - d.x, p.z - d.z) < 0.5) atDoor.add(seat);
        const [lx, lz] = sq.around(seat, sq.RING);
        if (Math.hypot(p.x - lx, p.z - lz) > 0.9) {
          const hit = touches(p.x, p.z, 0.2);
          if (hit && inWalls.length < 3) inWalls.push(`seat ${seat} ${hit}`);
        }
      }
      most = Math.max(most, up);
    }
    const stillUp = [...botSeats.keys()].filter((seat) => night.positionOf(table, seat).up);
    return { most, farthest, wasUp, atDoor, inWalls, stillUp };
  };

  // the first two minutes after the cards are dealt
  const first = simulate(9, now() - 5);
  check("bots get up and walk the square", first.wasUp.size >= 6, `${first.wasUp.size} of 14 got up, the farthest ${first.farthest.toFixed(1)} m from the fire`);
  check("no more than four bots are up at once", first.most <= 4 && first.most >= 2, `at most ${first.most}`);
  check("in the first minutes some go to read their card at their own door", first.atDoor.size >= 2, `${first.atDoor.size} reached their door`);
  check("a walking bot never stands inside anything", first.inWalls.length === 0, first.inWalls.join("; "));

  // the last 100 s of the Night: about, then all home before the last Moon sets
  const last = simulate(10, now() - 60 - 2 * moonSecs - (moonSecs - 100));
  check("bots still walk in the last Moon", last.wasUp.size >= 2, `${last.wasUp.size} got up`);
  check("nor there", last.inWalls.length === 0 && last.most <= 4, last.inWalls.join("; "));
  check("every bot is back on its log when the Night ends", last.stillUp.length === 0, last.stillUp.length ? `still up: ${last.stillUp.join(", ")}` : "");

  for (const cl of wss.clients) cl.terminate();
  wss.close();
  await new Promise<void>((r) => server.close(() => r()));
  closeDb();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exitCode = failed ? 1 : 0;
}

await main();

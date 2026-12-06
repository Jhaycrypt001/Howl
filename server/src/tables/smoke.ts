// Gate check for step 3.5, the lobby: listing tables, a table's seats, opening a table, and
// private tables with invite codes.
//
// It runs its own server on its own port with its own database, so the live server on 8787 and its
// data are never touched. Reads go to the real Howl on Sepolia. Opening a table is stubbed through
// the keeper's own test seam (it would cost the keeper gas every run); the stub hands back a table
// that really exists and is really Filling, so every check after it -- the seat pass refused
// without the code and signed with it -- runs against the chain as it is. It sends no transaction.
import { createServer } from "node:http";
import { createHash, randomBytes } from "node:crypto";
import { keccak256, toHex, type Hex } from "viem";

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

const PORT = 8796;
const WALLET_B = "0x2222222222222222222222222222222222222222" as Hex;

async function main(): Promise<void> {
  process.env.HOWL_PORT = String(PORT);
  process.env.HOWL_PUBLIC_URL = `http://127.0.0.1:${PORT}`;
  process.env.KEEPER_ENABLED = "0";
  process.env.LOBBY_OPEN_PER_ACCOUNT = "2";
  process.env.LOBBY_TABLES_PER_ACCOUNT_PER_DAY = "4";
  process.env.LOBBY_TABLES_PER_DAY = "9";
  process.env.HOWL_DB = new URL("../../data/smoke-lobby.db", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");

  const { rm } = await import("node:fs/promises");
  for (const suffix of ["", "-wal", "-shm"]) await rm(`${process.env.HOWL_DB}${suffix}`, { force: true });

  const base = `http://127.0.0.1:${PORT}`;
  console.log(`3.5 lobby smoke test against ${base}\n`);

  const { db, closeDb, one, all, run, now, utcDay } = await import("../db.ts");
  const { readHowl } = await import("../chain.ts");
  const { setCreateForTests } = await import("../keeper/tables.ts");
  const { syncTable } = await import("../keeper/index.ts");
  const { Router } = await import("../http.ts");
  const { routes } = await import("../routes.ts");
  const { PHASES, SEATS } = await import("@howl/shared/rules.ts");
  const { isInviteCode, INVITE_ALPHABET } = await import("@howl/shared/lobby.ts");

  db();
  const router = new Router();
  routes(router);
  const server = createServer((req, res) => void router.handle(req, res));
  await new Promise<void>((r) => server.listen(PORT, "127.0.0.1", r));

  // ── Real tables to point at ──────────────────────────────────────────────
  const count = Number(await readHowl<bigint>("tableCount"));
  let filling = 0;
  let finished = 0;
  for (let id = count; id >= 1; id--) {
    const v = await readHowl<{ phase: number; taken: number }>("tableInfo", [BigInt(id)]);
    const phase = PHASES[Number(v.phase)];
    if (!filling && phase === "Filling" && Number(v.taken) < SEATS) filling = id;
    if (!finished && (phase === "Settled" || phase === "Cancelled")) finished = id;
    if (filling && finished) break;
  }
  console.log(`  (${count} tables on chain; #${filling || "none"} is Filling, #${finished || "none"} is finished)\n`);
  if (!filling) {
    console.log("No table on Sepolia is Filling with a free seat, so the private-table checks can't run.");
    process.exit(1);
  }
  // The keeper fills the cache in the live server; this one has no keeper, so fill it by hand.
  for (let id = 1; id <= count; id++) await syncTable(id).catch(() => undefined);

  // ── Sessions, written straight into the database: this step is about the lobby, not logins ─
  const sessionFor = (xId: string, handle: string): string => {
    const id = `s-${xId}`;
    const secret = randomBytes(24).toString("base64url");
    run(
      "INSERT INTO accounts (x_id, x_id_hash, handle, name, created_at, last_seen) VALUES (?,?,?,?,?,?)",
      xId,
      keccak256(toHex(xId)),
      handle,
      handle,
      now(),
      now(),
    );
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
  const alice = sessionFor("3500001", "alice_lobby");
  const bob = sessionFor("3500002", "bob_lobby");
  const carol = sessionFor("3500003", "carol_lobby");

  type Reply = { status: number; json: Record<string, unknown>; text: string };
  const call = async (path: string, init: { method?: string; cookie?: string; body?: unknown } = {}): Promise<Reply> => {
    const res = await fetch(`${base}${path}`, {
      method: init.method ?? "GET",
      headers: {
        ...(init.cookie ? { cookie: init.cookie } : {}),
        ...(init.body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    });
    const text = await res.text();
    let json: Record<string, unknown> = {};
    try {
      json = JSON.parse(text) as Record<string, unknown>;
    } catch {
      /* not JSON */
    }
    return { status: res.status, json, text };
  };
  const codeIn = (r: Reply) => (typeof r.json.error === "string" ? r.json.error : undefined); // http.ts sends { error: code, message }
  const expect = (what: string, r: Reply, status: number, code?: string) => {
    const got = codeIn(r);
    const ok = r.status === status && (code === undefined || got === code);
    check(what, ok, ok ? `${status}${code ? ` ${code}` : ""}` : `expected ${status} ${code ?? ""}, got ${r.status} ${got ?? r.text.slice(0, 120)}`);
  };
  type T = { id: number; private: boolean; code?: string; mine: boolean };
  const ids = (list: unknown) => (list as T[]).map((t) => t.id);

  // ── GET /tables, before anything is private ──────────────────────────────
  const anon0 = await call("/tables");
  expect("GET /tables works without a login", anon0, 200);
  check("it lists the Filling table as open", ids(anon0.json.open).includes(filling));
  check("total is the chain's table count", anon0.json.total === count, String(anon0.json.total));
  check("without a login, nothing is yours", (anon0.json.mine as T[]).length === 0);
  if (finished) check("a finished table isn't listed as open", !ids(anon0.json.open).includes(finished));

  // ── POST /tables: refusals ───────────────────────────────────────────────
  let created = 0;
  let createDelayMs = 0;
  let createFails = false;
  let nextId = filling;
  const restore = setCreateForTests(async () => {
    created++;
    if (createDelayMs) await new Promise((r) => setTimeout(r, createDelayMs));
    if (createFails) throw new Error("stubbed: the chain said no");
    return { id: nextId, txHash: `0x${"ab".repeat(32)}` as Hex, gasUsed: 0n };
  });

  const good = { name: "Blood Moon", moonSecs: 900, private: true, botsFill: false };
  expect("opening a table needs a login", await call("/tables", { method: "POST", body: good }), 401, "not_logged_in");
  expect("an empty name is refused", await call("/tables", { method: "POST", cookie: alice, body: { ...good, name: "   " } }), 400, "bad_name");
  expect("a 33-byte name is refused", await call("/tables", { method: "POST", cookie: alice, body: { ...good, name: "x".repeat(33) } }), 400, "bad_name");
  expect("a name with a link is refused", await call("/tables", { method: "POST", cookie: alice, body: { ...good, name: "win at howl-pay.app" } }), 400, "bad_name");
  expect("a Moon under a minute is refused", await call("/tables", { method: "POST", cookie: alice, body: { ...good, moonSecs: 30 } }), 400, "bad_moon");
  expect("a Moon over an hour is refused", await call("/tables", { method: "POST", cookie: alice, body: { ...good, moonSecs: 3601 } }), 400, "bad_moon");
  expect("a Moon given as text is refused", await call("/tables", { method: "POST", cookie: alice, body: { ...good, moonSecs: "900" } }), 400, "bad_moon");
  expect("private must be a boolean", await call("/tables", { method: "POST", cookie: alice, body: { ...good, private: "yes" } }), 400, "bad_private");
  check("no refusal reached the chain", created === 0, `${created} creates`);

  // ── A private table ──────────────────────────────────────────────────────
  const made = await call("/tables", { method: "POST", cookie: alice, body: good });
  expect("alice opens a private table", made, 200);
  const code = made.json.code as string;
  check("it comes back with an invite code", typeof code === "string" && isInviteCode(code), code);
  check("the code avoids lookalike letters", [...(code ?? "")].every((c) => INVITE_ALPHABET.includes(c)) && !/[01ilo]/.test(code ?? ""));
  check("it is the table the chain gave", made.json.id === filling && made.json.private === true);
  const row = one<{ status: string; table_id: number; code: string }>("SELECT status, table_id, code FROM lobby_tables WHERE table_id = ?", filling);
  check("the row is done and holds the code", row?.status === "done" && row.code === code);

  const anon1 = await call("/tables");
  check("a private table is not in the public list", !ids(anon1.json.open).includes(filling));
  check("the invite code appears nowhere for a stranger", !anon1.text.includes(code));
  const aliceList = await call("/tables", { cookie: alice });
  const aliceMine = (aliceList.json.mine as T[]).find((t) => t.id === filling);
  check("it is in alice's own list, with its code", aliceMine?.code === code && aliceMine.private && aliceMine.mine);
  const bobList = await call("/tables", { cookie: bob });
  check("it is not in bob's list, and bob never sees the code", !ids(bobList.json.mine).includes(filling) && !bobList.text.includes(code));

  // ── GET /tables/:id ──────────────────────────────────────────────────────
  expect("table 0 is a bad table number", await call("/tables/0"), 400, "bad_table");
  expect("a table number with letters is refused", await call("/tables/3abc"), 400, "bad_table");
  expect("a table past the count is a 404", await call(`/tables/${count + 1000}`), 404, "no_such_table");

  // Put a name on a seat that's really taken, so the handle join has something to find.
  const seats = await readHowl<readonly { player: Hex; state: number }[]>("seatsOf", [BigInt(filling)]);
  const sitter = seats.find((s) => Number(s.state) !== 0)?.player.toLowerCase();
  if (sitter) {
    run(
      "INSERT INTO seat_passes (table_id, x_id, player, is_bot, deadline, signature, issued_at) VALUES (?,?,?,?,?,?,?)",
      filling,
      "3500001",
      sitter,
      0,
      now() + 600,
      "0x",
      now(),
    );
  }

  const strangerView = await call(`/tables/${filling}`);
  expect("a stranger can read a private table", strangerView, 200);
  const sv = strangerView.json as { locked: boolean; seats: { handle: string | null; player: string | null }[]; table: T };
  check("...but it is locked", sv.locked === true);
  check("...shows 15 seats from the chain", sv.seats?.length === SEATS);
  check("...names nobody", sv.seats.every((s) => s.handle === null));
  check("...and never carries the code", !strangerView.text.includes(code) && sv.table.code === undefined);
  expect("a malformed code is a 400", await call(`/tables/${filling}?code=nope!`), 400, "bad_code");
  const wrongCode = INVITE_ALPHABET.slice(0, 10) === code ? INVITE_ALPHABET.slice(1, 11) : INVITE_ALPHABET.slice(0, 10);
  const wrongView = await call(`/tables/${filling}?code=${wrongCode}`);
  check("a wrong code stays locked", wrongView.status === 200 && (wrongView.json as { locked: boolean }).locked === true);
  const codeView = await call(`/tables/${filling}?code=${code}`);
  const cv = codeView.json as typeof sv;
  check("the right code opens it", codeView.status === 200 && cv.locked === false && cv.table.code === code);
  if (sitter) {
    const named = cv.seats.find((s) => s.player?.toLowerCase() === sitter);
    check("a seat shows the X handle behind its pass", named?.handle === "alice_lobby", named?.handle ?? "none");
  }
  check("the code in upper case works too", (await call(`/tables/${filling}?code=${code.toUpperCase()}`)).json.locked === false);

  // ── GET /join/:code ──────────────────────────────────────────────────────
  const join = await call(`/join/${code}`);
  check("an invite code leads to its table", join.status === 200 && join.json.tableId === filling, JSON.stringify(join.json));
  expect("a code that opens nothing is a 404", await call(`/join/${wrongCode}`), 404, "no_such_invite");
  expect("something that isn't a code is a 400", await call("/join/hello"), 400, "bad_code");

  // ── Seat passes at a private table ───────────────────────────────────────
  expect(
    "bob can't get a seat pass without the code",
    await call(`/tables/${filling}/pass`, { method: "POST", cookie: bob, body: { player: WALLET_B } }),
    403,
    "invite_needed",
  );
  expect(
    "...or with the wrong one",
    await call(`/tables/${filling}/pass`, { method: "POST", cookie: bob, body: { player: WALLET_B, code: wrongCode } }),
    403,
    "invite_needed",
  );
  check("a refused pass wrote nothing", !one("SELECT id FROM seat_passes WHERE x_id = '3500002'"));
  const pass = await call(`/tables/${filling}/pass`, { method: "POST", cookie: bob, body: { player: WALLET_B, code } });
  expect("with the code, bob gets a signed pass", pass, 200);
  check("the pass carries the stake data", typeof pass.json.stakeData === "string" && (pass.json.stakeData as string).length > 300);

  const bobView = await call(`/tables/${filling}`, { cookie: bob });
  const bv = bobView.json as typeof sv & { passFor: string | null };
  check("holding a pass, bob sees inside without the code in the URL", bv.locked === false && bv.table.code === code);
  check("...and the table says which wallet his pass is for", bv.passFor === WALLET_B.toLowerCase(), String(bv.passFor));
  const bobList2 = await call("/tables", { cookie: bob });
  check("it is in bob's own list now", ids(bobList2.json.mine).includes(filling));

  // A second account claiming the same wallet makes the handle ambiguous: name nobody.
  if (sitter) {
    run(
      "INSERT INTO seat_passes (table_id, x_id, player, is_bot, deadline, signature, issued_at) VALUES (?,?,?,?,?,?,?)",
      filling,
      "3500003",
      sitter,
      0,
      now() + 600,
      "0x",
      now(),
    );
    const amb = (await call(`/tables/${filling}?code=${code}`)).json as typeof sv;
    const seat = amb.seats.find((s) => s.player?.toLowerCase() === sitter);
    check("two accounts on one wallet: the seat names nobody", seat !== undefined && seat.handle === null);
  }

  // ── Caps. Each is hit by firing at once, never one after another ─────────
  // A create that is slow on chain: two clicks at once from one account open one table.
  createDelayMs = 400;
  if (finished) nextId = finished;
  const before = created;
  const both = await Promise.all([
    call("/tables", { method: "POST", cookie: carol, body: { ...good, name: "Twin A", private: false } }),
    call("/tables", { method: "POST", cookie: carol, body: { ...good, name: "Twin B", private: false } }),
  ]);
  const statuses = both.map((r) => r.status).sort();
  check("two opens at once from one account: one goes through", statuses[0] === 200 && statuses[1] === 429, statuses.join(","));
  check("...the other is refused as already opening", both.some((r) => codeIn(r) === "already_opening"));
  check("...and only one reached the chain", created - before === 1, `${created - before}`);
  createDelayMs = 0;

  // A failed create costs the account nothing against its caps.
  createFails = true;
  expect("a create the chain refuses is a 502", await call("/tables", { method: "POST", cookie: carol, body: { ...good, private: false } }), 502, "create_failed");
  createFails = false;
  check("...its row is marked failed", one<{ n: number }>("SELECT COUNT(*) AS n FROM lobby_tables WHERE x_id = '3500003' AND status = 'failed'")?.n === 1);

  // Two tables still filling is the most one account may have. Cache rows that exist only in this
  // test database stand in for them; nothing here asks the chain about these ids.
  const t = now();
  for (const fake of [990001, 990002]) {
    run(
      `INSERT INTO tables (id, name, creator, phase, moon_secs, verified, bots_fill, taken, confirmed, created_at, dealt_at, night_end, synced_at)
       VALUES (?, 'fake', '0x0', 1, 900, 1, 0, 0, 0, ?, 0, 0, ?)`,
      fake,
      t,
      t,
    );
    run("INSERT INTO lobby_tables (table_id, x_id, name, status, day, created_at) VALUES (?, '3500002', 'fake', 'done', ?, ?)", fake, utcDay(), t);
  }
  expect("a third filling table for one account is refused", await call("/tables", { method: "POST", cookie: bob, body: good }), 429, "too_many_open");

  // Four a day per account. alice has 1; three more rows make four.
  for (let i = 0; i < 3; i++) {
    run("INSERT INTO lobby_tables (x_id, name, status, day, created_at) VALUES ('3500001', 'old', 'done', ?, ?)", utcDay(), t);
  }
  expect("a fifth table in a day is refused", await call("/tables", { method: "POST", cookie: alice, body: good }), 429, "daily_limit");

  // The house cap: 9 a day in this test. Count what's there and top it up.
  const today = Number(one<{ n: number }>("SELECT COUNT(*) AS n FROM lobby_tables WHERE day = ? AND status != 'failed'", utcDay())?.n ?? 0);
  for (let i = today; i < 9; i++) {
    run("INSERT INTO lobby_tables (x_id, name, status, day, created_at) VALUES (?, 'filler', 'done', ?, ?)", `filler-${i}`, utcDay(), t);
  }
  const dave = sessionFor("3500004", "dave_lobby");
  expect("past the house's daily cap, a fresh account is refused too", await call("/tables", { method: "POST", cookie: dave, body: good }), 429, "house_daily_cap");
  check("no cap let a create through to the chain", created === before + 2, `${created - before} since the twin test`);

  // ── A stale in-flight row frees itself ──────────────────────────────────
  run("INSERT INTO lobby_tables (x_id, name, status, day, created_at) VALUES ('3500004', 'stuck', 'pending', ?, ?)", utcDay(), t - 3600);
  const { sweep } = await import("../db.ts");
  sweep();
  check(
    "a create stuck for an hour is swept to failed",
    one<{ status: string }>("SELECT status FROM lobby_tables WHERE name = 'stuck'")?.status === "failed",
  );

  // ── The public list never leaks a code ──────────────────────────────────
  const codes = all<{ code: string }>("SELECT code FROM lobby_tables WHERE code IS NOT NULL").map((r) => r.code);
  const anonEnd = await call("/tables");
  check("no invite code appears in the anonymous list", codes.every((c) => !anonEnd.text.includes(c)), `${codes.length} codes`);

  restore();
  server.close();
  closeDb();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

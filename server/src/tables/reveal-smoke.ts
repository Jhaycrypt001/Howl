// Gate check for step 3.8, the reveal: a settled table's result on GET /tables/:id, and
// GET /tables/:id/reveal opening its picks and points through Zama's KMS.
//
// Its own server, port and database; the live server on 8787 is never touched. Reads go to the real
// Howl on Sepolia, and the opening is a real public decrypt through Zama's relayer against the real
// settled tables. A public decrypt is free and sends no transaction, so this spends nothing. The
// failure and "still Night" paths use the explicit test seams, never module patching.
import { createServer } from "node:http";
import type { Hex } from "viem";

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

const PORT = 8797;

async function main(): Promise<void> {
  process.env.HOWL_PORT = String(PORT);
  process.env.HOWL_PUBLIC_URL = `http://127.0.0.1:${PORT}`;
  process.env.KEEPER_ENABLED = "0";
  process.env.HOWL_DB = new URL("../../data/smoke-reveal.db", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");

  const { rm } = await import("node:fs/promises");
  for (const suffix of ["", "-wal", "-shm"]) await rm(`${process.env.HOWL_DB}${suffix}`, { force: true });

  const base = `http://127.0.0.1:${PORT}`;
  console.log(`3.8 reveal smoke test against ${base}\n`);

  const { db, closeDb, one, run, now } = await import("../db.ts");
  const { readHowl, setReadForTests } = await import("../chain.ts");
  const { syncTable } = await import("../keeper/index.ts");
  const { canDecrypt, setDecryptForTests } = await import("../keeper/decrypt.ts");
  const { forgetRevealsForTests, settledOpenings } = await import("./reveal.ts");
  const { Router } = await import("../http.ts");
  const { routes } = await import("../routes.ts");
  const { PHASES, POT, MOONS } = await import("@howl/shared/rules.ts");
  const { split } = await import("@howl/shared/payout.ts");
  const { score } = await import("@howl/shared/reveal.ts");
  type Reveal = import("@howl/shared/reveal.ts").Reveal;
  type RevealReply = import("@howl/shared/reveal.ts").RevealReply;
  type TableDetail = import("@howl/shared/lobby.ts").TableDetail;

  if (!canDecrypt()) {
    console.log("This machine has no keeper key in .env, so there is no Zama session to open a reveal with.");
    process.exit(1);
  }

  db();
  const router = new Router();
  routes(router);
  const server = createServer((req, res) => void router.handle(req, res));
  await new Promise<void>((r) => server.listen(PORT, "127.0.0.1", r));

  // ── Real tables to point at ──────────────────────────────────────────────
  const count = Number(await readHowl<bigint>("tableCount"));
  const settled: number[] = [];
  let unfinished = 0;
  let night = 0;
  for (let id = 1; id <= count; id++) {
    const v = await readHowl<{ phase: number }>("tableInfo", [BigInt(id)]);
    const phase = PHASES[Number(v.phase)];
    if (phase === "Settled") settled.push(id);
    else if ((phase === "Filling" || phase === "Cancelled" || phase === "Aborted") && !unfinished) unfinished = id;
    else if (phase === "Night" && !night) night = id;
    await syncTable(id).catch(() => undefined);
  }
  console.log(`  (${count} tables on chain; settled: ${settled.map((n) => `#${n}`).join(", ") || "none"}; unfinished: #${unfinished || "none"})\n`);
  if (!settled.length || !unfinished) {
    console.log("Sepolia needs at least one Settled table and one that never reached the reveal.");
    process.exit(1);
  }

  type Reply<T> = { status: number; json: T & { error?: string }; ms: number };
  const call = async <T>(path: string): Promise<Reply<T>> => {
    const t0 = Date.now();
    const res = await fetch(`${base}${path}`);
    return { status: res.status, json: (await res.json()) as T & { error?: string }, ms: Date.now() - t0 };
  };

  // ── GET /tables/:id now carries what settle wrote ────────────────────────
  const S = settled[0]!;
  const d = await call<TableDetail>(`/tables/${S}`);
  check(`table #${S} answers 200`, d.status === 200, String(d.status));
  const result = d.json.result;
  check("a settled table names its two wolves", !!result && result.wolves.length === 2 && result.wolves[0] !== result.wolves[1], JSON.stringify(result?.wolves));
  check("each seat says what it is owed, as a decimal string", d.json.seats.every((s) => typeof s.owed === "string" && /^\d+$/.test(s.owed)));
  check("each seat says whether pay() has handled it", d.json.seats.every((s) => typeof s.paid === "boolean"));
  const owedTotal = d.json.seats.reduce((a, s) => a + BigInt(s.owed), 0n) + BigInt(result?.house ?? "0");
  check("the seats' winnings and the house's cut add up to the whole pot", owedTotal === POT, `${owedTotal} of ${POT}`);
  const info = await readHowl<{ wolfA: number; wolfB: number; house: bigint }>("tableInfo", [BigInt(S)]);
  check(
    "the wolves and the house's cut are the chain's own",
    !!result && result.wolves[0] === Number(info.wolfA) && result.wolves[1] === Number(info.wolfB) && result.house === String(info.house),
  );

  const u = await call<TableDetail>(`/tables/${unfinished}`);
  check(`an unsettled table (#${unfinished}) has no result`, u.status === 200 && u.json.result === null);
  check("and none of its seats is owed anything", u.json.seats.every((s) => s.owed === "0"));

  // ── GET /tables/:id/reveal refuses what it should ────────────────────────
  const expect = (name: string, r: Reply<unknown>, status: number, code?: string): void =>
    check(name, r.status === status && (code === undefined || r.json.error === code), `${r.status} ${r.json.error ?? ""}`);
  expect("not a number: 400", await call("/tables/abc/reveal"), 400, "bad_table");
  expect("no such table: 404", await call(`/tables/${count + 1000}/reveal`), 404, "no_such_table");
  expect(`a table that never reached the reveal (#${unfinished}): 409`, await call(`/tables/${unfinished}/reveal`), 409, "no_reveal");

  // A table still in its Night: there is none live, so tell this server table #unfinished is in one.
  // Its real reads first, then a seam that answers with them, the phase changed. The table screen
  // reuses a chain read for two seconds, so wait that out before asking.
  const realInfo = await readHowl<object>("tableInfo", [BigInt(unfinished)]);
  const realSeats = await readHowl<unknown>("seatsOf", [BigInt(unfinished)]);
  await new Promise((r) => setTimeout(r, 2_100));
  const restoreRead = setReadForTests(async (fn, args) => {
    if (Number(args[0]) !== unfinished) throw new Error(`unexpected read in the Night check: ${fn}`);
    if (fn === "tableInfo") return { ...realInfo, phase: PHASES.indexOf("Night") };
    if (fn === "seatsOf") return realSeats;
    throw new Error(`unexpected read in the Night check: ${fn}`);
  });
  const w = await call<RevealReply>(`/tables/${unfinished}/reveal`);
  check("a table still in its Night is 'waiting', not an error", w.status === 200 && w.json.status === "waiting", JSON.stringify(w.json));
  restoreRead();

  // ── The real opening, through Zama's relayer ─────────────────────────────
  // Known keeper transactions for this table, plus one that failed and must not show.
  const fakeHash = (n: number): Hex => `0x${n.toString(16).padStart(64, "0")}`;
  const ins = (kind: string, arg: string, status: string, h: Hex | null): void =>
    void run(
      "INSERT INTO keeper_jobs (table_id, kind, arg, status, tx_hash, created_at, updated_at) VALUES (?,?,?,?,?,?,?)",
      S,
      kind,
      arg,
      status,
      h,
      now(),
      now(),
    );
  ins("beginReveal", "", "done", fakeHash(1));
  ins("settle", "", "failed", null);
  ins("settle", "", "done", fakeHash(2));
  ins("pay", "0-5", "done", fakeHash(3));
  ins("confirmSeat", "4", "done", fakeHash(4));

  const first = await call<RevealReply>(`/tables/${S}/reveal`);
  check("the first ask starts the opening and answers at once", first.status === 200 && first.json.status === "opening" && first.ms < 5_000, `${first.json.status} in ${first.ms} ms`);
  const again = await call<RevealReply>(`/tables/${S}/reveal`);
  check("a second ask while it opens says the same", again.json.status === "opening");

  const t0 = Date.now();
  await settledOpenings();
  const open = await call<RevealReply>(`/tables/${S}/reveal`);
  check("once the KMS answers, the reveal is open", open.json.status === "open", `${((Date.now() - t0) / 1000).toFixed(1)} s at the relayer`);
  if (open.json.status !== "open") {
    console.log(`\n${passed} passed, ${failed} failed`);
    process.exit(1);
  }
  const r: Reveal = open.json.reveal;
  const sealedSeats = d.json.seats.filter((s) => s.sealed !== 0).length;
  const sealedPicks = d.json.seats.reduce((a, s) => a + [0, 1, 2].filter((m) => (s.sealed >> m) & 1).length, 0);
  console.log(`       (table #${S}: ${sealedSeats} seats sealed ${sealedPicks} accusations; wolves ${r.wolves.map((x) => x + 1).join(" & ")})`);
  check("the KMS's wolves are the ones settle wrote", r.wolves[0] === result!.wolves[0] && r.wolves[1] === result!.wolves[1]);
  check("one pick per Moon each seat sealed, and none for a Moon it didn't", r.picks.every((row, seat) => row.length === MOONS && row.every((p, m) => (p !== null) === Boolean((d.json.seats[seat]!.sealed >> m) & 1))));
  const sc = score(r.picks, r.wolves);
  check("scoring the picks here gives the points the KMS opened", sc.points.every((p, i) => p === r.points[i]), JSON.stringify(r.points));
  check("and the same found counts", sc.found[0] === r.found[0] && sc.found[1] === r.found[1], JSON.stringify(r.found));
  const pay = split(r.points, r.wolves[0], r.wolves[1], r.found[0], r.found[1]);
  check("splitting those points pays every seat exactly what the contract wrote", pay.payouts.every((p, i) => String(p) === d.json.seats[i]!.owed));
  check("and leaves the house exactly its cut", String(pay.house) === result!.house, `${pay.house}`);
  check("the KMS's signatures come with it", /^0x[0-9a-f]+$/i.test(r.proof.list) && (sealedPicks === 0 ? r.proof.picks === null : /^0x[0-9a-f]+$/i.test(r.proof.picks ?? "")));
  const kinds = open.json.txs.map((x) => `${x.kind}${x.arg ? ` ${x.arg}` : ""}`).join(", ");
  check("the keeper's end-game transactions are listed, in order, failures and other jobs left out", kinds === "beginReveal, settle, pay 0-5", kinds);

  // ── Kept, not opened again ───────────────────────────────────────────────
  let asked = 0;
  const restoreDecrypt = setDecryptForTests(async () => {
    asked++;
    throw new Error("the relayer is down (test)");
  });
  const cached = await call<RevealReply>(`/tables/${S}/reveal`);
  check("the next ask is answered from the kept reveal", cached.json.status === "open" && asked === 0, `${cached.ms} ms, ${asked} relayer calls`);
  check("the row holds what was opened", !!one("SELECT table_id FROM reveals WHERE table_id = ?", S));

  // ── A relayer that fails ────────────────────────────────────────────────
  forgetRevealsForTests();
  const f1 = await call<RevealReply>(`/tables/${S}/reveal`);
  await settledOpenings();
  check("a failed opening leaves the reveal 'opening'", f1.json.status === "opening" && asked === 1, `${asked} relayer calls`);
  const f2 = await call<RevealReply>(`/tables/${S}/reveal`);
  await settledOpenings();
  check("and the relayer gets a rest before it is asked again", f2.json.status === "opening" && asked === 1, `${asked} relayer calls`);
  check("nothing half-opened was kept", !one("SELECT table_id FROM reveals WHERE table_id = ?", S));
  restoreDecrypt();

  // ── Every settled table, opened for real ────────────────────────────────
  forgetRevealsForTests();
  for (const id of settled) {
    await call(`/tables/${id}/reveal`);
    await settledOpenings();
    const o = await call<RevealReply>(`/tables/${id}/reveal`);
    const dd = await call<TableDetail>(`/tables/${id}`);
    if (o.json.status !== "open") {
      check(`table #${id} opens`, false, o.json.status);
      continue;
    }
    const rr = o.json.reveal;
    const s2 = score(rr.picks, rr.wolves);
    const p2 = split(rr.points, rr.wolves[0], rr.wolves[1], rr.found[0], rr.found[1]);
    check(
      `table #${id}: picks, points and payouts agree with the chain`,
      s2.points.every((p, i) => p === rr.points[i]) && p2.payouts.every((p, i) => String(p) === dd.json.seats[i]!.owed) && String(p2.house) === dd.json.result?.house,
    );
  }

  server.close();
  closeDb();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

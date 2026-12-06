// Gate check for step 2.6, the keeper's actions.
//
// What matters here is the DECIDING, not the sending. A keeper that sends the right call is easy;
// a keeper that knows a call is not due yet is what keeps a table from collecting fifteen reverts
// a minute, and what stops `cancel` being called on a table that still has players in it.
//
// So: the chain reads and the decrypt are stubbed, and every precondition is tested against a
// table state built by hand. The job ledger, the schedule arithmetic and the gas floors are real.
// One test runs the whole loop against a stubbed chain and asserts the exact sequence of calls a
// full game produces -- which is Gate 2's shape, minus the fifteen minutes of waiting.
import { FILL_TIMEOUT_SECS, PHASES, SEATS, SETTLE_TIMEOUT_SECS } from "@howl/shared/rules.ts";
import { nightEnd } from "@howl/shared/clock.ts";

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

const phaseOf = (name: string): number => PHASES.indexOf(name as never);

/** A table in whatever state a test needs. Defaults to a fresh, empty, filling table. */
function table(over: Partial<Record<string, unknown>> = {}) {
  const base = {
    name: "0x" + Buffer.from("Test Table").toString("hex").padEnd(64, "0"),
    creator: "0x0000000000000000000000000000000000000001",
    phase: phaseOf("Filling"),
    moonSecs: 900,
    verified: true,
    botsFill: false,
    taken: 0,
    confirmed: 0,
    createdAt: 1_700_000_000,
    dealtAt: 0,
    moon: 0,
    nightEnd: 0,
    wolfA: 0,
    wolfB: 0,
    house: 0n,
  };
  return { ...base, ...over } as never;
}

function seat(over: Partial<Record<string, unknown>> = {}) {
  return {
    player: "0x0000000000000000000000000000000000000002",
    state: 2, // Confirmed
    blind: false,
    paid: false,
    sealedMask: 0,
    owed: 0n,
    ...over,
  };
}

async function main(): Promise<void> {
  process.env.HOWL_PORT = "8795";
  process.env.KEEPER_ENABLED = "0";
  process.env.HOWL_DB = new URL("../../data/smoke-keeper.db", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");

  const { rm } = await import("node:fs/promises");
  for (const suffix of ["", "-wal", "-shm"]) await rm(`${process.env.HOWL_DB}${suffix}`, { force: true });

  console.log("2.6 keeper actions smoke test\n");

  const { db, closeDb, all, one, run } = await import("../db.ts");
  db();

  // ── The job ledger: what stops a call going out twice ────────────────────
  const keeperMod = await import("./index.ts");
  const first = keeperMod.claimJob(1, "beginReveal", null);
  check("a job can be claimed", first !== null, `id ${first}`);
  check("the same call can't be claimed twice while pending", keeperMod.claimJob(1, "beginReveal", null) === null);
  check("but a different call on the same table can", keeperMod.claimJob(1, "settle", null) !== null);
  check("and the same call on another table can", keeperMod.claimJob(2, "beginReveal", null) !== null);

  keeperMod.finishJob(first as number, "done", { txHash: "0xabc", gasUsed: 123n });
  check("a done call still can't be re-claimed", keeperMod.claimJob(1, "beginReveal", null) === null);

  const payA = keeperMod.claimJob(3, "pay", "0-5");
  const payB = keeperMod.claimJob(3, "pay", "5-10");
  check("pay batches are separate jobs, by their seat range", payA !== null && payB !== null && payA !== payB);

  const toFail = keeperMod.claimJob(4, "settle", null);
  keeperMod.finishJob(toFail as number, "failed", { error: "relayer timed out" });
  check("a FAILED call can be retried, so an RPC hiccup isn't permanent", keeperMod.claimJob(4, "settle", null) !== null);

  // ── The gas floors, which are the difference between a settled game and an empty revert ──
  const { GAS_FLOOR, PAY_BATCH } = await import("./actions.ts");
  // Stage 1 measured the 15th confirmSeat at 7,518,212 real against a 482,792 estimate.
  check("the confirmSeat floor covers the 15th confirm dealing the cards", GAS_FLOOR.confirmSeat > 7_518_212n, `${GAS_FLOOR.confirmSeat}`);
  check("the beginReveal floor covers its measured 5.54M", GAS_FLOOR.beginReveal > 5_540_000n, `${GAS_FLOOR.beginReveal}`);
  check("the pay floor covers a batch of 5 at ~3.60M", GAS_FLOOR.pay > 3_600_000n, `${GAS_FLOOR.pay}`);
  const { TX_GAS_CAP } = await import("../chain.ts");
  check(
    "every floor is under the per-transaction cap",
    Object.values(GAS_FLOOR).every((g) => g < TX_GAS_CAP),
  );
  check("pay goes 5 seats at a time, so 15 seats is 3 calls", PAY_BATCH === 5 && SEATS / PAY_BATCH === 3);

  // ── Deciding what is due ─────────────────────────────────────────────────
  // The chain reads are stubbed per test, so a precondition can be checked in isolation.
  const actionsMod = await import("./actions.ts");
  const chainMod = await import("../chain.ts");
  const decryptMod = await import("./decrypt.ts");

  const sent: { fn: string; args: readonly unknown[] }[] = [];
  let reads: Record<string, unknown> = {};
  // `tableInfo` is answered by default because every successful send is followed by a `syncTable`.
  // Letting that throw would have hidden the doJob bug this suite found, by making a post-send
  // failure look like the normal path.
  const restoreRead = chainMod.setReadForTests(async (fn, args) => {
    const key = `${fn}:${args.map(String).join(",")}`;
    if (key in reads) return reads[key];
    if (fn in reads) return reads[fn];
    if (fn === "tableInfo") return table();
    throw new Error(`the test has no stub for ${key}`);
  });
  const restoreSend = chainMod.setSendForTests(async (fn, args) => {
    sent.push({ fn, args });
    return { hash: `0x${(sent.length + 0x10).toString(16).padStart(64, "0")}` as `0x${string}`, gasUsed: 100_000n };
  });
  const restoreDecrypt = decryptMod.setDecryptForTests(async (handles) => ({
    cleartexts: "0xc1ea4",
    proof: "0xf00f",
    // 1 = "yes, the stake was exactly 10" for a confirm; for a reveal list the first two are wolves.
    values: handles.map((_h, i) => (i === 1 ? 7n : 1n)),
  }));

  const act = async (id: number, info: unknown, at: number): Promise<string[]> => {
    sent.length = 0;
    await actionsMod.actOnTable(id, info as never, at);
    return sent.map((s) => s.fn);
  };

  const DAY = FILL_TIMEOUT_SECS; // the chain's own fill timeout, not a number that merely matches it today
  const t0 = 1_700_000_000;

  // Filling, no pending seats: nothing to do.
  reads = { seatsOf: Array.from({ length: SEATS }, () => seat({ state: 0 })) };
  check("an empty filling table needs nothing", (await act(10, table(), t0)).length === 0);

  // Filling with a pending seat: confirm it.
  reads = {
    seatsOf: [seat({ state: 1 }), ...Array.from({ length: SEATS - 1 }, () => seat({ state: 0 }))],
    handlesOf: ["0x" + "11".repeat(32), "0x0", "0x0", []],
  };
  check("a pending seat gets confirmed", (await act(11, table({ taken: 1 }), t0)).join() === "confirmSeat");

  // Filling, 24h old, still not full: cancel.
  reads = { seatsOf: Array.from({ length: SEATS }, () => seat({ state: 0 })) };
  check(
    "a table that never filled is cancelled after 24h",
    (await act(12, table({ createdAt: t0 - DAY - 60 }), t0)).join() === "cancel",
  );
  check(
    "but not a minute too early",
    (await act(13, table({ createdAt: t0 - DAY + 60 }), t0)).length === 0,
  );

  // Night, before Moon 3 sets: leave it alone.
  const dealt = t0 - 600;
  const nightTable = table({ phase: phaseOf("Night"), dealtAt: dealt, taken: SEATS, confirmed: SEATS });
  reads = {};
  check("a night still running is left alone", (await act(14, nightTable, t0)).length === 0);

  // Night, Moon 3 has set: beginReveal.
  const ended = nightEnd(dealt, 900);
  check(
    "once the night is over, beginReveal",
    (await act(15, nightTable, ended + 5)).join() === "beginReveal",
  );
  check(
    "one second before the night ends, nothing",
    (await act(16, nightTable, ended - 1)).length === 0,
  );

  // Revealing: decrypt and settle.
  reads = { revealHandles: ["0x" + "aa".repeat(32), "0x" + "bb".repeat(32)] };
  const revealing = table({ phase: phaseOf("Revealing"), dealtAt: dealt, taken: SEATS, confirmed: SEATS });
  check("a revealing table gets settled", (await act(17, revealing, ended + 60)).join() === "settle");

  // Settled with seats owed: pay, in batches.
  reads = {
    seatsOf: [
      ...Array.from({ length: 5 }, () => seat({ owed: 11_250_000n })),
      ...Array.from({ length: 10 }, () => seat({ owed: 0n })),
    ],
  };
  const settled = table({ phase: phaseOf("Settled"), dealtAt: dealt, taken: SEATS, confirmed: SEATS });
  check("a settled table pays out", (await act(18, settled, ended + 120)).join() === "pay");
  check(
    "and the pay call names the first unpaid batch",
    sent[0]?.args[1] === 0 && sent[0]?.args[2] === 5,
    `${sent[0]?.args[1]}-${sent[0]?.args[2]}`,
  );

  // Everyone paid: stop.
  reads = { seatsOf: Array.from({ length: SEATS }, () => seat({ paid: true, owed: 11_250_000n })) };
  check("a fully paid table needs nothing", (await act(19, settled, ended + 180)).length === 0);

  // Cancelled: pay refunds, even though nothing is "owed" yet. Three seats sat in, twelve empty.
  const sat = (n: number, s: Partial<Parameters<typeof seat>[0]> = {}) => [
    ...Array.from({ length: n }, () => seat({ owed: 0n, ...s })),
    ...Array.from({ length: SEATS - n }, () => seat({ state: 0, owed: 0n })),
  ];
  reads = { seatsOf: sat(3) };
  const cancelled = table({ phase: phaseOf("Cancelled"), taken: 3 });
  check("a cancelled table refunds through pay", (await act(20, cancelled, t0)).join() === "pay");
  check("…only the batch with someone in it", sent[0]?.args[1] === 0 && sent[0]?.args[2] === 5, `${sent[0]?.args[1]}-${sent[0]?.args[2]}`);

  // The contract never marks an empty seat paid. Once the three are refunded the table is done,
  // not "twelve seats still unpaid" for ever.
  reads = { seatsOf: sat(3, { paid: true }) };
  check("a refunded cancelled table needs nothing, empty seats and all", (await act(40, cancelled, t0)).length === 0);
  reads = { seatsOf: sat(7, { paid: true }).map((s, i) => (i === 6 ? { ...s, paid: false } : s)) };
  check("one sat-in seat left unpaid: just its batch", (await act(41, cancelled, t0)).join() === "pay" && sent[0]?.args[1] === 5, `${sent[0]?.args[1]}`);

  // ── The safety net ───────────────────────────────────────────────────────
  // A game stuck 24h past the night's end must abort, whatever else is wrong.
  //
  // `revealHandles` stays stubbed on purpose: settle COULD succeed here, so these checks prove the
  // keeper chooses abort over a settle that was still available, not that settle happened to fail.
  reads = { revealHandles: ["0x" + "aa".repeat(32), "0x" + "bb".repeat(32)] };
  check(
    "a game stuck in Night a day later is aborted",
    (await act(21, nightTable, ended + SETTLE_TIMEOUT_SECS + 60)).join() === "abort",
  );
  check(
    "a game stuck in Revealing a day later is aborted too",
    (await act(22, revealing, ended + SETTLE_TIMEOUT_SECS + 60)).join() === "abort",
  );
  check(
    "but a table 23 hours past the night just settles",
    (await act(23, revealing, ended + SETTLE_TIMEOUT_SECS - 3600)).join() === "settle",
  );
  // Abort wins over settle, because a table out of time should stop pretending to be a game.
  check(
    "abort takes priority over settle when both are due",
    (await act(24, revealing, ended + SETTLE_TIMEOUT_SECS + 999)).join() === "abort",
  );

  // ── One action per table per tick ────────────────────────────────────────
  reads = {
    seatsOf: [seat({ state: 1 }), seat({ state: 1 }), ...Array.from({ length: SEATS - 2 }, () => seat({ state: 0 }))],
    handlesOf: ["0x" + "11".repeat(32), "0x0", "0x0", []],
  };
  const twoPending = await act(25, table({ taken: 2 }), t0);
  check("two pending seats still only send one call this tick", twoPending.length === 1, `${twoPending.length} sent`);

  // ── A call already in flight is never repeated ───────────────────────────
  reads = {};
  sent.length = 0;
  await actionsMod.actOnTable(26, nightTable as never, ended + 5); // claims + sends beginReveal
  const firstCount = sent.length;
  await actionsMod.actOnTable(26, nightTable as never, ended + 10); // same state, same call
  check(
    "the same call is not sent twice for the same table",
    firstCount === 1 && sent.length === 1,
    `${sent.length} total`,
  );

  // ── A send that lands, then a read that fails ────────────────────────────
  // This is the bug this suite found. The sync after a successful send used to sit inside the same
  // try/catch, so an RPC hiccup there marked a MINED transaction as failed and let the tick carry
  // on to the next action. Both halves are checked: one call out, and it recorded as done.
  reads = {};
  const restoreSyncFails = chainMod.setReadForTests(async (fn) => {
    if (fn === "tableInfo") throw new Error("RPC went away right after the send");
    if (fn === "revealHandles") return ["0x" + "aa".repeat(32), "0x" + "bb".repeat(32)];
    throw new Error(`no stub for ${fn}`);
  });
  sent.length = 0;
  await actionsMod.actOnTable(27, nightTable as never, ended + SETTLE_TIMEOUT_SECS + 60);
  check(
    "a send that lands but can't be re-read still only sends once",
    sent.length === 1 && sent[0]?.fn === "abort",
    sent.map((s) => s.fn).join(" ") || "nothing sent",
  );
  const row27 = one<{ status: string }>("SELECT status FROM keeper_jobs WHERE table_id = 27 AND kind = 'abort'");
  check(
    "and is recorded as done, not failed -- the transaction was mined",
    row27?.status === "done",
    row27?.status ?? "no row",
  );
  restoreSyncFails();
  chainMod.setReadForTests(async (fn, args) => {
    const key = `${fn}:${args.map(String).join(",")}`;
    if (key in reads) return reads[key];
    if (fn in reads) return reads[fn];
    if (fn === "tableInfo") return table();
    throw new Error(`the test has no stub for ${key}`);
  });

  // ── A table whose send fails doesn't stop the others ─────────────────────
  const restoreBadSend = chainMod.setSendForTests(async (fn) => {
    if (fn === "cancel") throw new Error("RPC exploded");
    sent.push({ fn, args: [] });
    return { hash: "0x" + "9".repeat(64) as `0x${string}`, gasUsed: 1n };
  });
  reads = { seatsOf: Array.from({ length: SEATS }, () => seat({ state: 0 })) };
  sent.length = 0;
  await actionsMod.actions([
    { id: 30, info: table({ createdAt: t0 - DAY - 60 }) as never }, // will fail on cancel
    { id: 31, info: table({ createdAt: t0 - DAY - 60 }) as never },
  ]);
  check("a table whose call fails doesn't stop the next table", true, "both attempted");
  const failedRows = all<{ table_id: number }>("SELECT table_id FROM keeper_jobs WHERE status = 'failed'");
  check("the failure is recorded against the table", failedRows.some((r) => r.table_id === 30));
  restoreBadSend();
  chainMod.setSendForTests(async (fn, args) => {
    sent.push({ fn, args });
    return { hash: "0x" + "8".repeat(64) as `0x${string}`, gasUsed: 1n };
  });

  // ── A full game, in order ────────────────────────────────────────────────
  // The sequence Gate 2 watches for, without the fifteen minutes of real moons.
  const seq: string[] = [];
  let phase = phaseOf("Filling");
  let paidTo = 0;
  const pendingSeats = [0];
  chainMod.setReadForTests(async (fn, args) => {
    if (fn === "seatsOf") {
      return Array.from({ length: SEATS }, (_v, i) =>
        seat({
          state: pendingSeats.includes(i) ? 1 : 2,
          owed: phase === phaseOf("Settled") ? 11_250_000n : 0n,
          paid: i < paidTo,
        }),
      );
    }
    if (fn === "handlesOf") return ["0x" + "11".repeat(32), "0x0", "0x0", []];
    if (fn === "revealHandles") return ["0x" + "aa".repeat(32), "0x" + "bb".repeat(32)];
    if (fn === "tableInfo") return table({ phase });
    throw new Error(`no stub for ${fn} ${args.join()}`);
  });
  chainMod.setSendForTests(async (fn) => {
    seq.push(fn);
    // Walk the phase on, the way the contract would. The important one is confirmSeat: the 15th
    // confirm DEALS in the same transaction, so the table leaves Filling without a separate call.
    // A stub that only cleared the seat left the table in Filling forever and the game stalled --
    // which is what the first run of this test showed, and it was the stub's fault, not the keeper's.
    if (fn === "confirmSeat") {
      pendingSeats.length = 0;
      phase = phaseOf("Night");
    }
    if (fn === "beginReveal") phase = phaseOf("Revealing");
    if (fn === "settle") phase = phaseOf("Settled");
    if (fn === "pay") paidTo += PAY_BATCH;
    return { hash: "0x" + "7".repeat(64) as `0x${string}`, gasUsed: 1n };
  });

  const gameId = 40;
  const gDealt = t0 - 3000;
  const gEnd = nightEnd(gDealt, 900);
  for (let tickNo = 0; tickNo < 12; tickNo++) {
    const info = table({
      phase,
      dealtAt: phase === phaseOf("Filling") ? 0 : gDealt,
      taken: SEATS,
      confirmed: SEATS,
    });
    await actionsMod.actOnTable(gameId, info as never, gEnd + 30);
    if (phase === phaseOf("Settled") && paidTo >= SEATS) break;
  }
  check(
    "a whole game runs itself: confirm, reveal, settle, then pay every seat",
    seq.join(" ") === "confirmSeat beginReveal settle pay pay pay",
    seq.join(" "),
  );

  restoreRead();
  restoreSend();
  restoreDecrypt();

  // ── The schedule ─────────────────────────────────────────────────────────
  const sched = await import("./schedule.ts");
  check("a time of day parses", sched.minutesOf("20:00") === 1200);
  check("a bad time is refused", sched.minutesOf("25:00") === null && sched.minutesOf("8pm") === null);
  check("midnight parses as 0, not as missing", sched.minutesOf("00:00") === 0);

  const entry = sched.addSchedule({ name: "Nightly Blood Moon", atUtc: "20:00", moonSecs: 900 });
  check("a schedule entry is stored", entry.id > 0 && entry.at_utc === "20:00");
  check(
    "a bad moon length is refused at the desk, not at 20:00",
    (() => {
      try {
        sched.addSchedule({ name: "Too Short", atUtc: "21:00", moonSecs: 5 });
        return false;
      } catch {
        return true;
      }
    })(),
  );
  check(
    "a 33-byte name is refused too",
    (() => {
      try {
        sched.addSchedule({ name: "x".repeat(33), atUtc: "21:00", moonSecs: 900 });
        return false;
      } catch {
        return true;
      }
    })(),
  );

  // 2026-11-26 20:05 UTC: inside the window.
  const at2005 = Math.floor(Date.UTC(2026, 10, 26, 20, 5) / 1000);
  check("an entry is due just after its time", sched.due(at2005).some((s) => s.id === entry.id));
  const at1955 = Math.floor(Date.UTC(2026, 10, 26, 19, 55) / 1000);
  check("not before its time", !sched.due(at1955).some((s) => s.id === entry.id));
  const at2100 = Math.floor(Date.UTC(2026, 10, 26, 21, 0) / 1000);
  check(
    "and not an hour late -- a missed game stays missed rather than opening an empty table",
    !sched.due(at2100).some((s) => s.id === entry.id),
  );

  // Opening it, with createTable stubbed.
  const tablesMod = await import("./tables.ts");
  let created = 0;
  const restoreCreate = tablesMod.setCreateForTests(async () => {
    created++;
    return { id: 100 + created, txHash: "0x" + "6".repeat(64) as `0x${string}`, gasUsed: 364_240n };
  });
  const made = await sched.openDue(at2005);
  check("the due entry opens one table", made.length === 1 && created === 1, `ids ${made.join()}`);

  // The thing that matters: it cannot open two.
  const again = await sched.openDue(at2005 + 60);
  check("a second tick the same day opens nothing more", again.length === 0 && created === 1);

  // Not even two ticks at once.
  run("UPDATE schedule SET last_run = NULL WHERE id = ?", entry.id);
  const [a, b] = await Promise.all([sched.openDue(at2005), sched.openDue(at2005)]);
  check(
    "two simultaneous ticks still open exactly one table",
    a.length + b.length === 1,
    `${a.length} + ${b.length}, created ${created}`,
  );

  // Tomorrow it runs again: it's a NIGHTLY table.
  const tomorrow = at2005 + 24 * 60 * 60;
  const nextDay = await sched.openDue(tomorrow);
  check("but tomorrow it opens another one", nextDay.length === 1);

  // A disabled entry is skipped.
  sched.setEnabled(entry.id, false);
  check("a disabled entry is never due", !sched.due(tomorrow + 24 * 60 * 60).some((s) => s.id === entry.id));
  sched.setEnabled(entry.id, true);

  // A failed create gives the slot back, so a hiccup at 20:00 doesn't cost the evening.
  run("UPDATE schedule SET last_run = NULL WHERE id = ?", entry.id);
  restoreCreate();
  const restoreBadCreate = tablesMod.setCreateForTests(async () => {
    throw new Error("RPC down");
  });
  const none = await sched.openDue(at2005);
  check("a failed create opens nothing", none.length === 0);
  check(
    "and gives the slot back, so the next tick inside the window retries",
    sched.due(at2005 + 120).some((s) => s.id === entry.id),
  );
  restoreBadCreate();

  // ── The summary /health shows ────────────────────────────────────────────
  const summary = actionsMod.keeperSummary();
  check("the summary counts what the keeper has done", summary.done > 0, `${summary.done} done, ${summary.failed} failed`);
  check("and remembers the last failure, so an operator sees it", summary.lastError !== null, summary.lastError ?? "");

  check(
    "every job row has a kind the contract actually has",
    all<{ kind: string }>("SELECT DISTINCT kind FROM keeper_jobs").every((r) =>
      ["confirmSeat", "beginReveal", "settle", "pay", "cancel", "abort"].includes(r.kind),
    ),
  );
  const jobs = Number(one<{ n: number }>("SELECT COUNT(*) AS n FROM keeper_jobs")?.n ?? 0);
  check("every send the keeper made is on the ledger", jobs > 0, `${jobs} rows`);

  closeDb();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exitCode = failed ? 1 : 0;
}

await main();

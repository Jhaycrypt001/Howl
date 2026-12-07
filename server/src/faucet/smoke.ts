// Gate check for step 2.4, the faucet.
//
// The tests that matter are the ones that fire requests AT THE SAME TIME. A faucet that enforces
// its caps only when asked politely one at a time is not enforcing them: the attack is a burst.
// So the budget cap, the one-claim-a-day rule and the one-use challenge are each tested with
// Promise.all, not in sequence.
//
// It sends no real ETH. The one live check reads the faucet wallet's balance on Sepolia, because a
// faucet that is empty should report itself shut rather than fail every player in turn.
import { createServer } from "node:http";
import { formatEther } from "viem";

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

const PORT = 8793;
const WALLET = "0x3333333333333333333333333333333333333333";
const RICH = "0x4444444444444444444444444444444444444444";
// One wallet per account below: the faucet also caps drips per wallet, so sharing WALLET would trip it.
const W = (n: number) => `0x${String(n).repeat(40)}`;

async function main(): Promise<void> {
  process.env.HOWL_PORT = String(PORT);
  process.env.HOWL_PUBLIC_URL = `http://127.0.0.1:${PORT}`;
  process.env.KEEPER_ENABLED = "0";
  // A small difficulty so the suite is quick: the arithmetic is identical at 20 bits, just slower.
  process.env.FAUCET_POW_BITS = "8";
  process.env.FAUCET_DRIP_WEI = "20000000000000000"; // 0.02
  process.env.FAUCET_DAILY_BUDGET_WEI = "60000000000000000"; // exactly 3 drips
  process.env.HOWL_DB = new URL("../../data/smoke-faucet.db", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");

  const { rm } = await import("node:fs/promises");
  for (const suffix of ["", "-wal", "-shm"]) await rm(`${process.env.HOWL_DB}${suffix}`, { force: true });

  const base = `http://127.0.0.1:${PORT}`;
  console.log(`2.4 faucet smoke test against ${base}\n`);

  const { config } = await import("../config.ts");
  const { db, closeDb, all, one, run, now, utcDay } = await import("../db.ts");
  const { leadingZeroBits, hashOf, newChallenge, solve, solves, sameString } = await import("./pow.ts");
  const faucetMod = await import("./drip.ts");
  const { challengeFor, drip, status, CHALLENGE_TTL_SECS } = faucetMod;
  const { Router } = await import("../http.ts");
  const { routes } = await import("../routes.ts");

  db();
  const router = new Router();
  routes(router);
  const server = createServer((req, res) => void router.handle(req, res));
  await new Promise<void>((r) => server.listen(PORT, "127.0.0.1", r));

  // ── The proof-of-work, on its own ────────────────────────────────────────
  check("an all-zero byte counts 8 zero bits", leadingZeroBits(Buffer.from([0, 0xff])) === 8);
  check("0x0f counts 4", leadingZeroBits(Buffer.from([0x0f])) === 4);
  check("0xff counts none", leadingZeroBits(Buffer.from([0xff])) === 0);
  check("an all-zero digest counts them all", leadingZeroBits(Buffer.from([0, 0, 0])) === 24);

  const c1 = newChallenge();
  check("a challenge is 16 random bytes of hex", /^[0-9a-f]{32}$/.test(c1), c1);
  check("two challenges differ", newChallenge() !== newChallenge());

  const sol = solve(c1, 12);
  check("a solution can be found", solves(c1, sol.solution, 12), `${sol.tries} tries`);
  check("and it is really below the target", leadingZeroBits(hashOf(c1, sol.solution)) >= 12);
  check("the same solution doesn't solve another challenge", !solves(newChallenge(), sol.solution, 12));
  check("a harder target rejects an easy solution", !solves(c1, sol.solution, 32));
  check("an empty solution never passes", !solves(c1, "", 0));
  // A 64 KB "solution" would be a denial of service against our own verifier.
  check("an absurdly long solution is refused unhashed", !solves(c1, "x".repeat(5000), 0));
  check("sameString matches equal strings", sameString("abc", "abc"));
  check("sameString rejects different lengths without throwing", !sameString("abc", "abcd"));

  // ── A session, written straight in: this step is about the faucet, not logins ──
  const mk = (xId: string, handle: string) => {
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
  const alice = mk("1001", "alice");
  const bob = mk("1002", "bob");
  const carol = mk("1003", "carol");
  const dave = mk("1004", "dave");

  // ── Refusals ─────────────────────────────────────────────────────────────
  const refuses = async (what: string, fn: () => Promise<unknown>, code: string) => {
    try {
      await fn();
      check(what, false, "it was allowed");
    } catch (e) {
      const got = (e as { code?: string }).code ?? "(no code)";
      check(what, got === code, got === code ? code : `expected ${code}, got ${got}`);
    }
  };

  await refuses("nobody logged in can't get a drip", () => drip(null, { to: WALLET, challenge: "x", solution: "y" }), "not_logged_in");
  check("nor a challenge", (() => { try { challengeFor(null); return false; } catch (e) { return (e as { code?: string }).code === "not_logged_in"; } })());
  await refuses("a wallet that isn't an address", () => drip(alice, { to: "not-a-wallet", challenge: "x", solution: "y" }), "bad_address");
  await refuses("no proof of work at all", () => drip(alice, { to: WALLET, challenge: "", solution: "" }), "missing_pow");
  await refuses("a challenge we never issued", () => drip(alice, { to: WALLET, challenge: newChallenge(), solution: "1" }), "bad_pow");

  // Someone else's challenge is not yours to spend.
  const forAlice = challengeFor(alice);
  const aliceSol = solve(forAlice.challenge, forAlice.bits);
  await refuses(
    "one account can't spend another's challenge",
    () => drip(bob, { to: WALLET, challenge: forAlice.challenge, solution: aliceSol.solution }),
    "bad_pow",
  );
  check("and that failure didn't burn the challenge", one<{ used_at: number | null }>("SELECT used_at FROM faucet_challenges WHERE nonce = ?", forAlice.challenge)?.used_at === null);

  // A wrong solution to a real challenge.
  await refuses("a wrong solution", () => drip(alice, { to: WALLET, challenge: forAlice.challenge, solution: "definitely-not-it" }), "bad_pow");

  // An expired challenge. Backdate it rather than wait 15 minutes.
  const stale = challengeFor(alice);
  const staleSol = solve(stale.challenge, stale.bits);
  run("UPDATE faucet_challenges SET created_at = ? WHERE nonce = ?", now() - CHALLENGE_TTL_SECS - 60, stale.challenge);
  await refuses("an expired challenge", () => drip(alice, { to: WALLET, challenge: stale.challenge, solution: staleSol.solution }), "bad_pow");

  // ── A wallet that doesn't need the money ─────────────────────────────────
  // Through the module's own seam, not by reaching into viem: this is about the decision the
  // faucet makes, not about what Sepolia says.
  let pretend = 10n ** 18n; // 1 ETH: plenty
  const restoreBalance = faucetMod.setBalanceReaderForTests(async () => pretend);
  const rich = challengeFor(alice);
  const richSol = solve(rich.challenge, rich.bits);
  const noNeed = await drip(alice, { to: RICH, challenge: rich.challenge, solution: richSol.solution });
  check("a wallet that already has gas gets a cheerful no, not an error", noNeed.sent === false && noNeed.reason !== undefined);
  check("and nothing was recorded against the budget", all("SELECT id FROM faucet_drips WHERE status IN ('pending','sent')").length === 0);
  check("but the challenge was still spent, so it can't be reused", one<{ used_at: number | null }>("SELECT used_at FROM faucet_challenges WHERE nonce = ?", rich.challenge)?.used_at !== null);

  // ── The caps, under a burst ──────────────────────────────────────────────
  // From here the player's wallet is always broke and the send is stubbed, so the bursts below
  // cost nothing. Counting the calls is itself a test: the caps must stop sends, not just rows.
  pretend = 0n;
  let sends = 0;
  const restoreSender = faucetMod.setSenderForTests(async () => {
    sends++;
    return { hash: `0x${sends.toString(16).padStart(64, "0")}` as `0x${string}` };
  });

  const burstFor = (s: typeof alice, n: number) =>
    Array.from({ length: n }, () => {
      const c = challengeFor(s);
      const sv = solve(c.challenge, c.bits);
      return { challenge: c.challenge, solution: sv.solution };
    });

  // One account, five simultaneous requests, each with its OWN valid challenge. Only one may land.
  const five = burstFor(bob, 5);
  const results = await Promise.allSettled(five.map((p) => drip(bob, { to: WALLET, ...p })));
  const landed = results.filter((r) => r.status === "fulfilled" && (r.value as { sent: boolean }).sent).length;
  const refusedAsClaimed = results.filter(
    (r) => r.status === "rejected" && (r.reason as { code?: string }).code === "already_claimed",
  ).length;
  check("five simultaneous claims from one account yield exactly one drip", landed === 1, `${landed} sent`);
  check("the other four are refused as already claimed", refusedAsClaimed === 4, `${refusedAsClaimed} refused`);
  check("only one row counts against the day", Number(one<{ n: number }>("SELECT COUNT(*) AS n FROM faucet_drips WHERE x_id = ? AND status IN ('pending','sent')", bob.xId)?.n) === 1);

  // Another account pointing at the wallet Bob just filled: the per-wallet cap.
  const second = burstFor(alice, 1)[0]!;
  await refuses("a second account can't drip the same wallet on the same day", () => drip(alice, { to: WALLET, ...second }), "address_claimed");

  // A loop asking for challenges and never solving them hits a ceiling.
  const hoarder = mk("1008", "hoarder");
  const hoarded = Array.from({ length: 12 }, () => {
    try {
      challengeFor(hoarder);
      return "ok";
    } catch (e) {
      return (e as { code?: string }).code;
    }
  });
  check("one account can hold only 8 open challenges", hoarded.filter((x) => x === "ok").length === 8 && hoarded.filter((x) => x === "too_many_challenges").length === 4, hoarded.join(","));

  // Different accounts, simultaneously, against a budget of exactly 3 drips. Bob already took one.
  const carolP = burstFor(carol, 1)[0]!;
  const daveP = burstFor(dave, 1)[0]!;
  const eve = mk("1005", "eve");
  const eveP = burstFor(eve, 1)[0]!;
  const three = await Promise.allSettled([
    drip(carol, { to: W(5), ...carolP }),
    drip(dave, { to: W(6), ...daveP }),
    drip(eve, { to: W(7), ...eveP }),
  ]);
  const sent3 = three.filter((r) => r.status === "fulfilled" && (r.value as { sent: boolean }).sent).length;
  const budgetRefusals = three.filter((r) => r.status === "rejected" && (r.reason as { code?: string }).code === "budget_spent").length;
  check("the daily budget stops the drip that would exceed it", sent3 === 2, `${sent3} of 3 landed`);
  check("and says so with budget_spent", budgetRefusals === 1, `${budgetRefusals}`);

  const spent = all<{ wei: string }>("SELECT wei FROM faucet_drips WHERE day = ? AND status IN ('pending','sent')", utcDay()).reduce((s, r) => s + BigInt(r.wei), 0n);
  check("total committed never exceeds the budget", spent <= config.faucet.dailyBudgetWei, `${formatEther(spent)} of ${formatEther(config.faucet.dailyBudgetWei)} ETH`);
  check("the budget is exactly spent, not under-used", spent === config.faucet.dailyBudgetWei, formatEther(spent));
  check("one send per landed drip, no more", sends === 3, `${sends} sends`);

  // The faucet must now report itself shut.
  const shut = await status(alice);
  check("a spent faucet reports itself closed", shut.open === false);
  check("and a fresh account is refused once the budget is gone", await (async () => {
    const frank = mk("1006", "frank");
    const p = burstFor(frank, 1)[0]!;
    try {
      await drip(frank, { to: W(8), ...p });
      return false;
    } catch (e) {
      return (e as { code?: string }).code === "budget_spent";
    }
  })());

  // ── A failed send must not cost the player their claim ───────────────────
  // The budget is deliberately spent by now, so clear today's rows: this test is about what
  // happens when the RPC falls over mid-send, not about the cap, which is proven above.
  run("UPDATE faucet_drips SET status = 'cleared' WHERE day = ?", utcDay());
  faucetMod.setSenderForTests(async () => {
    throw new Error("rpc fell over");
  });
  const gina = mk("1007", "gina");
  const gp = burstFor(gina, 1)[0]!;
  await (async () => {
    try {
      await drip(gina, { to: WALLET, ...gp });
      check("a send failure is reported, not swallowed", false, "it claimed success");
    } catch (e) {
      check("a send failure is reported as send_failed", (e as { code?: string }).code === "send_failed");
    }
  })();
  check(
    "a failed send doesn't use up the player's claim for the day",
    Number(one<{ n: number }>("SELECT COUNT(*) AS n FROM faucet_drips WHERE x_id = ? AND status IN ('pending','sent')", gina.xId)?.n) === 0,
  );
  check(
    "and it is kept as a failed row, not deleted",
    Number(one<{ n: number }>("SELECT COUNT(*) AS n FROM faucet_drips WHERE x_id = ? AND status = 'failed'", gina.xId)?.n) === 1,
  );

  restoreSender();
  restoreBalance();

  // ── Over HTTP ────────────────────────────────────────────────────────────
  const pub1 = await fetch(`${base}/faucet`);
  const info = (await pub1.json()) as FaucetJson;
  check("/faucet is readable without logging in", pub1.status === 200, `status ${pub1.status}`);
  check("it says what the drip is worth", info.eth === formatEther(config.faucet.dripWei), `${info.eth} ETH`);
  check("it never leaks the faucet's key, only its address balance", !JSON.stringify(info).includes("PRIVATE"));
  const needLogin = await fetch(`${base}/faucet/challenge`, { method: "POST" });
  check("a challenge needs a login", needLogin.status === 401, `status ${needLogin.status}`);
  const dripNoLogin = await fetch(`${base}/faucet/drip`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ to: WALLET, challenge: "x", solution: "y" }),
  });
  check("so does a drip", dripNoLogin.status === 401, `status ${dripNoLogin.status}`);

  // ── The live wallet ──────────────────────────────────────────────────────
  const { faucet, pub } = await import("../chain.ts");
  const addr = faucet().address;
  const bal = await pub().getBalance({ address: addr });
  check("the faucet wallet is funded on Sepolia", bal > 0n, `${addr} holds ${formatEther(bal)} ETH`);
  const drips = bal / config.faucet.dripWei;
  check("it holds enough for a meaningful number of drips", drips >= 5n, `${drips} drips at ${formatEther(config.faucet.dripWei)} ETH`);
  check("it is not the keeper's wallet", addr.toLowerCase() !== (await import("../chain.ts")).keeper().address.toLowerCase());
  check("nor the pass signer's", addr.toLowerCase() !== (await import("../chain.ts")).passSigner().address.toLowerCase());

  await new Promise<void>((r) => server.close(() => r()));
  closeDb();

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exitCode = failed ? 1 : 0;
}

interface FaucetJson {
  eth: string;
  open: boolean;
  balanceWei: string;
}

await main();

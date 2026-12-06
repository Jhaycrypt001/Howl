// Gate check for step 2.3, the seat-pass signer.
//
// The test that matters is the last one: it rebuilds the EIP-712 digest the way HowlSeats.take()
// does -- from the Solidity typehash string, by hand -- and recovers the signer from it. viem
// agreeing with viem proves nothing; this proves the server and the contract compute the same
// bytes. Everything else checks that a refusal happens here, before a player pays gas, for each
// rule take() would enforce anyway.
//
// It talks to the real deployed Howl on Sepolia for reads, and signs with the real pass-signer key,
// but it sends no transaction and spends nothing.
import { createServer } from "node:http";
import {
  encodeAbiParameters,
  keccak256,
  parseAbiParameters,
  recoverAddress,
  toHex,
  type Hex,
} from "viem";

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

const HOWL_PORT = 8792;
const WALLET_A = "0x1111111111111111111111111111111111111111" as Hex;
const WALLET_B = "0x2222222222222222222222222222222222222222" as Hex;

/** The typehash exactly as HowlSeats.sol declares it. Written out, not imported, on purpose: if
 *  the shared types ever drift from the contract, this test must fail rather than drift with them. */
const SEAT_PASS_TYPEHASH = keccak256(
  toHex("SeatPass(uint256 table,address player,bytes32 xIdHash,bool isBot,uint64 deadline)"),
);
const EIP712_DOMAIN_TYPEHASH = keccak256(
  toHex("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
);

/** The digest HowlSeats.take() builds, reimplemented from the Solidity. */
function contractDigest(
  chainId: number,
  howl: Hex,
  m: { table: bigint; player: Hex; xIdHash: Hex; isBot: boolean; deadline: bigint },
): Hex {
  // Howl's constructor: abi.encode(typehash, keccak("Howl"), keccak("1"), chainid, address(this)).
  const domainSeparator = keccak256(
    encodeAbiParameters(parseAbiParameters("bytes32, bytes32, bytes32, uint256, address"), [
      EIP712_DOMAIN_TYPEHASH,
      keccak256(toHex("Howl")),
      keccak256(toHex("1")),
      BigInt(chainId),
      howl,
    ]),
  );
  const structHash = keccak256(
    encodeAbiParameters(parseAbiParameters("bytes32, uint256, address, bytes32, bool, uint64"), [
      SEAT_PASS_TYPEHASH,
      m.table,
      m.player,
      m.xIdHash,
      m.isBot,
      m.deadline,
    ]),
  );
  // MessageHashUtils.toTypedDataHash: keccak256("\x19\x01" || domainSeparator || structHash)
  return keccak256(`0x1901${domainSeparator.slice(2)}${structHash.slice(2)}` as Hex);
}

async function main(): Promise<void> {
  process.env.HOWL_PORT = String(HOWL_PORT);
  process.env.HOWL_PUBLIC_URL = `http://127.0.0.1:${HOWL_PORT}`;
  process.env.KEEPER_ENABLED = "0";
  process.env.HOWL_DB = new URL("../../data/smoke-seats.db", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");

  const { rm } = await import("node:fs/promises");
  for (const suffix of ["", "-wal", "-shm"]) await rm(`${process.env.HOWL_DB}${suffix}`, { force: true });

  const base = `http://127.0.0.1:${HOWL_PORT}`;
  console.log(`2.3 seat-pass smoke test against ${base}\n`);

  const { config } = await import("../config.ts");
  const { db, closeDb, one, run, now } = await import("../db.ts");
  const { readHowl, passSigner } = await import("../chain.ts");
  const { issue, release, encodeStakeData, botIdHash } = await import("./pass.ts");
  const { Router } = await import("../http.ts");
  const { routes } = await import("../routes.ts");
  const { PHASES } = await import("@howl/shared/rules.ts");

  db();
  const router = new Router();
  routes(router);
  const howl = createServer((req, res) => void router.handle(req, res));
  await new Promise<void>((r) => howl.listen(HOWL_PORT, "127.0.0.1", r));

  // ── The key must be the one the contract accepts ─────────────────────────
  const onChainSigner = (await readHowl<Hex>("passSigner")).toLowerCase();
  const ourSigner = passSigner().address.toLowerCase();
  check("our pass-signer key is the one Howl accepts", onChainSigner === ourSigner, ourSigner);
  check("it is not the keeper's key", ourSigner !== (await import("../chain.ts")).keeper().address.toLowerCase());

  // ── Find a table that is still Filling, or say why we can't test live ────
  const count = Number(await readHowl<bigint>("tableCount"));
  let filling = 0;
  for (let id = count; id >= 1; id--) {
    const v = await readHowl<{ phase: number; verified: boolean }>("tableInfo", [BigInt(id)]);
    if (Number(v.phase) === PHASES.indexOf("Filling")) {
      filling = id;
      break;
    }
  }
  console.log(filling ? `  (table ${filling} is Filling)\n` : `  (no table is Filling; the chain-state tests will use table 1)\n`);

  // A session, written straight into the database: this step is about passes, not logins.
  const fakeXId = "999000111222333";
  const xIdHash = keccak256(toHex(fakeXId));
  run(
    "INSERT INTO accounts (x_id, x_id_hash, handle, name, created_at, last_seen) VALUES (?,?,?,?,?,?)",
    fakeXId,
    xIdHash,
    "seat_tester",
    "Seat Tester",
    now(),
    now(),
  );
  const session = { id: "s1", xId: fakeXId, handle: "seat_tester", name: "Seat Tester", avatarUrl: null, xIdHash };

  // ── Refusals that save the player a failed transaction ───────────────────
  const refuses = async (what: string, fn: () => Promise<unknown>, code: string) => {
    try {
      await fn();
      check(what, false, "it was allowed");
    } catch (e) {
      const got = (e as { code?: string }).code ?? "(no code)";
      check(what, got === code, got === code ? code : `expected ${code}, got ${got}`);
    }
  };

  await refuses("a table that doesn't exist", () => issue(session, { tableId: count + 500, player: WALLET_A }), "no_such_table");
  await refuses("table 0", () => issue(session, { tableId: 0, player: WALLET_A }), "bad_table");
  await refuses("a wallet that isn't an address", () => issue(session, { tableId: 1, player: "not-a-wallet" as Hex }), "bad_address");
  await refuses("nobody logged in", () => issue(null, { tableId: 1, player: WALLET_A }), "not_logged_in");
  // Table 1 is in Night, long past filling.
  await refuses("a table that has stopped filling", () => issue(session, { tableId: 1, player: WALLET_A }), "not_filling");

  // ── Issuing, and the one-seat rule ───────────────────────────────────────
  if (filling) {
    const first = await issue(session, { tableId: filling, player: WALLET_A });
    check("it issues a pass for a filling table", first.pass.signature.length === 132, `sig ${first.pass.signature.length} chars`);
    check("the pass carries our x id hash", first.pass.xIdHash === xIdHash);
    check("it is not marked as a bot", first.pass.isBot === false);
    check("the deadline is 15 minutes out", Math.abs(first.deadline - (now() + 15 * 60)) <= 5, `${first.deadline - now()}s`);

    // THE test: the signature must recover to us through the contract's own arithmetic.
    const digest = contractDigest(config.chainId, config.howl, {
      table: BigInt(filling),
      player: WALLET_A.toLowerCase() as Hex,
      xIdHash,
      isBot: false,
      deadline: BigInt(first.deadline),
    });
    const recovered = (await recoverAddress({ hash: digest, signature: first.pass.signature })).toLowerCase();
    check("the contract's own digest recovers our signer", recovered === ourSigner, recovered);

    // The stake data must decode to the same pass.
    check("stakeData is the pass, abi-encoded", first.stakeData === encodeStakeData(filling, first.pass));
    check("stakeData starts with the table id", first.stakeData.slice(0, 66) === `0x${filling.toString(16).padStart(64, "0")}`);

    // Asking twice from the same wallet returns the same pass, so a reload can't lock anyone out.
    const again = await issue(session, { tableId: filling, player: WALLET_A });
    check("asking again returns the pass we already have", again.pass.signature === first.pass.signature);

    // A different wallet for the same X account is the rule this whole step exists for.
    await refuses(
      "one X account can't take a second seat with another wallet",
      () => issue(session, { tableId: filling, player: WALLET_B }),
      "already_seated",
    );

    // Only one row survives, whatever was asked.
    const rows = Number(one<{ n: number }>("SELECT COUNT(*) AS n FROM seat_passes WHERE revoked = 0")?.n ?? 0);
    check("exactly one live pass exists for the account", rows === 1, `rows ${rows}`);

    // Giving it up lets the player switch wallets.
    const rel = await release(session, filling);
    check("an unused pass can be given up", rel.released === true);
    const afterRelease = await issue(session, { tableId: filling, player: WALLET_B });
    check("and then the other wallet can have one", afterRelease.pass.signature !== first.pass.signature);
    check("the old pass is revoked, not deleted", Number(one<{ n: number }>("SELECT COUNT(*) AS n FROM seat_passes WHERE revoked = 1")?.n ?? 0) === 1);

    // A bot pass at a table that doesn't take bots.
    const v = await readHowl<{ botsFill: boolean }>("tableInfo", [BigInt(filling)]);
    if (!v.botsFill) {
      await refuses(
        "a bot can't sit at a table that doesn't take bots",
        () => issue(null, { tableId: filling, player: WALLET_A, isBot: true, botXId: "bot-1" }),
        "no_bots_here",
      );
    }
  } else {
    console.log("  -- skipped the issuing tests: no table is Filling right now.");
    console.log("     Create one, or run this again during a live table.\n");
  }

  // A bot's id can never collide with a real X id: X ids are decimal, this isn't.
  check("a bot's hash isn't a real account's hash", botIdHash("1") !== keccak256(toHex("1")));

  // ── Over HTTP, with a real session cookie ────────────────────────────────
  const noAuth = await fetch(`${base}/tables/1/pass`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ player: WALLET_A }),
  });
  check("asking for a pass without logging in answers 401", noAuth.status === 401, `status ${noAuth.status}`);

  // The login check comes first by design: who you are is decided before what you asked for, so a
  // stranger can't probe which table numbers exist. Hence 401 here, not 400 -- assert that
  // ordering rather than accepting any 4xx, which would have hidden it.
  const badTable = await fetch(`${base}/tables/abc/pass`, { method: "POST", body: "{}" });
  check("a stranger is refused before the table id is even read", badTable.status === 401, `status ${badTable.status}`);

  // The log must keep public values readable while still hiding opaque secrets. Redacting a
  // transaction hash made every `sent` line useless, which is how this was found.
  const { logLine } = await import("../log.ts");
  const txLine = logLine("info", "t", "x", { hash: `0x${"a1b2c3d4".repeat(8)}` });
  check("a transaction hash stays readable in the log", txLine.includes(`0x${"a1b2c3d4".repeat(8)}`));
  const tokenLine = logLine("info", "t", "x", { blob: "QWxhZGRpbjpvcGVuIHNlc2FtZQ-_abcdefghijklmnopqrstuvwxyz0123456789" });
  check("but an opaque token is still redacted", tokenLine.includes("[redacted:"));
  const namedLine = logLine("info", "t", "x", { apiKey: "0xdeadbeef" });
  check("and a field named like a secret is hidden whatever it holds", namedLine.includes("[redacted]"));

  await new Promise<void>((r) => howl.close(() => r()));
  closeDb();

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exitCode = failed ? 1 : 0;
}

await main();

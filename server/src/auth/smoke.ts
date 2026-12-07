// Gate check for step 2.2, the X login.
//
// A real login needs a human to press Authorize on x.com, so this test stands a stub in X's place:
// it boots Howl with X_TOKEN_URL and X_ME_URL pointed at a tiny local server, then walks the whole
// flow the way a browser would -- redirect out, callback back, cookie, /auth/me, logout.
//
// What it proves is everything on our side of the wire: the authorize URL carries the right
// parameters, PKCE is S256 over the verifier we stored, a state is single-use, a forged state is
// refused, the cookie is HttpOnly, and a tampered cookie doesn't log anyone in. The only thing it
// can't prove is that X's own screens behave as documented -- that's the browser run.
//
// Run it on its own: node --env-file-if-exists=../.env src/auth/smoke.ts  (from howl/server)
import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";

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

const STUB_PORT = 8791;
const HOWL_PORT = 8790;

/** What the stub says X's user is. */
const FAKE_USER = { id: "1479283746501", username: "howl_test", name: "Howl Test", profile_image_url: "https://pbs.twimg.com/profile_images/1/a_normal.jpg" };

// Declared as `string | undefined` rather than optional: `exactOptionalPropertyTypes` is on, and
// an absent header here means "X never got it", which is exactly what some checks assert.
interface Seen {
  grantType: string | undefined;
  code: string | undefined;
  verifier: string | undefined;
  redirectUri: string | undefined;
  basic: string | undefined;
  contentType: string | undefined;
  bearer: string | undefined;
  meFields: string | undefined;
}
const seen: Seen = {
  grantType: undefined,
  code: undefined,
  verifier: undefined,
  redirectUri: undefined,
  basic: undefined,
  contentType: undefined,
  bearer: undefined,
  meFields: undefined,
};

/** Stands in for api.x.com. Issues a token for any code, then reports FAKE_USER. */
function startStub(): Promise<() => Promise<void>> {
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", `http://127.0.0.1:${STUB_PORT}`);
    if (url.pathname === "/token") {
      const chunks: Buffer[] = [];
      req.on("data", (c) => chunks.push(c as Buffer));
      req.on("end", () => {
        const form = new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
        seen.grantType = form.get("grant_type") ?? undefined;
        seen.code = form.get("code") ?? undefined;
        seen.verifier = form.get("code_verifier") ?? undefined;
        seen.redirectUri = form.get("redirect_uri") ?? undefined;
        seen.basic = req.headers.authorization ?? undefined;
        seen.contentType = req.headers["content-type"] ?? undefined;
        res
          .writeHead(200, { "content-type": "application/json" })
          .end(JSON.stringify({ token_type: "bearer", expires_in: 7200, access_token: "stub-access-token", scope: "users.read tweet.read offline.access", refresh_token: "stub-refresh" }));
      });
      return;
    }
    if (url.pathname === "/me") {
      seen.bearer = req.headers.authorization ?? undefined;
      seen.meFields = url.searchParams.get("user.fields") ?? undefined;
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ data: FAKE_USER }));
      return;
    }
    res.writeHead(404).end("{}");
  });
  return new Promise((resolve) => {
    server.listen(STUB_PORT, "127.0.0.1", () =>
      resolve(() => new Promise<void>((r) => server.close(() => r()))),
    );
  });
}

async function main(): Promise<void> {
  // The stub has to be in place before config.ts is imported, because the URLs are read once.
  const stopStub = await startStub();
  process.env.X_TOKEN_URL = `http://127.0.0.1:${STUB_PORT}/token`;
  process.env.X_ME_URL = `http://127.0.0.1:${STUB_PORT}/me`;
  process.env.X_CLIENT_ID = process.env.X_CLIENT_ID || "stub-client-id";
  process.env.X_CLIENT_SECRET = process.env.X_CLIENT_SECRET || "stub-client-secret";
  process.env.HOWL_PORT = String(HOWL_PORT);
  process.env.HOWL_PUBLIC_URL = `http://127.0.0.1:${HOWL_PORT}`;
  // A session test must not race the keeper for the database, and doesn't need Sepolia at all.
  process.env.KEEPER_ENABLED = "0";
  // Its own database file, so a test login never lands in the real accounts table.
  process.env.HOWL_DB = new URL("../../data/smoke-auth.db", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");

  const { rm } = await import("node:fs/promises");
  for (const suffix of ["", "-wal", "-shm"]) {
    await rm(`${process.env.HOWL_DB}${suffix}`, { force: true });
  }

  const base = `http://127.0.0.1:${HOWL_PORT}`;
  console.log(`2.2 login smoke test against ${base}\n`);

  const { Router } = await import("../http.ts");
  const { routes } = await import("../routes.ts");
  const { db, closeDb, one } = await import("../db.ts");
  db();
  const router = new Router();
  routes(router);
  const howl = createServer((req, res) => void router.handle(req, res));
  await new Promise<void>((r) => howl.listen(HOWL_PORT, "127.0.0.1", r));

  // ── Step 1: the redirect out to X ────────────────────────────────────────
  const login = await fetch(`${base}/auth/x/login?to=/tables/3`, { redirect: "manual" });
  check("GET /auth/x/login redirects", login.status === 302, `status ${login.status}`);
  const authorize = new URL(login.headers.get("location") ?? "http://x.invalid");
  check("it points at x.com's authorize screen", authorize.host === "x.com" && authorize.pathname === "/i/oauth2/authorize", `${authorize.host}${authorize.pathname}`);
  check("response_type=code", authorize.searchParams.get("response_type") === "code");
  check("it sends our client id", (authorize.searchParams.get("client_id") ?? "").length > 0);
  check("redirect_uri is the registered callback", authorize.searchParams.get("redirect_uri") === `${base}/auth/x/callback`, authorize.searchParams.get("redirect_uri") ?? "");
  check(
    "it asks for exactly the three scopes",
    authorize.searchParams.get("scope") === "users.read tweet.read offline.access",
    authorize.searchParams.get("scope") ?? "",
  );
  check("the challenge method is S256", authorize.searchParams.get("code_challenge_method") === "S256");
  const state = authorize.searchParams.get("state") ?? "";
  const challenge = authorize.searchParams.get("code_challenge") ?? "";
  const stateCookie = (login.headers.get("set-cookie") ?? "").split(";")[0]!;
  check("the state is pinned to this browser in a cookie", stateCookie === `howl_oauth=${state}`, stateCookie);
  check("it carries a state and a challenge", state.length >= 24 && challenge.length >= 32);

  // The verifier stays server-side. Prove the challenge really is S256 over the stored one.
  const stored = one<{ code_verifier: string; redirect_to: string | null }>("SELECT code_verifier, redirect_to FROM oauth_states WHERE state = ?", state);
  const expected = createHash("sha256").update(stored?.code_verifier ?? "").digest("base64url");
  check("the challenge is S256 of the stored verifier", challenge === expected);
  check("the verifier never went to the browser", !login.headers.get("location")!.includes(stored?.code_verifier ?? "nope"));
  check("?to was kept for after the login", stored?.redirect_to === "/tables/3");

  // An absolute URL must not survive: that would be an open redirect through our own domain.
  const evil = await fetch(`${base}/auth/x/login?to=https://evil.example/steal`, { redirect: "manual" });
  const evilState = new URL(evil.headers.get("location")!).searchParams.get("state")!;
  const evilRow = one<{ redirect_to: string | null }>("SELECT redirect_to FROM oauth_states WHERE state = ?", evilState);
  check("an off-site ?to is thrown away", evilRow?.redirect_to === null);
  // Browsers read "/\evil.example" and "/<tab>/evil.example" as "//evil.example": also off-site.
  for (const [what, to] of [["a backslash", "/\\evil.example"], ["a tab", "/\t/evil.example"]] as const) {
    const r = await fetch(`${base}/auth/x/login?to=${encodeURIComponent(to)}`, { redirect: "manual" });
    const st = new URL(r.headers.get("location")!).searchParams.get("state")!;
    const row = one<{ redirect_to: string | null }>("SELECT redirect_to FROM oauth_states WHERE state = ?", st);
    check(`a ?to that turns off-site through ${what} is thrown away`, row?.redirect_to === null, String(row?.redirect_to));
  }
  // An invite link survives the round trip, so a friend who signs in lands back on the table.
  const inv = await fetch(`${base}/auth/x/login?to=${encodeURIComponent("/play/join/abcdefgh23")}`, { redirect: "manual" });
  const invState = new URL(inv.headers.get("location")!).searchParams.get("state")!;
  check(
    "an invite path is kept for after the login",
    one<{ redirect_to: string | null }>("SELECT redirect_to FROM oauth_states WHERE state = ?", invState)?.redirect_to === "/play/join/abcdefgh23",
  );

  // ── Step 2: the callback ─────────────────────────────────────────────────
  const forged = await fetch(`${base}/auth/x/callback?state=made-up&code=whatever`, { redirect: "manual" });
  check("a state we never issued is refused", forged.status === 400, `status ${forged.status}`);

  const cancelled = await fetch(`${base}/auth/x/callback?error=access_denied&state=${state}`, { redirect: "manual" });
  check("pressing Cancel on X gives a readable page", cancelled.status === 400 && (await cancelled.text()).includes("didn't approve"));

  // A callback opened in a browser that didn't start the login: someone else's link (login CSRF).
  const csrf = await fetch(`${base}/auth/x/callback?state=${encodeURIComponent(state)}&code=test-auth-code`, { redirect: "manual" });
  check("a callback without this browser's state cookie is refused", csrf.status === 400 && !(csrf.headers.get("set-cookie") ?? "").includes("howl_session="), `status ${csrf.status}`);

  const cb = await fetch(`${base}/auth/x/callback?state=${encodeURIComponent(state)}&code=test-auth-code`, { redirect: "manual", headers: { cookie: stateCookie } });
  check("the callback redirects on success", cb.status === 302, `status ${cb.status}`);
  check("and to the ?to we asked for", cb.headers.get("location") === "/tables/3", cb.headers.get("location") ?? "");

  // What the stub saw is what X would have seen.
  check("the exchange used grant_type=authorization_code", seen.grantType === "authorization_code");
  check("it sent the code X gave us", seen.code === "test-auth-code");
  check("it sent the verifier, not the challenge", seen.verifier === stored?.code_verifier);
  check("it repeated the same redirect_uri", seen.redirectUri === `${base}/auth/x/callback`);
  check("it authenticated as a confidential client", (seen.basic ?? "").startsWith("Basic "));
  const decoded = Buffer.from((seen.basic ?? "Basic ").slice(6), "base64").toString("utf8");
  check("the Basic header is id:secret", decoded.includes(":") && decoded.split(":").length === 2);
  check("the body was form-encoded", (seen.contentType ?? "").startsWith("application/x-www-form-urlencoded"));
  check("users/me used the bearer token", seen.bearer === "Bearer stub-access-token");
  check("users/me asked for the profile fields", (seen.meFields ?? "").includes("profile_image_url"));

  const setCookieHeader = cb.headers.get("set-cookie") ?? "";
  check("it set a session cookie", setCookieHeader.startsWith("howl_session="), setCookieHeader.split(";")[0]);
  check("the cookie is HttpOnly", /HttpOnly/i.test(setCookieHeader));
  check("the cookie is SameSite=Lax", /SameSite=Lax/i.test(setCookieHeader));
  const cookie = setCookieHeader.split(";")[0]!;

  // Replaying the same callback must fail: the state was consumed.
  const replay = await fetch(`${base}/auth/x/callback?state=${encodeURIComponent(state)}&code=test-auth-code`, { redirect: "manual", headers: { cookie: stateCookie } });
  check("a replayed callback is refused", replay.status === 400, `status ${replay.status}`);

  // ── The session ──────────────────────────────────────────────────────────
  const me = await fetch(`${base}/auth/me`, { headers: { cookie } });
  const meJson = (await me.json()) as { loggedIn: boolean; account?: { handle: string; xIdHash: string; avatarUrl: string } };
  check("/auth/me knows who we are", meJson.loggedIn === true && meJson.account?.handle === "howl_test", meJson.account?.handle ?? "");
  check("it carries the x id hash the seat pass needs", /^0x[0-9a-f]{64}$/.test(meJson.account?.xIdHash ?? ""), meJson.account?.xIdHash ?? "");
  check("the avatar was upgraded past the 48px default", meJson.account?.avatarUrl.includes("_400x400.") === true, meJson.account?.avatarUrl ?? "");

  const anon = await fetch(`${base}/auth/me`);
  check("without a cookie it answers 200 and loggedIn:false", anon.status === 200 && (await anon.json() as { loggedIn: boolean }).loggedIn === false);

  // A guessed or tampered cookie must not work. Flip the last character of the secret.
  const tampered = cookie.slice(0, -1) + (cookie.endsWith("A") ? "B" : "A");
  const forgedMe = await fetch(`${base}/auth/me`, { headers: { cookie: tampered } });
  check("a tampered cookie logs nobody in", (await forgedMe.json() as { loggedIn: boolean }).loggedIn === false);

  // The database must hold a hash, never the cookie's secret.
  const secretPart = cookie.split(".").slice(1).join(".");
  const row = one<{ secret_hash: string }>("SELECT secret_hash FROM sessions LIMIT 1");
  check("only a hash of the cookie is stored", !!row && row.secret_hash !== secretPart && /^[0-9a-f]{64}$/.test(row.secret_hash));
  const acct = one<{ x_id: string; handle: string; x_id_hash: string }>("SELECT x_id, handle, x_id_hash FROM accounts");
  check("the account row was written once", acct?.x_id === FAKE_USER.id && acct?.handle === "howl_test");
  check("the one-seat-per-account rule has its hash", /^0x[0-9a-f]{64}$/.test(acct?.x_id_hash ?? ""));

  const needsLogin = await fetch(`${base}/auth/sessions`);
  check("a route that needs a login answers 401", needsLogin.status === 401 && (await needsLogin.json() as { error: string }).error === "not_logged_in");

  const mySessions = await fetch(`${base}/auth/sessions`, { headers: { cookie } });
  const sessJson = (await mySessions.json()) as { current: string; sessions: { id: string }[] };
  check("a player can list their own sessions", mySessions.status === 200 && sessJson.sessions.length === 1 && sessJson.sessions[0]!.id === sessJson.current);

  // Logging in a second time must reuse the account, not duplicate it. This login carries no
  // `?to`, which is the path a player takes when they click Log in from the home page.
  const second = await fetch(`${base}/auth/x/login`, { redirect: "manual" });
  const state2 = new URL(second.headers.get("location")!).searchParams.get("state")!;
  const cb2 = await fetch(`${base}/auth/x/callback?state=${encodeURIComponent(state2)}&code=second-code`, { redirect: "manual", headers: { cookie: (second.headers.get("set-cookie") ?? "").split(";")[0]! } });
  // Found live on the first real login: this once redirected to HOWL_WEB_ORIGIN, a different
  // origin with nothing listening, so the player landed on a refused connection holding a cookie.
  // The game is now served from this same origin (web.ts), so with no `?to` the callback sends
  // the player to /play: a path on this server, never a full URL that could point elsewhere.
  check("a login with no ?to lands in the game on this origin", cb2.status === 302 && cb2.headers.get("location") === "/play", `${cb2.status} ${cb2.headers.get("location")}`);
  const cookie2 = (cb2.headers.get("set-cookie") ?? "").split(";")[0]!;
  const me2 = (await (await fetch(`${base}/auth/me`, { headers: { cookie: cookie2 } })).json()) as { loggedIn: boolean; account?: { handle: string } };
  check("and the cookie it carries says who you are", me2.loggedIn && me2.account?.handle === "howl_test", me2.account?.handle ?? "");

  // An X display name is whatever its owner typed, so it is untrusted input on our own origin.
  // The server renders no page with it any more: it leaves only as JSON, which the game puts on
  // screen as text. So it must come back verbatim, typed as data, with sniffing switched off.
  const hostileName = `<script>alert(1)</script>`;
  FAKE_USER.name = hostileName;
  const third = await fetch(`${base}/auth/x/login`, { redirect: "manual" });
  const state3 = new URL(third.headers.get("location")!).searchParams.get("state")!;
  const cb3 = await fetch(`${base}/auth/x/callback?state=${encodeURIComponent(state3)}&code=third-code`, { redirect: "manual", headers: { cookie: (third.headers.get("set-cookie") ?? "").split(";")[0]! } });
  const cb3Body = await cb3.text();
  const cookie3 = (cb3.headers.get("set-cookie") ?? "").split(";")[0]!;
  const me3 = await fetch(`${base}/auth/me`, { headers: { cookie: cookie3 } });
  const me3Json = (await me3.json()) as { account?: { name?: string } };
  check(
    "a display name can't inject script",
    !cb3Body.includes(hostileName) &&
      me3Json.account?.name === hostileName &&
      (me3.headers.get("content-type") ?? "").startsWith("application/json") &&
      me3.headers.get("x-content-type-options") === "nosniff",
    `${me3.headers.get("content-type")} nosniff=${me3.headers.get("x-content-type-options")}`,
  );
  FAKE_USER.name = "Howl Test";
  const accounts = one<{ n: number }>("SELECT COUNT(*) AS n FROM accounts")?.n ?? 0;
  const sessionCount = one<{ n: number }>("SELECT COUNT(*) AS n FROM sessions")?.n ?? 0;
  check("every login reuses the one account", Number(accounts) === 1, `accounts ${accounts}`);
  check("but each opens its own session", Number(sessionCount) === 3, `sessions ${sessionCount}`);

  // ── Logout ───────────────────────────────────────────────────────────────
  const out = await fetch(`${base}/auth/logout`, { method: "POST", headers: { cookie } });
  check("logout answers", out.status === 200);
  check("it clears the cookie", /howl_session=;/.test(out.headers.get("set-cookie") ?? ""));
  const after = await fetch(`${base}/auth/me`, { headers: { cookie } });
  check("the old cookie no longer works", (await after.json() as { loggedIn: boolean }).loggedIn === false);
  // Logging out of one browser must not sign the player out everywhere else.
  check("and the other sessions survived", Number(one<{ n: number }>("SELECT COUNT(*) AS n FROM sessions")?.n ?? 0) === 2);

  await new Promise<void>((r) => howl.close(() => r()));
  closeDb();
  await stopStub();

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exitCode = failed ? 1 : 0;
}

await main();

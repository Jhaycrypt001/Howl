// X login: OAuth 2.0 Authorization Code Flow with PKCE, as a confidential client.
//
// Everything here follows X's own documentation (docs.x.com, read Nov 25 2026):
//   * the authorization code is valid for THIRTY SECONDS, so the callback does the exchange
//     immediately and never queues it;
//   * a confidential client authenticates at the token endpoint with
//     `Authorization: Basic base64(client_id:client_secret)`, not with client_id in the body;
//   * the body is form-encoded: code, grant_type, redirect_uri, code_verifier;
//   * without the `offline.access` scope an access token lasts only two hours.
//
// Howl asks for the smallest scope that identifies a player: users.read (to read the handle),
// tweet.read (X requires it alongside users.read for /2/users/me) and offline.access.
//
// Why log in with X at all: a verified table seats each X account once, which is what stops one
// person taking five seats and paying themselves. The account id is all Howl keeps; we never post,
// never read anyone's timeline, and never store an X token longer than the login needs.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { keccak256, toHex } from "viem";
import { config, secret } from "../config.ts";
import { all, now, one, run, tx } from "../db.ts";
import { HttpError } from "../http.ts";
import { log } from "../log.ts";

const logx = log.child("auth:x");

/** X's endpoints. Overridable only so a test can point them at a local stub. */
export const X_AUTHORIZE_URL = process.env.X_AUTHORIZE_URL?.trim() || "https://x.com/i/oauth2/authorize";
export const X_TOKEN_URL = process.env.X_TOKEN_URL?.trim() || "https://api.x.com/2/oauth2/token";
export const X_ME_URL = process.env.X_ME_URL?.trim() || "https://api.x.com/2/users/me";

/** The least X will let us have while still identifying the player. */
export const X_SCOPES = ["users.read", "tweet.read", "offline.access"] as const;

/** Where X sends the player back. Must match a Callback URI in the app's settings exactly. */
export const redirectUri = (): string => `${config.publicUrl}/auth/x/callback`;

/** A session cookie lasts 30 days; the browser gets a fresh one each time it logs in. */
export const SESSION_TTL_SECS = 30 * 24 * 60 * 60;
const SESSION_COOKIE = "howl_session";

export { SESSION_COOKIE };

// ── PKCE ────────────────────────────────────────────────────────────────────

/** base64url with no padding, which is what PKCE and X both expect. */
const b64url = (b: Buffer): string => b.toString("base64url");

/** A fresh verifier and its S256 challenge. The verifier never leaves the server. */
export function pkce(): { verifier: string; challenge: string } {
  const verifier = b64url(randomBytes(32));
  const challenge = b64url(createHash("sha256").update(verifier).digest());
  return { verifier, challenge };
}

// ── Step 1: send the player to X ────────────────────────────────────────────

export interface Started {
  url: string;
  state: string;
}

/**
 * Begins a login. The state and verifier are stored server-side, so a forged callback with
 * someone else's code cannot complete: without our state row there is no verifier to send.
 */
export function begin(redirectTo?: string): Started {
  const { verifier, challenge } = pkce();
  const state = b64url(randomBytes(24));
  run(
    "INSERT INTO oauth_states (state, code_verifier, redirect_to, created_at) VALUES (?,?,?,?)",
    state,
    verifier,
    redirectTo ?? null,
    now(),
  );
  const url = new URL(X_AUTHORIZE_URL);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", secret.xClientId());
  url.searchParams.set("redirect_uri", redirectUri());
  url.searchParams.set("scope", X_SCOPES.join(" "));
  url.searchParams.set("state", state);
  url.searchParams.set("code_challenge", challenge);
  url.searchParams.set("code_challenge_method", "S256");
  logx.info("login started");
  return { url: url.toString(), state };
}

// ── Step 2: the callback ────────────────────────────────────────────────────

interface TokenResponse {
  access_token?: string;
  refresh_token?: string;
  token_type?: string;
  expires_in?: number;
  scope?: string;
  error?: string;
  error_description?: string;
}

/** X's docs don't publish the token response's shape, so read it defensively. */
async function exchange(code: string, verifier: string): Promise<string> {
  const basic = Buffer.from(`${secret.xClientId()}:${secret.xClientSecret()}`).toString("base64");
  const body = new URLSearchParams({
    code,
    grant_type: "authorization_code",
    redirect_uri: redirectUri(),
    code_verifier: verifier,
  });
  const res = await fetch(X_TOKEN_URL, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      authorization: `Basic ${basic}`,
    },
    body,
    signal: AbortSignal.timeout(15_000),
  });
  const text = await res.text();
  let parsed: TokenResponse = {};
  try {
    parsed = JSON.parse(text) as TokenResponse;
  } catch {
    // Not JSON: X is returning an HTML error page, usually a bad redirect_uri or client id.
    logx.error("the token endpoint did not return JSON", { status: res.status });
    throw new HttpError(502, "X returned something we couldn't read. Try logging in again.", "x_token_unreadable");
  }
  if (!res.ok || !parsed.access_token) {
    // error_description can name a misconfiguration, so it is worth logging -- it is X's own
    // text about our app's settings, never a secret.
    logx.error("the token exchange failed", { status: res.status, error: parsed.error, description: parsed.error_description });
    const hint =
      parsed.error === "invalid_request"
        ? " The callback URI in the X app settings must match exactly."
        : "";
    throw new HttpError(502, `X refused the login.${hint}`, "x_token_refused");
  }
  return parsed.access_token;
}

export interface XUser {
  id: string;
  username: string;
  name: string;
  avatarUrl: string | null;
}

/** Reads the signed-in player's own profile. The token is used once and then dropped. */
async function fetchMe(accessToken: string): Promise<XUser> {
  const url = new URL(X_ME_URL);
  url.searchParams.set("user.fields", "profile_image_url,username,name");
  const res = await fetch(url, {
    headers: { authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    logx.error("users/me failed", { status: res.status });
    throw new HttpError(502, "We couldn't read your X profile. Try logging in again.", "x_me_failed");
  }
  const json = (await res.json()) as { data?: { id?: string; username?: string; name?: string; profile_image_url?: string } };
  const d = json.data;
  if (!d?.id || !d.username) {
    throw new HttpError(502, "X didn't tell us who you are. Try logging in again.", "x_me_empty");
  }
  return {
    id: d.id,
    username: d.username,
    name: d.name ?? d.username,
    // X serves a "_normal" 48px avatar by default; ask for the 400px one instead.
    avatarUrl: d.profile_image_url ? d.profile_image_url.replace("_normal.", "_400x400.") : null,
  };
}

/** keccak256 of the X account id: what a seat pass carries on chain. Never the id itself. */
export const xIdHash = (xId: string): `0x${string}` => keccak256(toHex(xId));

export interface LoggedIn {
  cookie: string;
  account: XUser;
  redirectTo: string | null;
}

/**
 * Completes a login: checks the state, exchanges the code, reads the profile, and opens a session.
 * Throws an HttpError the caller can show the player.
 */
export async function complete(state: string, code: string): Promise<LoggedIn> {
  const row = one<{ code_verifier: string; redirect_to: string | null; created_at: number }>(
    "SELECT code_verifier, redirect_to, created_at FROM oauth_states WHERE state = ?",
    state,
  );
  // Delete it whatever happens next: a state is single-use, so a replayed callback is refused.
  run("DELETE FROM oauth_states WHERE state = ?", state);
  if (!row) throw new HttpError(400, "That login link has already been used or has expired. Start again.", "bad_state");
  if (now() - row.created_at > 600) throw new HttpError(400, "That login took too long. Start again.", "state_expired");

  const token = await exchange(code, row.code_verifier);
  const me = await fetchMe(token);
  const cookie = openSession(me);
  logx.info("logged in", { handle: me.username, xId: me.id });
  return { cookie, account: me, redirectTo: row.redirect_to };
}

// ── Sessions ────────────────────────────────────────────────────────────────

/** The cookie is "<id>.<secret>". Only the secret's hash is stored, so a stolen database
 *  cannot be turned into a working cookie. */
function openSession(me: XUser): string {
  const id = b64url(randomBytes(16));
  const sessionSecret = b64url(randomBytes(32));
  const t = now();
  tx(() => {
    run(
      `INSERT INTO accounts (x_id, x_id_hash, handle, name, avatar_url, created_at, last_seen)
       VALUES (?,?,?,?,?,?,?)
       ON CONFLICT(x_id) DO UPDATE SET handle = excluded.handle, name = excluded.name,
         avatar_url = excluded.avatar_url, last_seen = excluded.last_seen`,
      me.id,
      xIdHash(me.id),
      me.username,
      me.name,
      me.avatarUrl,
      t,
      t,
    );
    run(
      "INSERT INTO sessions (id, x_id, secret_hash, created_at, expires_at, last_seen) VALUES (?,?,?,?,?,?)",
      id,
      me.id,
      sha256(sessionSecret),
      t,
      t + SESSION_TTL_SECS,
      t,
    );
  });
  return `${id}.${sessionSecret}`;
}

const sha256 = (s: string): string => createHash("sha256").update(s).digest("hex");

export interface Session {
  id: string;
  xId: string;
  handle: string;
  name: string;
  avatarUrl: string | null;
  xIdHash: string;
}

/** Reads a cookie back into a session, or null. Comparison is constant-time. */
export function sessionFromCookie(cookie: string | undefined): Session | null {
  if (!cookie) return null;
  const dot = cookie.indexOf(".");
  if (dot < 1) return null;
  const id = cookie.slice(0, dot);
  const given = cookie.slice(dot + 1);
  const row = one<{
    secret_hash: string;
    x_id: string;
    expires_at: number;
    handle: string;
    name: string;
    avatar_url: string | null;
    x_id_hash: string;
    banned: number;
  }>(
    `SELECT s.secret_hash, s.x_id, s.expires_at, a.handle, a.name, a.avatar_url, a.x_id_hash, a.banned
       FROM sessions s JOIN accounts a ON a.x_id = s.x_id
      WHERE s.id = ?`,
    id,
  );
  if (!row) return null;
  if (row.expires_at < now()) {
    run("DELETE FROM sessions WHERE id = ?", id);
    return null;
  }
  const want = Buffer.from(row.secret_hash, "hex");
  const have = Buffer.from(sha256(given), "hex");
  if (want.length !== have.length || !timingSafeEqual(want, have)) {
    logx.warn("a session cookie had the wrong secret", { session: id });
    return null;
  }
  if (row.banned) throw new HttpError(403, "This account can't play on Howl.", "banned");
  return {
    id,
    xId: row.x_id,
    handle: row.handle,
    name: row.name,
    avatarUrl: row.avatar_url,
    xIdHash: row.x_id_hash,
  };
}

/** Pushes a session's expiry out, at most once a day, so an active player stays logged in. */
export function touch(session: Session): void {
  const t = now();
  run("UPDATE sessions SET last_seen = ?, expires_at = ? WHERE id = ? AND last_seen < ?", t, t + SESSION_TTL_SECS, session.id, t - 86_400);
}

export function logout(sessionId: string): void {
  run("DELETE FROM sessions WHERE id = ?", sessionId);
}

/** Every browser logged in as one account. The player can end them all from their own page. */
export function sessionsOf(xId: string): { id: string; created_at: number; last_seen: number }[] {
  return all("SELECT id, created_at, last_seen FROM sessions WHERE x_id = ? ORDER BY last_seen DESC", xId);
}

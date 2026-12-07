// The login routes, and the middleware that puts a session on every request that carries a cookie.
//
// The browser never handles an X token: it clicks /auth/x/login, X sends it back to
// /auth/x/callback, and from then on it holds nothing but Howl's own HttpOnly cookie.
import { clearCookie, cookies, HttpError, Raw, Redirect, Router, setCookie, type Ctx } from "../http.ts";
import { log } from "../log.ts";
import {
  begin,
  complete,
  logout,
  SESSION_COOKIE,
  SESSION_TTL_SECS,
  sessionFromCookie,
  sessionsOf,
  touch,
  type Session,
} from "./x.ts";

const loga = log.child("auth");

/** Where a login may send the browser afterwards: our own pages only, never an absolute URL. */
function safeRedirect(raw: string | null): string | undefined {
  if (!raw) return undefined;
  // An open redirect is how a phishing page borrows our domain. Only a site-relative path passes,
  // and "//evil.com" is not one even though it starts with a slash. Nor is "/\evil.com", or a
  // tab or newline after the slash: browsers read a backslash as a slash and drop those characters,
  // so both turn into "//evil.com" by the time the Location header is followed.
  if (!raw.startsWith("/") || raw.startsWith("//") || /[\\\u0000-\u0020\u007f]/.test(raw)) return undefined;
  return raw;
}

/**
 * Reads the cookie onto every request. It never refuses one: a route that needs a login calls
 * `requireSession` itself, so public pages keep working for a visitor who isn't logged in.
 */
export function sessionMiddleware(ctx: Ctx): undefined {
  const cookie = cookies(ctx.req)[SESSION_COOKIE];
  const session = sessionFromCookie(cookie);
  if (session) {
    sessions.set(ctx, session);
    ctx.session = { id: session.id, xId: session.xId, handle: session.handle };
    touch(session);
  }
  return undefined;
}

// Ctx carries only the three fields the router knows about, so the full session (with the X id
// hash the seat pass needs) is kept beside it. A WeakMap means a finished request drops it.
const sessions = new WeakMap<Ctx, Session>();

/** The logged-in player, or a 401 the browser can act on by showing the login button. */
export function requireSession(ctx: Ctx): Session {
  const s = sessions.get(ctx);
  if (!s) throw new HttpError(401, "Log in with X first.", "not_logged_in");
  return s;
}

/** The logged-in player, or null. */
export function maybeSession(ctx: Ctx): Session | null {
  return sessions.get(ctx) ?? null;
}

function publicSession(s: Session) {
  return {
    xId: s.xId,
    xIdHash: s.xIdHash,
    handle: s.handle,
    name: s.name,
    avatarUrl: s.avatarUrl,
  };
}

/**
 * Escapes text before it goes into one of the pages below. A failure message can carry words that
 * came back from X, which is untrusted input; dropping it into HTML raw would put whatever it held
 * on Howl's own origin, next to the session cookie.
 */
function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

/** A plain page for a login that didn't finish, because the player arrives here in a browser. A
 *  login that did finish never sees one: it goes straight back into the game. Howl's own colours. */
function page(title: string, body: string, status = 200): Raw {
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title} — Howl</title>
<style>
  :root { color-scheme: dark }
  body { margin:0; min-height:100vh; display:grid; place-items:center;
         background:#0c0d10; color:#efe8d8;
         font:16px/1.6 ui-sans-serif,system-ui,-apple-system,Segoe UI,sans-serif }
  main { max-width:30rem; padding:2rem; text-align:center }
  h1 { font-size:1.4rem; margin:0 0 .5rem }
  p { margin:0 0 1.25rem; color:#9a948a }
  a { color:#f2b443 }
</style></head>
<body><main><h1>${title}</h1>${body}</main></body></html>`;
  return new Raw(html, "text/html; charset=utf-8", status);
}

/** Holds the OAuth state between /auth/x/login and the callback. Lax, so X's redirect back carries it. */
const STATE_COOKIE = "howl_oauth";

export function authRoutes(r: Router): void {
  // Step 1. Sends the player to X. `?to=/tables/3` comes back after the login.
  r.get("/auth/x/login", (ctx) => {
    const to = safeRedirect(ctx.url.searchParams.get("to"));
    const { url, state } = begin(to);
    // The state is also pinned to this browser. Without it, someone could finish a login with
    // THEIR X account and send you the callback link, and you'd be playing as them (login CSRF).
    setCookie(ctx.res, STATE_COOKIE, state, 600);
    return new Redirect(url);
  });

  // Step 2. X sends the player back here with ?state and ?code -- or with ?error if they
  // pressed Cancel on X's screen.
  r.get("/auth/x/callback", async (ctx) => {
    const q = ctx.url.searchParams;
    const denied = q.get("error");
    if (denied) {
      loga.warn("the player did not approve the login", { error: denied });
      return page(
        "Login cancelled",
        `<p>You didn't approve Howl on X, so you're not logged in.</p><p><a href="/auth/x/login?to=%2Fplay">Try again</a> · <a href="/play">Back to the game</a></p>`,
        400,
      );
    }
    const state = q.get("state");
    const code = q.get("code");
    if (!state || !code) {
      return page("That link is incomplete", `<p>X didn't send a login code.</p><p><a href="/auth/x/login?to=%2Fplay">Try again</a> · <a href="/play">Back to the game</a></p>`, 400);
    }
    if (cookies(ctx.req)[STATE_COOKIE] !== state) {
      loga.warn("callback state isn't this browser's", { has: Boolean(cookies(ctx.req)[STATE_COOKIE]) });
      return page("Login failed", `<p>That login was started in a different browser, or it expired. Start again here.</p><p><a href="/auth/x/login?to=%2Fplay">Try again</a> · <a href="/play">Back to the game</a></p>`, 400);
    }
    try {
      const { cookie, redirectTo } = await complete(state, code);
      setCookie(ctx.res, SESSION_COOKIE, cookie, SESSION_TTL_SECS);
      clearCookie(ctx.res, STATE_COOKIE);
      // Only ever to a path on this server, never to another origin. The web app is served from
      // this same origin (web.ts), so "/play" is the game; `?to=` was checked by safeRedirect.
      return new Redirect(redirectTo ?? "/play");
    } catch (e) {
      const message = e instanceof HttpError ? e.message : "Something went wrong on our side.";
      const status = e instanceof HttpError ? e.status : 500;
      if (!(e instanceof HttpError)) loga.error("the callback failed", { err: e instanceof Error ? e.stack : String(e) });
      return page("Login failed", `<p>${esc(message)}</p><p><a href="/auth/x/login?to=%2Fplay">Try again</a> · <a href="/play">Back to the game</a></p>`, status);
    }
  });

  // Who the browser is. 200 with `loggedIn:false` rather than a 401, so the web app can ask
  // this on every page load without treating it as an error.
  r.get("/auth/me", (ctx) => {
    const s = maybeSession(ctx);
    return s ? { loggedIn: true, account: publicSession(s) } : { loggedIn: false };
  });

  // Every browser signed in as this account, so a player can see a session they don't recognise.
  r.get("/auth/sessions", (ctx) => {
    const s = requireSession(ctx);
    return { current: s.id, sessions: sessionsOf(s.xId) };
  });

  // Ends this browser's session. POST, so a link in someone else's page can't log you out.
  r.post("/auth/logout", (ctx) => {
    const s = maybeSession(ctx);
    if (s) logout(s.id);
    clearCookie(ctx.res, SESSION_COOKIE);
    return { loggedIn: false };
  });
}

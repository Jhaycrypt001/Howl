// The web app, served from the API's own origin.
//
// Why the server serves the page at all: the X login ends on THIS origin (the callback URI
// registered with X is <publicUrl>/auth/x/callback), and a finished login must only ever redirect
// to a path on the same origin. So the app has to live here too, or "Sign in with X" would drop
// the player on a bare server page instead of back in the game.
//
//   HOWL_WEB=dist  -- the production build in web/dist, with index.html for every app path
//   HOWL_WEB=vite  -- development: everything is passed through to the Vite dev server at
//                     HOWL_WEB_ORIGIN, so hot reload keeps working (Vite's HMR socket connects to
//                     Vite directly; see web/vite.config.ts)
//
// Only GET and HEAD for paths that are not the API's own ever reach this file, so an unknown API
// path still answers with a JSON 404 rather than the app's index.html. And only the app's real
// places get index.html: "/" and "/play/...". A made-up path is a 404, never the landing page
// pretending the address worked.
import { createReadStream, existsSync, readFileSync, statSync } from "node:fs";
import { request, type IncomingMessage, type ServerResponse } from "node:http";
import { extname, join, normalize, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { config } from "./config.ts";
import { log } from "./log.ts";
import { cardOf, headline, money } from "./cards/index.ts";
import { STAKE } from "@howl/shared/rules.ts";

const logw = log.child("web");

/** Paths that belong to the API. Anything under these is never the app. */
const API = ["/auth", "/tables", "/join", "/faucet", "/mutes", "/reports", "/health", "/config", "/ws", "/cards", "/bots", "/leaderboard"];

export const isApiPath = (path: string): boolean =>
  API.some((p) => path === p || path.startsWith(`${p}/`));

/** The places in the app a person can be: the site, and the game under /play. Keep in step with
 *  web/src/App.tsx (inGame) and web/src/game/nav.ts. */
export const isAppPage = (path: string): boolean =>
  path === "/" || path === "/play" || path.startsWith("/play/") || path === "/proof" || path === "/proof/";

/** Bytes the app is made of: anything with an extension, and in development Vite's own modules,
 *  which live under "/@" (/@vite/client, /@react-refresh, /@id/..., /@fs/...). */
const isAppFile = (path: string): boolean => extname(path) !== "" || (config.web === "vite" && path.startsWith("/@"));

const DIST = fileURLToPath(new URL("../../web/dist/", import.meta.url));
/** The build folder with exactly one trailing separator, for the containment check. */
const ROOT = DIST.endsWith(sep) ? DIST : DIST + sep;

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".wasm": "application/wasm",
  ".txt": "text/plain; charset=utf-8",
};

/** Headers every page of the app carries. Nothing here is specific to one route. */
const BASE_HEADERS: Record<string, string> = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "strict-origin-when-cross-origin",
  // No other site may frame the game: the wallet buttons and Join must never sit under a decoy.
  "x-frame-options": "DENY",
  "content-security-policy": "frame-ancestors 'none'",
  ...(config.publicUrl.startsWith("https://") ? { "strict-transport-security": "max-age=31536000" } : {}),
};

/** Answers a GET or HEAD for the app. Returns false when the path is not the app's to answer. */
export function serveWeb(req: IncomingMessage, res: ServerResponse, url: URL): boolean {
  if (req.method !== "GET" && req.method !== "HEAD") return false;
  if (isApiPath(url.pathname)) return false;
  if (!isAppPage(url.pathname) && !isAppFile(url.pathname)) {
    // Nobody's page. A browser gets a page that says so; anything else gets the router's JSON 404.
    if (!(req.headers.accept ?? "").includes("text/html")) return false;
    notFoundPage(req, res);
    return true;
  }
  if (config.web === "vite") proxyToVite(req, res);
  else serveDist(req, res, url);
  return true;
}

function notFoundPage(req: IncomingMessage, res: ServerResponse): void {
  res.writeHead(404, { ...BASE_HEADERS, "content-type": "text/html; charset=utf-8", "cache-control": "no-cache" });
  if (req.method === "HEAD") {
    res.end();
    return;
  }
  res.end(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Not found — Howl</title>
<body style="margin:0;min-height:100vh;display:grid;place-items:center;background:#0c0d10;color:#efe8d8;font:16px/1.6 system-ui,sans-serif">
<main style="max-width:30rem;padding:2rem;text-align:center"><h1 style="font-size:1.4rem;margin:0 0 .5rem">Nothing lives here</h1>
<p style="color:#9a948a;margin:0 0 1.25rem">This address isn't part of Howl.</p>
<p><a href="/play" style="color:#f2b443">Go to the game</a> · <a href="/" style="color:#f2b443">The Howl site</a></p></main></body></html>`);
}

/* --- production: web/dist ---------------------------------------------------------------- */

function serveDist(req: IncomingMessage, res: ServerResponse, url: URL): void {
  let rel: string;
  try {
    rel = decodeURIComponent(url.pathname);
  } catch {
    res.writeHead(400, { "content-type": "text/plain; charset=utf-8" }).end("Bad path.");
    return;
  }
  // normalize() folds "..", and the prefix check after it refuses anything that still escapes
  // the build folder. Both are needed: a path like /assets/..%2f..%2f.env decodes to a traversal.
  const file = normalize(join(DIST, rel));
  if (!file.startsWith(ROOT)) {
    res.writeHead(403, { "content-type": "text/plain; charset=utf-8" }).end("Forbidden.");
    return;
  }

  const ext = extname(file).toLowerCase();
  const isFile = existsSync(file) && statSync(file).isFile();
  if (isFile) {
    // Vite fingerprints everything under /assets, so those bytes never change under one name.
    const immutable = url.pathname.startsWith("/assets/");
    send(req, res, file, TYPES[ext] ?? "application/octet-stream", immutable);
    return;
  }
  // A missing file with an extension is a real 404 (a stale asset link). A path without one is a
  // place in the app, which is index.html's to draw.
  if (ext) {
    res.writeHead(404, { "content-type": "text/plain; charset=utf-8" }).end("Not found.");
    return;
  }
  const index = join(DIST, "index.html");
  if (!existsSync(index)) {
    res.writeHead(503, { "content-type": "text/plain; charset=utf-8" })
      .end("The web app has not been built. Run: npm run build:web");
    return;
  }
  const html = withMeta(index, url);
  res.writeHead(200, {
    ...BASE_HEADERS,
    "content-type": TYPES[".html"]!,
    "content-length": String(Buffer.byteLength(html)),
    "cache-control": "no-cache",
  });
  res.end(req.method === "HEAD" ? undefined : html);
}

/* --- link previews ------------------------------------------------------------------------ */

// What X, Discord and the rest show when someone posts a Howl link. Their crawlers don't run the
// app, so the tags have to be in the HTML the server sends, with absolute URLs. A table link with
// ?card=<seat> unfurls into that seat's Moon Card (cards/index.ts); every other page gets the village.

let indexCache: { mtime: number; html: string } | null = null;

function indexHtml(file: string): string {
  const mtime = statSync(file).mtimeMs;
  if (indexCache?.mtime !== mtime) indexCache = { mtime, html: readFileSync(file, "utf8") };
  return indexCache.html;
}

const attr = (v: string): string => v.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function withMeta(file: string, url: URL): string {
  const base = config.publicUrl.replace(/\/+$/, "");
  let title = "Howl";
  let description = "Fifteen seats. Two wolves. Nobody can see the cards — not even the house.";
  let image = `${base}/art/scene/village.webp`;
  let size: [number, number] | null = null;
  const table = /^\/play\/table\/([1-9]\d{0,8})$/.exec(url.pathname);
  const seat = url.searchParams.get("card");
  if (table && seat && /^([1-9]|1[0-5])$/.test(seat)) {
    const c = cardOf(Number(table[1]), Number(seat) - 1);
    if (c) {
      const d = c.take - STAKE;
      title = `${headline(c)} · Howl table #${c.table}`;
      description = `${c.wolf ? "Wolf" : "Villager"} · ${d > 0n ? "+" : ""}${money(d)} cUSDT. Every card and accusation stayed encrypted on Zama FHEVM until the reveal.`;
      image = `${base}/cards/${c.table}/${c.seat + 1}.png`;
      size = [1200, 630];
    }
  }
  const page = `${base}${url.pathname}${url.search}`;
  const tags = [
    `<meta property="og:title" content="${attr(title)}" />`,
    `<meta property="og:description" content="${attr(description)}" />`,
    `<meta property="og:image" content="${attr(image)}" />`,
    ...(size ? [`<meta property="og:image:width" content="${size[0]}" />`, `<meta property="og:image:height" content="${size[1]}" />`] : []),
    `<meta property="og:url" content="${attr(page)}" />`,
    `<meta property="og:type" content="website" />`,
    `<meta property="og:site_name" content="Howl" />`,
    `<meta name="twitter:card" content="summary_large_image" />`,
    `<meta name="twitter:title" content="${attr(title)}" />`,
    `<meta name="twitter:description" content="${attr(description)}" />`,
    `<meta name="twitter:image" content="${attr(image)}" />`,
  ].join("\n    ");
  return indexHtml(file)
    .replace(/[ \t]*<meta (?:property="og:|name="twitter:)[^>]*>\r?\n?/g, "")
    .replace("</head>", () => `    ${tags}\n  </head>`); // a function, so a "$&" in a title stays text
}

function send(req: IncomingMessage, res: ServerResponse, file: string, type: string, immutable: boolean): void {
  res.writeHead(200, {
    ...BASE_HEADERS,
    "content-type": type,
    "content-length": String(statSync(file).size),
    // index.html must always be re-checked, or a deploy leaves players on the old bundle names.
    "cache-control": immutable ? "public, max-age=31536000, immutable" : "no-cache",
  });
  if (req.method === "HEAD") {
    res.end();
    return;
  }
  createReadStream(file).pipe(res);
}

/* --- development: pass through to Vite ---------------------------------------------------- */

// Only GET and HEAD come here (see serveWeb), so there is never a body to pass on, and a request
// can be sent again: Node keeps connections to Vite alive, and now and then reuses one Vite has just
// closed. That one is retried once, on a fresh connection, rather than handed to the page as a 502.
function proxyToVite(req: IncomingMessage, res: ServerResponse, retried = false): void {
  const target = new URL(config.webOrigin);
  const up = request(
    {
      host: target.hostname,
      port: target.port,
      method: req.method,
      path: req.url,
      headers: { ...req.headers, host: target.host },
      ...(retried ? { agent: false } : {}),
    },
    (r) => {
      res.writeHead(r.statusCode ?? 502, { ...BASE_HEADERS, ...r.headers });
      r.pipe(res);
    },
  );
  up.on("error", (e: NodeJS.ErrnoException) => {
    if (!retried && !res.headersSent && (e.code === "ECONNRESET" || e.code === "EPIPE")) {
      proxyToVite(req, res, true);
      return;
    }
    logw.warn("the Vite dev server did not answer", { target: config.webOrigin, err: e.message });
    if (res.headersSent) {
      res.destroy();
      return;
    }
    res.writeHead(502, { "content-type": "text/html; charset=utf-8" }).end(
      `<!doctype html><meta charset="utf-8"><title>Howl</title>
<body style="margin:0;min-height:100vh;display:grid;place-items:center;background:#0c0d10;color:#efe8d8;font:16px/1.6 system-ui,sans-serif">
<main style="max-width:32rem;padding:2rem;text-align:center"><h1 style="font-size:1.3rem">The web app isn't running</h1>
<p style="color:#a9a395">This server passes the page through to Vite at ${config.webOrigin} in development. Start it in another terminal with <code>npm run web</code>, then reload.</p></main>`,
    );
  });
  req.resume(); // drained, never read: an unread request leaves its connection hanging
  up.end();
}

/** One line for the start-up log, so it is obvious where the page is coming from. */
export function describeWeb(): string {
  if (config.web === "vite") return `the app is passed through to Vite at ${config.webOrigin}`;
  return existsSync(join(DIST, "index.html"))
    ? `the app is served from ${DIST}`
    : `the app is NOT built yet (${DIST} is empty): npm run build:web`;
}

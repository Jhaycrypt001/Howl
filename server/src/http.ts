// A small router over node:http. Howl's server has perhaps twenty routes; a framework would be
// more dependency than help, and the WebSocket upgrade wants the raw server anyway.
import type { IncomingMessage, ServerResponse } from "node:http";
import { config } from "./config.ts";
import { log } from "./log.ts";

const logh = log.child("http");

export interface Ctx {
  req: IncomingMessage;
  res: ServerResponse;
  url: URL;
  /** Path parameters captured from the route pattern, e.g. /tables/:id -> { id: "7" }. */
  params: Record<string, string>;
  /** The session, if the request carried a valid cookie. Filled by the auth middleware. */
  session?: { id: string; xId: string; handle: string };
}

export type Handler = (ctx: Ctx) => Promise<unknown> | unknown;

interface Route {
  method: string;
  parts: string[];
  handler: Handler;
}

// Node 24 runs these .ts files by stripping types, which forbids TypeScript parameter properties
// (`constructor(readonly x: number)`). Every field here is therefore declared and assigned longhand.

/** Thrown to answer with a status other than 200 and a machine-readable code. */
export class HttpError extends Error {
  readonly status: number;
  readonly code: string | undefined;

  constructor(status: number, message: string, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/** Returned by a handler to send the browser somewhere else. */
export class Redirect {
  readonly to: string;
  readonly status: number;

  constructor(to: string, status = 302) {
    this.to = to;
    this.status = status;
  }
}

/** Returned by a handler to send bytes that aren't a plain JSON 200. */
export class Raw {
  readonly body: string | Buffer;
  readonly contentType: string;
  readonly status: number;
  readonly headers: Record<string, string>;

  constructor(body: string | Buffer, contentType: string, status = 200, headers: Record<string, string> = {}) {
    this.body = body;
    this.contentType = contentType;
    this.status = status;
    this.headers = headers;
  }
}

/** Answers a request no route matched, or returns false to let it 404. The web app hangs here. */
export type Fallback = (req: IncomingMessage, res: ServerResponse, url: URL) => boolean;

export class Router {
  private routes: Route[] = [];
  private befores: Handler[] = [];
  private fallback: Fallback | null = null;

  /** What to try before a 404: the server serves the web app this way (see web.ts). */
  otherwise(f: Fallback): this {
    this.fallback = f;
    return this;
  }

  use(h: Handler): this {
    this.befores.push(h);
    return this;
  }

  add(method: string, pattern: string, handler: Handler): this {
    this.routes.push({ method, parts: pattern.split("/").filter(Boolean), handler });
    return this;
  }

  get(p: string, h: Handler): this {
    return this.add("GET", p, h);
  }
  post(p: string, h: Handler): this {
    return this.add("POST", p, h);
  }
  del(p: string, h: Handler): this {
    return this.add("DELETE", p, h);
  }

  /** How many routes are registered. Logged at start-up, so the count can't fall out of date. */
  count(): number {
    return this.routes.length;
  }

  private match(method: string, path: string): { route: Route; params: Record<string, string> } | null {
    const got = path.split("/").filter(Boolean);
    for (const route of this.routes) {
      if (route.method !== method) continue;
      if (route.parts.length !== got.length) continue;
      const params: Record<string, string> = {};
      let ok = true;
      for (let i = 0; i < route.parts.length; i++) {
        const want = route.parts[i]!;
        const have = got[i]!;
        if (want.startsWith(":")) {
          // A bad escape ("/tables/%E0") is the caller's mistake, not a 500: no match, so a 404.
          try {
            params[want.slice(1)] = decodeURIComponent(have);
          } catch {
            ok = false;
            break;
          }
        } else if (want !== have) {
          ok = false;
          break;
        }
      }
      if (ok) return { route, params };
    }
    return null;
  }

  async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const started = Date.now();
    const url = new URL(req.url ?? "/", config.publicUrl);
    cors(req, res);
    if (req.method === "OPTIONS") {
      res.writeHead(204).end();
      return;
    }
    const hit = this.match(req.method ?? "GET", url.pathname);
    // Not an API route: the web app may own it. Answered before the session middleware, because a
    // script or an image has no use for one, and in development there are hundreds per page.
    if (!hit && this.fallback?.(req, res, url)) return;
    const ctx: Ctx = { req, res, url, params: hit?.params ?? {} };
    try {
      if (!hit) throw new HttpError(404, `no route for ${req.method} ${url.pathname}`, "not_found");
      for (const b of this.befores) {
        const early = await b(ctx);
        if (early !== undefined) return finish(ctx, early, started);
      }
      return finish(ctx, await hit.route.handler(ctx), started);
    } catch (e) {
      const status = e instanceof HttpError ? e.status : 500;
      const code = e instanceof HttpError ? (e.code ?? "error") : "internal";
      const message = e instanceof HttpError ? e.message : "Something went wrong on our side.";
      if (status >= 500) logh.error(`${req.method} ${url.pathname}`, { err: e instanceof Error ? e.stack : String(e) });
      else logh.warn(`${req.method} ${url.pathname} -> ${status}`, { code, message });
      if (!req.readableEnded) req.resume(); // same drain as finish(): never leave a client hanging
      if (!res.headersSent) send(res, status, { error: code, message });
    }
  }
}

function finish(ctx: Ctx, out: unknown, started: number): void {
  const { req, res } = ctx;
  if (res.writableEnded) return;
  // A handler that never read the body (a 404, or a GET with a body attached) leaves bytes in the
  // socket. Node keeps the connection open waiting for them, so the client hangs on a reply that
  // has already been written. Throw the rest away before answering.
  if (!req.readableEnded) req.resume();
  if (out instanceof Redirect) {
    res.writeHead(out.status, { location: out.to }).end();
  } else if (out instanceof Raw) {
    res.writeHead(out.status, { "content-type": out.contentType, ...out.headers }).end(out.body);
  } else if (out === undefined || out === null) {
    res.writeHead(204).end();
  } else {
    send(res, 200, out);
  }
  logh.info(`${ctx.req.method} ${ctx.url.pathname} ${res.statusCode}`, { ms: Date.now() - started });
}

/** JSON, with bigints written as decimal strings so nothing throws on serialise. `nosniff` because
 *  some of it is text players typed (an X display name, a chat line): a browser must only ever
 *  read it as data, never guess it into a page. */
export function send(res: ServerResponse, status: number, body: unknown): void {
  const json = JSON.stringify(body, (_k, v) => (typeof v === "bigint" ? v.toString() : v));
  res
    .writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" })
    .end(json);
}

/** The page's own origin, plus the Vite dev server only off production or when named explicitly:
 *  a default dev origin left trusted on a live host would let anything on that port ride the cookie. */
export function allowedOrigin(origin: string): boolean {
  if (origin === new URL(config.publicUrl).origin) return true;
  return origin === config.webOrigin && (config.env !== "production" || Boolean(process.env.HOWL_WEB_ORIGIN?.trim()));
}

/** The caller's address. Behind a host's proxy (HOWL_TRUST_PROXY=1) the proxy's header names it;
 *  without one that header is whatever the caller typed, so it is ignored. */
export function clientIp(req: IncomingMessage): string {
  if (process.env.HOWL_TRUST_PROXY?.trim() === "1") {
    const h = req.headers["fly-client-ip"] ?? req.headers["x-forwarded-for"];
    const first = (Array.isArray(h) ? h[0] : h)?.split(",")[0]?.trim();
    if (first) return first;
  }
  return req.socket.remoteAddress ?? "unknown";
}

function cors(req: IncomingMessage, res: ServerResponse): void {
  const origin = req.headers.origin;
  // Only the web app's own origin, and only in development. Credentials are cookies, so a
  // wildcard would be both refused by browsers and wrong.
  if (origin && allowedOrigin(origin)) {
    res.setHeader("access-control-allow-origin", origin);
    res.setHeader("access-control-allow-credentials", "true");
    res.setHeader("access-control-allow-headers", "content-type");
    res.setHeader("access-control-allow-methods", "GET,POST,DELETE,OPTIONS");
    res.setHeader("vary", "origin");
  }
}

const MAX_BODY = 64 * 1024;

/** Reads and parses a JSON body, refusing anything oversized. */
export async function body<T>(req: IncomingMessage): Promise<T> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    const buf = c as Buffer;
    size += buf.length;
    if (size > MAX_BODY) throw new HttpError(413, "That request body is too large.", "too_large");
    chunks.push(buf);
  }
  if (!size) return {} as T;
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as T;
  } catch {
    throw new HttpError(400, "The request body wasn't valid JSON.", "bad_json");
  }
}

export function cookies(req: IncomingMessage): Record<string, string> {
  return parseCookies(req.headers.cookie);
}

/** A Cookie header as name -> value. The WebSocket upgrade has only the header, not a request. */
export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (header ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i < 1) continue;
    try {
      out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
    } catch {
      // a malformed %-escape in someone else's cookie must not take the whole header down
    }
  }
  return out;
}

export function setCookie(res: ServerResponse, name: string, value: string, maxAgeSecs: number): void {
  const secure = config.publicUrl.startsWith("https:");
  const bits = [
    `${name}=${encodeURIComponent(value)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${maxAgeSecs}`,
    ...(secure ? ["Secure"] : []),
  ];
  append(res, bits.join("; "));
}

export function clearCookie(res: ServerResponse, name: string): void {
  append(res, `${name}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
}

function append(res: ServerResponse, value: string): void {
  const have = res.getHeader("set-cookie");
  const list = Array.isArray(have) ? have : have ? [String(have)] : [];
  res.setHeader("set-cookie", [...list, value]);
}

/** Requires a query/body field and reports a clear error when it's missing. */
export function need(v: string | null | undefined, name: string): string {
  if (!v) throw new HttpError(400, `${name} is required.`, "missing_field");
  return v;
}

// The WebSocket side of the server: table chat and live table state.
//
// Step 2.1 wires up the upgrade, the per-socket lifecycle and the heartbeat. Step 2.5 adds the
// signed-message checks on top: every message carries the seat's signature, the relay proves the
// signer holds that seat on chain, and browsers re-check each signature themselves.
import type { IncomingMessage, Server } from "node:http";
import type { Duplex } from "node:stream";
import type { WebSocket, WebSocketServer } from "ws";
import { log } from "../log.ts";
import { allowedOrigin, clientIp } from "../http.ts";

const logw = log.child("relay");

export interface Client {
  ws: WebSocket;
  /** The table this socket is watching, or null in the lobby. */
  tableId: number | null;
  /** The seat the socket has proved it holds, or null for a spectator. */
  seat: number | null;
  xId: string | null;
  /** Set by the heartbeat; a socket that misses two beats is cut. */
  alive: boolean;
  lastMsgAt: number;
  openedAt: number;
  /** Token bucket for the message rate limit. */
  tokens?: number;
  refilledAt?: number;
  dropped?: number;
}

function allow(c: Client): boolean {
  const t = Date.now();
  c.tokens = Math.min(BURST, (c.tokens ?? BURST) + ((t - (c.refilledAt ?? t)) / 1000) * RATE);
  c.refilledAt = t;
  if (c.tokens < 1) return false;
  c.tokens -= 1;
  return true;
}

const clients = new Set<Client>();

/** Sockets per address. Generous, because a school or a phone carrier puts many players behind one
 *  IP; the point is that one machine can't hold thousands open. */
const MAX_SOCKETS_PER_IP = 40;
const perIp = new Map<string, number>();
const LOOPBACK = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);

/** Messages per socket: a bucket of BURST that refills at RATE a second. Presence is 5 a second
 *  and chat is one per 2 s, so a real tab never gets near it; a script flooding hear or history does. */
const BURST = 60;
const RATE = 20;

/** Everyone currently watching one table. */
export function watchers(tableId: number): Client[] {
  return [...clients].filter((c) => c.tableId === tableId);
}

export function clientCount(): number {
  return clients.size;
}

/** Sends one event to every socket watching a table. */
export function broadcast(tableId: number, event: string, data: unknown): void {
  const payload = JSON.stringify({ event, data }, (_k, v) => (typeof v === "bigint" ? v.toString() : v));
  for (const c of watchers(tableId)) {
    if (c.ws.readyState === 1) c.ws.send(payload);
  }
}

export function sendTo(c: Client, event: string, data: unknown): void {
  if (c.ws.readyState === 1) c.ws.send(JSON.stringify({ event, data }, (_k, v) => (typeof v === "bigint" ? v.toString() : v)));
}

/** Handlers registered by step 2.5. Keeping the map here means 2.1 can run standalone. */
export type Incoming = (c: Client, data: Record<string, unknown>) => Promise<void> | void;
const handlers = new Map<string, Incoming>();

export function onMessage(kind: string, fn: Incoming): void {
  handlers.set(kind, fn);
}

/** Set by step 2.5, so this module stays free of any dependency on auth and 2.1 still runs alone. */
type AttachSession = (c: Client, cookie: string | undefined) => { handle: string } | null;
let attachSession: AttachSession | null = null;

export function setSessionAttacher(fn: AttachSession): void {
  attachSession = fn;
}

/** Called once a socket has gone, whether it closed or missed the heartbeat. */
const closers: ((c: Client) => void)[] = [];

export function onClose(fn: (c: Client) => void): void {
  closers.push(fn);
}

export function attachRelay(server: Server, wss: WebSocketServer): void {
  server.on("upgrade", (req, socket: Duplex, head) => {
    const path = (req.url ?? "/").split("?")[0];
    if (path !== "/ws") {
      socket.destroy();
      return;
    }
    // A browser always sends Origin. Without this check any site could open a socket with the
    // player's cookie riding along (cross-site WebSocket hijacking). No Origin = not a browser
    // (a smoke, a bot), which can't borrow anyone's cookie anyway.
    const origin = req.headers.origin;
    if (origin && !allowedOrigin(origin)) {
      socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      return;
    }
    const ip = clientIp(req);
    // Loopback is this machine: the smokes and a local playtest open 60+ sockets on purpose.
    if (!LOOPBACK.has(ip) && (perIp.get(ip) ?? 0) >= MAX_SOCKETS_PER_IP) {
      socket.end("HTTP/1.1 429 Too Many Requests\r\nConnection: close\r\n\r\n");
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit("connection", ws, req));
  });

  wss.on("connection", (ws: WebSocket, req?: IncomingMessage) => {
    const c: Client = { ws, tableId: null, seat: null, xId: null, alive: true, lastMsgAt: 0, openedAt: Date.now() };
    clients.add(c);
    const ip = req ? clientIp(req) : "local";
    perIp.set(ip, (perIp.get(ip) ?? 0) + 1);
    let counted = true;
    const uncount = () => {
      if (!counted) return;
      counted = false;
      const left = (perIp.get(ip) ?? 1) - 1;
      if (left > 0) perIp.set(ip, left);
      else perIp.delete(ip);
    };
    // The cookie is read once, here. A socket lives for hours, so re-reading it per message would
    // mean a logout never took effect on an open tab -- and reading it once means a message can
    // never be attributed to a session the socket didn't open with.
    const session = attachSession?.(c, req?.headers?.cookie);
    logw.info("socket opened", { clients: clients.size, ...(session ? { as: session.handle } : {}) });
    sendTo(c, "hello", { at: Date.now(), loggedIn: Boolean(session), ...(session ? { handle: session.handle } : {}) });

    ws.on("pong", () => {
      c.alive = true;
    });

    ws.on("message", (raw) => {
      if (!allow(c)) {
        c.dropped = (c.dropped ?? 0) + 1;
        if (c.dropped === 1) sendTo(c, "error", { code: "slow_down", message: "Too many messages at once. Some were dropped." });
        // Still flooding long after being told: this isn't a tab, it's a script.
        if (c.dropped > 2_000) ws.terminate();
        return;
      }
      c.dropped = 0;
      void (async () => {
        let parsed: Record<string, unknown>;
        try {
          parsed = JSON.parse(String(raw)) as Record<string, unknown>;
        } catch {
          sendTo(c, "error", { code: "bad_json", message: "That wasn't valid JSON." });
          return;
        }
        const kind = typeof parsed.kind === "string" ? parsed.kind : "";
        const fn = handlers.get(kind);
        if (!fn) {
          sendTo(c, "error", { code: "unknown_kind", message: `The server has no handler for "${kind}".` });
          return;
        }
        try {
          await fn(c, parsed);
        } catch (e) {
          const message = e instanceof Error ? e.message : String(e);
          logw.warn(`handler ${kind} failed`, { message });
          // Errors meant for the player are sent by the handler itself; anything thrown this far is
          // ours (an RPC or SQL message), so the socket gets a plain line, never the raw text.
          sendTo(c, "error", { code: "failed", message: "That didn't work on our side. Try again in a moment." });
        }
      })();
    });

    ws.on("close", () => {
      clients.delete(c);
      uncount();
      for (const fn of closers) {
        try {
          fn(c);
        } catch (e) {
          logw.warn("close hook failed", { err: e instanceof Error ? e.message : String(e) });
        }
      }
      logw.info("socket closed", { clients: clients.size, heldSecs: Math.round((Date.now() - c.openedAt) / 1000) });
    });

    ws.on("error", (e) => logw.warn("socket error", { err: e.message }));
  });

  // A dead TCP connection looks open forever. Ping every 30s and cut anything that misses a beat.
  const beat = setInterval(() => {
    for (const c of clients) {
      if (!c.alive) {
        c.ws.terminate();
        clients.delete(c);
        continue;
      }
      c.alive = false;
      if (c.ws.readyState === 1) c.ws.ping();
    }
  }, 30_000);
  beat.unref();

  // 2.1 ships one handler, so a browser can watch a table before chat exists.
  onMessage("watch", (c, data) => {
    const id = Number(data.tableId);
    c.tableId = Number.isInteger(id) && id > 0 ? id : null;
    sendTo(c, "watching", { tableId: c.tableId, watchers: c.tableId ? watchers(c.tableId).length : 0 });
  });

  onMessage("ping", (c) => sendTo(c, "pong", { at: Date.now() }));
}

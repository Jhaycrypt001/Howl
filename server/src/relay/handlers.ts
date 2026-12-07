// The chat handlers on the WebSocket. Step 2.1 built the socket lifecycle and the handler
// registry; this is the 2.5 half that fills it in.
//
// A spectator is simply a socket whose messages never pass `accept()`: watching needs nothing, and
// speaking needs a signature from a key that holds a seat. There is no "spectator mode" flag to
// get wrong -- being unable to speak is the absence of a seat, not a setting.
import { SESSION_COOKIE, sessionFromCookie, type Session } from "../auth/x.ts";
import { parseCookies } from "../http.ts";
import { log } from "../log.ts";
import { accept, ChatError, grantChatKey, history, isHushed, mute, muteList, report, unmute } from "./chat.ts";
import { deliver, listenerSeat } from "./hear.ts";
import { onMessage, sendTo, watchers, type Client } from "./index.ts";

const logh = log.child("relay:chat");

/** The session attached to a socket at upgrade, if its cookie was valid. */
const socketSessions = new WeakMap<Client, Session>();

export function setSocketSession(c: Client, header: string | undefined): Session | null {
  // the upgrade hands over the whole Cookie header; the session is the one cookie in it
  const s = sessionFromCookie(parseCookies(header)[SESSION_COOKIE]);
  if (s) {
    socketSessions.set(c, s);
    c.xId = s.xId;
  }
  return s;
}

/** The X session a socket opened with, if it opened logged in. */
export function socketSession(c: Client): Session | null {
  return socketSessions.get(c) ?? null;
}

function sessionOf(c: Client): Session | null {
  return socketSessions.get(c) ?? null;
}

function requireSession(c: Client): Session {
  const s = sessionOf(c);
  if (!s) throw new ChatError("not_logged_in", "Log in with X first.");
  return s;
}

/** Turns a ChatError into something the socket can show, and anything else into a 500-ish. */
function fail(c: Client, e: unknown): void {
  if (e instanceof ChatError) {
    sendTo(c, "chat_refused", { code: e.code, message: e.message });
    return;
  }
  const message = e instanceof Error ? e.message : String(e);
  logh.error("chat handler failed", { err: message });
  sendTo(c, "chat_refused", { code: "failed", message: "Something went wrong relaying that." });
}

export function registerChatHandlers(): void {
  // Send a message. The relay checks and stores it, then passes it on WITH its signature so every
  // other browser can verify it independently.
  onMessage("chat", async (c, data) => {
    try {
      const stored = await accept(sessionOf(c), {
        tableId: Number(data.tableId ?? c.tableId ?? 0),
        seat: Number(data.seat),
        sentAt: Number(data.sentAt),
        nonce: Number(data.nonce),
        body: String(data.body ?? ""),
        signature: String(data.signature ?? ""),
      });
      // Remember the seat on the socket, so the client list can show who is at the table.
      c.seat = stored.seat;
      if (c.tableId === null) c.tableId = stored.tableId;
      // Echoed to the sender too, so their own line appears only once the relay has taken it. At Night
      // it goes only to those near enough to hear it (5b.5).
      deliver(stored);
      logh.info("message", { table: stored.tableId, seat: stored.seat, chars: stored.body.length, moon: stored.moon });
    } catch (e) {
      fail(c, e);
    }
  });

  // Catch up on what was said. A spectator gets this too: reading is public. While the Moons are up,
  // only what this socket's seat heard (or, watching, what was said at the fire); if the chain can't
  // say whether they are, the same, rather than show a whisper to someone who didn't hear it.
  onMessage("chat_history", async (c, data) => {
    try {
      const tableId = Number(data.tableId ?? c.tableId ?? 0);
      if (!Number.isInteger(tableId) || tableId < 1) throw new ChatError("bad_table", "That isn't a table number.");
      const s = sessionOf(c);
      const hushed = await isHushed(tableId).catch(() => true);
      sendTo(c, "chat_history", {
        tableId,
        hushed,
        messages: history(tableId, {
          forXId: s?.xId ?? null,
          ...(hushed ? { hearer: { seat: listenerSeat(c, tableId) } } : {}),
          ...(data.after === undefined ? {} : { after: Number(data.after) }),
          ...(data.limit === undefined ? {} : { limit: Number(data.limit) }),
        }),
      });
    } catch (e) {
      fail(c, e);
    }
  });

  // One popup an evening instead of one per sentence.
  onMessage("chat_key", async (c, data) => {
    try {
      const out = await grantChatKey({
        tableId: Number(data.tableId ?? c.tableId ?? 0),
        player: String(data.player ?? ""),
        chatKey: String(data.chatKey ?? ""),
        expiresAt: Number(data.expiresAt),
        signature: String(data.signature ?? ""),
      });
      // Never c.seat = out.seat: a grant's signature travels with every line it signed, so anyone can
      // copy it, and taking it as proof of the seat let a copier listen in on that seat's whispers.
      // A socket proves its seat by a fresh `hear` signature, or by a freshly signed line.
      sendTo(c, "chat_key", out);
    } catch (e) {
      fail(c, e);
    }
  });

  onMessage("mute", (c, data) => {
    try {
      sendTo(c, "mutes", mute(requireSession(c), String(data.xId ?? "")));
    } catch (e) {
      fail(c, e);
    }
  });

  onMessage("unmute", (c, data) => {
    try {
      sendTo(c, "mutes", unmute(requireSession(c), String(data.xId ?? "")));
    } catch (e) {
      fail(c, e);
    }
  });

  onMessage("mutes", (c) => {
    try {
      sendTo(c, "mutes", muteList(requireSession(c)));
    } catch (e) {
      fail(c, e);
    }
  });

  onMessage("report", (c, data) => {
    try {
      sendTo(c, "reported", report(requireSession(c), Number(data.messageId), data.reason === undefined ? undefined : String(data.reason)));
    } catch (e) {
      fail(c, e);
    }
  });

  // Who else is here. Seats only, never X ids: the lobby showing a handle is one thing, the
  // socket volunteering everyone's account id to everyone is another.
  onMessage("who", (c, data) => {
    const tableId = Number(data.tableId ?? c.tableId ?? 0);
    sendTo(c, "who", {
      tableId,
      watching: watchers(tableId).length,
      seats: [...new Set(watchers(tableId).map((w) => w.seat).filter((s): s is number => s !== null))].sort((a, b) => a - b),
    });
  });
}

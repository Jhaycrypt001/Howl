// Chat over plain HTTP, for everything that isn't live.
//
// Reading history, muting and reporting don't need a socket, and a page that can show the
// argument so far without opening one loads faster and survives a dropped connection. Sending is
// deliberately NOT here: a message belongs on the socket, where every other browser gets it at
// once.
import { body, HttpError, need, type Ctx, type Router } from "../http.ts";
import { maybeSession, requireSession } from "../auth/routes.ts";
import { ChatError, history, isHushed, mute, muteList, report, unmute } from "./chat.ts";

function tableIdOf(ctx: Ctx): number {
  const raw = need(ctx.params.id, "table");
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) throw new HttpError(400, `"${raw}" isn't a table number.`, "bad_table");
  return n;
}

/** ChatError is the relay's own refusal type; over HTTP it has to become a status code. */
function asHttp<T>(fn: () => T): T {
  try {
    return fn();
  } catch (e) {
    if (e instanceof ChatError) {
      const status = e.code === "not_logged_in" ? 401 : e.code === "no_message" ? 404 : 400;
      throw new HttpError(status, e.message, e.code);
    }
    throw e;
  }
}

export function chatRoutes(r: Router): void {
  // Public: a spectator reads the argument without logging in. With a session, their mutes apply.
  r.get("/tables/:id/chat", async (ctx) => {
    const s = maybeSession(ctx);
    const tableId = tableIdOf(ctx);
    const after = ctx.url.searchParams.get("after");
    const limit = ctx.url.searchParams.get("limit");
    // 5b.5 While the Moons are up this is what a spectator hears: what's said at the fire. A seat
    // catches up over its socket, which has proved the seat.
    const hushed = await isHushed(tableId).catch(() => true);
    return {
      tableId,
      hushed,
      messages: history(tableId, {
        forXId: s?.xId ?? null,
        ...(hushed ? { hearer: { seat: null } } : {}),
        ...(after === null ? {} : { after: Number(after) }),
        ...(limit === null ? {} : { limit: Number(limit) }),
      }),
    };
  });

  r.get("/mutes", (ctx) => asHttp(() => muteList(requireSession(ctx))));

  r.post("/mutes", async (ctx) => {
    const session = requireSession(ctx);
    const b = await body<{ xId?: string }>(ctx.req);
    return asHttp(() => mute(session, String(b.xId ?? "")));
  });

  r.del("/mutes/:xid", (ctx) => {
    const session = requireSession(ctx);
    return asHttp(() => unmute(session, need(ctx.params.xid, "xId")));
  });

  r.post("/reports", async (ctx) => {
    const session = requireSession(ctx);
    const b = await body<{ messageId?: number; reason?: string }>(ctx.req);
    return asHttp(() => report(session, Number(b.messageId), b.reason));
  });
}

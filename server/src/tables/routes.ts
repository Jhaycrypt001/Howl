// The lobby's endpoints (3.5).
//
//   GET  /tables          open public tables, tables in play, and yours (private ones included)
//   GET  /tables/:id      one table and its 15 seats, read from the chain at request time
//   GET  /tables/:id/reveal  a finished table's picks and points, opened by Zama's KMS (3.8)
//   POST /tables          open a table (X login; the keeper pays the gas, so it is capped)
//   GET  /join/:code      which table an invite code opens
import { isInviteCode } from "@howl/shared/lobby.ts";
import { body, HttpError, need, type Ctx, type Router } from "../http.ts";
import { maybeSession, requireSession } from "../auth/routes.ts";
import { listTables, openTable, tableDetail, tableForCode, type CreateRequest } from "./lobby.ts";
import { revealOf } from "./reveal.ts";

function tableIdOf(ctx: Ctx): number {
  const raw = need(ctx.params.id, "table");
  const n = Number(raw);
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(n) || n < 1) throw new HttpError(400, `"${raw}" isn't a table number.`, "bad_table");
  return n;
}

function codeOf(raw: string | null | undefined): string | null {
  if (raw === null || raw === undefined || raw === "") return null;
  const code = raw.trim().toLowerCase();
  // Not a code at all: say so, rather than a 404 that suggests the table is gone.
  if (!isInviteCode(code)) throw new HttpError(400, "That isn't an invite code.", "bad_code");
  return code;
}

export function lobbyRoutes(r: Router): void {
  r.get("/tables", (ctx) => listTables(maybeSession(ctx)));

  r.get("/tables/:id", async (ctx) => {
    const raw = ctx.url.searchParams.get("atLeast");
    const atLeast = raw && /^\d{1,12}$/.test(raw) ? BigInt(raw) : 0n;
    return tableDetail(tableIdOf(ctx), maybeSession(ctx), codeOf(ctx.url.searchParams.get("code")), atLeast);
  });

  r.get("/tables/:id/reveal", (ctx) => revealOf(tableIdOf(ctx)));

  r.post("/tables", async (ctx) => {
    const session = requireSession(ctx);
    return openTable(session, await body<CreateRequest>(ctx.req));
  });

  r.get("/join/:code", (ctx) => {
    const code = codeOf(need(ctx.params.code, "code"))!;
    return { tableId: tableForCode(code), code };
  });
}

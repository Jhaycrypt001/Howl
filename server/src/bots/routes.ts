// The bots' endpoints (Stage 6).
//
//   POST /tables/:id/bots   a seated player asks for bots to fill the empty seats now
//   GET  /bots/status       what the bots are doing across the server: tables, encryption, Gemini, spend
//
// Both are safe to call from anywhere: the first checks the caller is seated at that table on chain,
// and the second carries no keys, no addresses that aren't already public, and no chat.
import { HttpError, need, type Ctx, type Router } from "../http.ts";
import { requireSession } from "../auth/routes.ts";
import { botsStatus, requestBots } from "./driver.ts";

function tableIdOf(ctx: Ctx): number {
  const raw = need(ctx.params.id, "table");
  const n = Number(raw);
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(n) || n < 1) throw new HttpError(400, `"${raw}" isn't a table number.`, "bad_table");
  return n;
}

export function botRoutes(r: Router): void {
  r.post("/tables/:id/bots", (ctx) => requestBots(requireSession(ctx), tableIdOf(ctx)));
  r.get("/bots/status", () => botsStatus());
}

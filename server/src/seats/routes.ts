// The seat-pass endpoints. A player asks for a pass, then sends the stake themselves: the server
// never touches their money and never holds their key.
import type { Hex } from "viem";
import { body, HttpError, need, type Ctx, type Router } from "../http.ts";
import { requireSession } from "../auth/routes.ts";
import { issue, release, type IssuedPass } from "./pass.ts";

/** Bigints don't survive JSON, and the browser wants decimal strings anyway. */
function asJson(p: IssuedPass) {
  return {
    tableId: p.tableId,
    player: p.player,
    deadline: p.deadline,
    pass: {
      xIdHash: p.pass.xIdHash,
      isBot: p.pass.isBot,
      deadline: p.pass.deadline.toString(),
      signature: p.pass.signature,
    },
    /** Send this as the `data` of the cUSDT confidential transfer that stakes the seat. */
    stakeData: p.stakeData,
  };
}

function tableIdOf(ctx: Ctx): number {
  const raw = need(ctx.params.id, "table");
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) throw new HttpError(400, `"${raw}" isn't a table number.`, "bad_table");
  return n;
}

export function seatRoutes(r: Router): void {
  // Ask for a pass to table :id, for the wallet in the body. Needs a login.
  // A private table also wants its invite code, as `code`.
  r.post("/tables/:id/pass", async (ctx) => {
    const session = requireSession(ctx);
    const { player, code } = await body<{ player?: string; code?: unknown }>(ctx.req);
    const pass = await issue(session, {
      tableId: tableIdOf(ctx),
      player: need(player, "player") as Hex,
      ...(typeof code === "string" && code ? { code: code.trim().toLowerCase() } : {}),
    });
    return asJson(pass);
  });

  // Give up a pass that was never staked, to take the seat with another wallet instead.
  r.post("/tables/:id/pass/release", async (ctx) => {
    const session = requireSession(ctx);
    return release(session, tableIdOf(ctx));
  });
}

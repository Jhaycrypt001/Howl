// The faucet's three endpoints: what it offers, a challenge to solve, and the drip itself.
import { body, type Router } from "../http.ts";
import { maybeSession, requireSession } from "../auth/routes.ts";
import { challengeFor, drip, status, type DripRequest } from "./drip.ts";

export function faucetRoutes(r: Router): void {
  // Readable without a login: the lobby shows what the faucet gives before you sign in. With a
  // session it also says how many claims you have left today.
  r.get("/faucet", async (ctx) => status(maybeSession(ctx)));

  // A challenge to solve. One login, one challenge, one drip.
  r.post("/faucet/challenge", (ctx) => challengeFor(requireSession(ctx)));

  r.post("/faucet/drip", async (ctx) => {
    const session = requireSession(ctx);
    const b = await body<Partial<DripRequest>>(ctx.req);
    return drip(session, { to: b.to ?? "", challenge: b.challenge ?? "", solution: b.solution ?? "" });
  });
}

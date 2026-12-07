// Howl's HTTP surface. Steps 2.2 to 2.6 each add their own routes through these registrars; this
// file holds only what the whole server shares: /health and /config.
import { config } from "./config.ts";
import { db, one } from "./db.ts";
import { pub, readHowl } from "./chain.ts";
import { Raw, Router } from "./http.ts";
import { log } from "./log.ts";
import { authRoutes, sessionMiddleware } from "./auth/routes.ts";
import { seatRoutes } from "./seats/routes.ts";
import { faucetRoutes } from "./faucet/routes.ts";
import { chatRoutes } from "./relay/routes.ts";
import { lobbyRoutes } from "./tables/routes.ts";
import { botRoutes } from "./bots/routes.ts";
import { leaderboardRoutes } from "./leaderboard/index.ts";
import { cardRoutes } from "./cards/index.ts";
import { registerChatHandlers, setSocketSession } from "./relay/handlers.ts";
import { setSessionAttacher } from "./relay/index.ts";
import { registerHollow } from "./hollow/index.ts";
import { registerNight } from "./night/index.ts";

const logr = log.child("routes");

export interface Health {
  ok: boolean;
  at: string;
  uptimeSecs: number;
  node: string;
  db: { ok: boolean; accounts?: number; tables?: number; error?: string };
  chain: { ok: boolean; chainId?: number; block?: string; tableCount?: string; error?: string };
}

/** Everything a monitor or the deploy needs to know in one read. Gate 2 watches this. */
export async function health(): Promise<Health> {
  const out: Health = {
    ok: false,
    at: new Date().toISOString(),
    uptimeSecs: Math.round(process.uptime()),
    node: process.version,
    db: { ok: false },
    chain: { ok: false },
  };
  try {
    db();
    out.db = {
      ok: true,
      accounts: Number(one<{ n: number }>("SELECT COUNT(*) AS n FROM accounts")?.n ?? 0),
      tables: Number(one<{ n: number }>("SELECT COUNT(*) AS n FROM tables")?.n ?? 0),
    };
  } catch (e) {
    logr.warn("health: db", { err: e instanceof Error ? e.message : String(e) });
    out.db = { ok: false, error: "unreachable" };
  }
  try {
    const [block, tableCount] = await Promise.all([pub().getBlockNumber(), readHowl<bigint>("tableCount")]);
    out.chain = { ok: true, chainId: config.chainId, block: block.toString(), tableCount: tableCount.toString() };
  } catch (e) {
    // The raw error names the RPC URL, which may carry a provider key: log it, never serve it.
    logr.warn("health: chain", { err: e instanceof Error ? e.message : String(e) });
    out.chain = { ok: false, error: "unreachable" };
  }
  out.ok = out.db.ok && out.chain.ok;
  return out;
}

/** What a browser needs to talk to the right chain and contract. No secrets, by construction. */
function publicConfig() {
  return {
    chainId: config.chainId,
    howl: config.howl,
    token: config.token,
    deployBlock: config.deployBlock.toString(),
    // Never config.rpcUrls[0]: the server may use a keyed provider URL. This one is for browsers.
    rpcUrl: process.env.PUBLIC_RPC_URL?.trim() || "https://ethereum-sepolia-rpc.publicnode.com",
    chat: config.chat,
    faucet: { dripWei: config.faucet.dripWei.toString(), powBits: config.faucet.powBits, perDay: config.faucet.perDay },
  };
}

let healthCache: { at: number; p: Promise<Health> } | null = null;

export function routes(r: Router): void {
  // Before anything else, so every handler can ask who is calling.
  r.use(sessionMiddleware);

  // 503 when the chain or the database is unreachable, so a host's own health check sees it.
  r.get("/health", async () => {
    // Reused for 5 s: an open endpoint that does two RPC reads per hit is an RPC-quota drain.
    if (!healthCache || Date.now() - healthCache.at > 5_000) {
      const p = health();
      healthCache = { at: Date.now(), p };
      p.catch(() => (healthCache = null));
    }
    const h = await healthCache.p;
    return new Raw(JSON.stringify(h, null, 2), "application/json; charset=utf-8", h.ok ? 200 : 503);
  });

  r.get("/config", () => publicConfig());

  // Each step of Stage 2 registers its own routes here as it lands.
  authRoutes(r); // 2.2
  seatRoutes(r); // 2.3
  faucetRoutes(r); // 2.4
  chatRoutes(r); // 2.5
  lobbyRoutes(r); // 3.5
  botRoutes(r); // 6
  leaderboardRoutes(r); // 6.6
  cardRoutes(r); // Moon Card share image

  // The socket side of 2.5. Registered here rather than in main.ts so that anything building a
  // router -- including every smoke test -- gets the same handlers the live server has, instead of
  // testing a relay that is missing half its behaviour.
  setSessionAttacher(setSocketSession);
  registerChatHandlers();
  registerHollow(); // 5.5
  registerNight(); // 5b.4

  logr.info("routes registered", { count: r.count() });
}

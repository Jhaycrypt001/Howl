// Howl's server. One process: HTTP, the WebSocket relay, and (unless KEEPER_ENABLED=0) the keeper.
//
// Run it with: npm run server    (from howl/)
import { createServer } from "node:http";
import { WebSocketServer } from "ws";
import { config, describe } from "./config.ts";
import { log } from "./log.ts";
import { closeDb, db, sweep } from "./db.ts";
import { Router } from "./http.ts";
import { health, routes as apiRoutes } from "./routes.ts";
import { attachRelay } from "./relay/index.ts";
import { describeWeb, serveWeb } from "./web.ts";

const logm = log.child("main");

async function boot(): Promise<void> {
  logm.info("starting", { node: process.version });
  logm.info(describe());
  db(); // opens the file and applies the schema before the first request arrives

  const router = new Router();
  apiRoutes(router);
  router.otherwise(serveWeb);

  const server = createServer((req, res) => void router.handle(req, res));
  // 16 KB a frame: the biggest real message (a chat line, a history ask, a seat proof) is under 2 KB.
  // The ws default is 100 MB, which a few sockets could use to exhaust memory.
  const wss = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 });
  attachRelay(server, wss);

  const sweeper = setInterval(sweep, 60_000);
  sweeper.unref();

  await new Promise<void>((resolve, reject) => {
    server.once("error", (e: NodeJS.ErrnoException) => {
      if (e.code === "EADDRINUSE") {
        reject(new Error(`Port ${config.port} is already in use. Another Howl server is probably still running; stop it, or set HOWL_PORT to a free port.`));
      } else reject(e);
    });
    server.listen(config.port, config.host, resolve);
  });
  logm.info(`listening on http://${config.host}:${config.port}`);
  logm.info(`health: ${config.publicUrl}/health`);
  logm.info(`play:   ${config.publicUrl}/  (${describeWeb()})`);

  let keeperStop: (() => Promise<void>) | null = null;
  if (config.keeperEnabled) {
    try {
      const { setActions, startKeeper } = await import("./keeper/index.ts");
      // 2.6: the loop reads tables, this decides what is due and sends it. Wired here rather than
      // inside the loop so 2.1's skeleton still runs on its own, and so a smoke test can run the
      // loop with no actions at all.
      const { actions } = await import("./keeper/actions.ts");
      setActions(actions);
      keeperStop = await startKeeper();
    } catch (e) {
      // A missing KEEPER_PRIVATE_KEY must not stop the web side from serving.
      logm.warn("the keeper did not start", { err: e instanceof Error ? e.message : String(e) });
    }
  } else {
    logm.info("the keeper is switched off (KEEPER_ENABLED=0)");
  }

  // Stage 6: bots that fill empty seats and talk at the table. They pay their own gas from wallets
  // the deployer tops up, so they run beside the keeper rather than inside it, and a server without
  // BOT_MNEMONIC simply says on every table page that bots are off.
  let botsStop: (() => Promise<void>) | null = null;
  try {
    const { startBots } = await import("./bots/driver.ts");
    botsStop = startBots();
  } catch (e) {
    logm.warn("the bots did not start", { err: e instanceof Error ? e.message : String(e) });
  }

  // The leaderboard reads each newly settled table from the chain once. Read-only, so it runs
  // whether or not this server's keeper does.
  let resultsStop: (() => void) | null = null;
  try {
    const { startResults } = await import("./leaderboard/index.ts");
    resultsStop = startResults();
  } catch (e) {
    logm.warn("the leaderboard did not start", { err: e instanceof Error ? e.message : String(e) });
  }

  let closing = false;
  const shutdown = async (why: string) => {
    if (closing) return;
    closing = true;
    logm.info(`shutting down (${why})`);
    clearInterval(sweeper);
    resultsStop?.();
    await botsStop?.().catch((e) => logm.warn("bots stop failed", { err: String(e) }));
    await keeperStop?.().catch((e) => logm.warn("keeper stop failed", { err: String(e) }));
    for (const client of wss.clients) client.close(1001, "server shutting down");
    wss.close();
    await new Promise<void>((r) => server.close(() => r()));
    closeDb();
    logm.info("stopped");
    process.exit(0);
  };
  // On Windows, Node can trap SIGINT (Ctrl+C) and SIGBREAK, but a SIGTERM from another process
  // is a hard kill it never sees. That is survivable by design: every keeper transaction is
  // written to keeper_jobs before it is sent, and SQLite is in WAL mode, so a hard kill loses
  // nothing. On a host (Stage 7) SIGTERM is a real signal and this handler does run.
  for (const sig of ["SIGINT", "SIGTERM", "SIGBREAK"] as const) {
    process.on(sig, () => void shutdown(sig));
  }
  process.on("unhandledRejection", (e) => logm.error("unhandled rejection", { err: e instanceof Error ? e.stack : String(e) }));
  process.on("uncaughtException", (e) => logm.error("uncaught exception", { err: e.stack ?? e.message }));
}

// A direct `node src/main.ts` boots the server; importing it (in a test) does not.
if (import.meta.main) {
  try {
    await boot();
  } catch (e) {
    // A failure to start is the operator's problem to fix, so say what's wrong in one line
    // rather than printing a stack trace they have to read through.
    logm.error(e instanceof Error ? e.message : String(e));
    process.exit(1);
  }
}

export { boot, health };

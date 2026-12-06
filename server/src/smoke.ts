// Gate check for step 2.1: boots nothing itself, but proves a running server answers properly.
//
// Run the server in one terminal (`npm run server`), then: node server/src/smoke.ts
import { WebSocket } from "ws";
import { config } from "./config.ts";

let passed = 0;
let failed = 0;

function check(name: string, ok: boolean, detail = ""): void {
  if (ok) {
    passed++;
    console.log(`  ok   ${name}${detail ? `  ${detail}` : ""}`);
  } else {
    failed++;
    console.log(`  FAIL ${name}${detail ? `  ${detail}` : ""}`);
  }
}

async function main(): Promise<void> {
  const base = `http://${config.host}:${config.port}`;
  console.log(`smoke test against ${base}\n`);

  const h = await fetch(`${base}/health`);
  const health = (await h.json()) as Record<string, any>;
  check("GET /health answers 200", h.status === 200, `status ${h.status}`);
  check("health says ok", health.ok === true);
  check("the database is reachable", health.db?.ok === true);
  check("Sepolia is reachable", health.chain?.ok === true, `block ${health.chain?.block}`);
  check("it is talking to Sepolia", health.chain?.chainId === 11155111);
  check("it can read Howl", Number(health.chain?.tableCount) >= 2, `tableCount ${health.chain?.tableCount}`);

  const c = await fetch(`${base}/config`);
  const conf = (await c.json()) as Record<string, any>;
  check("GET /config answers 200", c.status === 200);
  check("/config points at the deployed Howl", conf.howl === config.howl, conf.howl);
  check("/config leaks no secret", !JSON.stringify(conf).match(/0x[0-9a-f]{64}/i) && !("xClientSecret" in conf));

  const nf = await fetch(`${base}/nope`);
  check("an unknown route answers 404", nf.status === 404);
  const nfBody = (await nf.json()) as Record<string, any>;
  check("a 404 carries a machine-readable code", nfBody.error === "not_found");

  const bad = await fetch(`${base}/health`, { method: "POST" });
  check("the wrong method answers 404", bad.status === 404);

  // A handler that never reads the body must still drain it, or the client waits forever for a
  // reply that was already written.
  const started = Date.now();
  const unread = await fetch(`${base}/config`, { method: "POST", body: "x".repeat(100_000) });
  const took = Date.now() - started;
  check("a body nobody reads doesn't hang the client", unread.status === 404 && took < 5_000, `${took}ms`);

  await websocket(base);

  console.log(`\n${passed} passed, ${failed} failed`);
  // Exiting while ws is still tearing down its socket trips a libuv assertion on Windows, so
  // give the close a tick to land first.
  process.exitCode = failed ? 1 : 0;
}

function websocket(base: string): Promise<void> {
  return new Promise((resolve) => {
    const ws = new WebSocket(`${base.replace("http", "ws")}/ws`);
    const seen: string[] = [];
    const done = () => {
      check("the socket said hello", seen.includes("hello"));
      check("it answered a ping", seen.includes("pong"));
      check("it accepted a watch", seen.includes("watching"));
      check("it refused an unknown kind", seen.includes("error"));
      ws.once("close", () => resolve());
      ws.close();
    };
    const timer = setTimeout(() => {
      check("the WebSocket answered in time", false, "no reply within 10s");
      ws.terminate();
      resolve();
    }, 10_000);

    ws.on("open", () => {
      ws.send(JSON.stringify({ kind: "ping" }));
      ws.send(JSON.stringify({ kind: "watch", tableId: 2 }));
      ws.send(JSON.stringify({ kind: "nonsense" }));
    });
    ws.on("message", (raw) => {
      const msg = JSON.parse(String(raw)) as { event: string; data?: unknown };
      seen.push(msg.event);
      if (msg.event === "watching") {
        const d = msg.data as { tableId: number };
        check("the watch named the table back", d.tableId === 2);
      }
      if (seen.includes("hello") && seen.includes("pong") && seen.includes("watching") && seen.includes("error")) {
        clearTimeout(timer);
        done();
      }
    });
    ws.on("error", (e) => {
      clearTimeout(timer);
      check("the WebSocket connected", false, e.message);
      resolve();
    });
  });
}

await main();

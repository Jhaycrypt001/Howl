import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";

// The browser imports @howl/shared straight from source, the same .ts the contract tests read.
// That is on purpose: the landing page states "15 seats, 2 wolves, 10 cUSDT" and those three
// numbers come out of rules.ts, so the marketing copy cannot drift away from the contract.
const shared = fileURLToPath(new URL("../shared/src", import.meta.url));

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: [{ find: /^@howl\/shared\/(.*)$/, replacement: `${shared}/$1` }],
  },
  server: {
    // 127.0.0.1, not "localhost": on Windows Vite would otherwise bind ::1 only, and the API server
    // (which passes the page through to Vite in development, see server/src/web.ts) dials IPv4.
    host: "127.0.0.1",
    port: 5173,
    strictPort: true,
    // The page is normally opened through the API server at :8787, so it is same-origin with the
    // login. Hot reload's socket still goes straight to Vite here, so the API server never has to
    // pass a WebSocket through.
    hmr: { clientPort: 5173 },
    // Same-origin in the browser, so a session cookie set by the API is sent with every fetch.
    // Without this the cookie would be cross-site and dropped by default in modern browsers.
    proxy: {
      "/health": "http://127.0.0.1:8787",
      "/config": "http://127.0.0.1:8787",
      "/auth": "http://127.0.0.1:8787",
      "/tables": "http://127.0.0.1:8787",
      "/join": "http://127.0.0.1:8787",
      "/faucet": "http://127.0.0.1:8787",
      "/mutes": "http://127.0.0.1:8787",
      "/reports": "http://127.0.0.1:8787",
      "/ws": { target: "ws://127.0.0.1:8787", ws: true },
    },
  },
  build: { target: "es2022", outDir: "dist", assetsInlineLimit: 0 },
  // The encryption worker (src/lib/encrypt.worker.ts) loads Zama's SDK in pieces, which only an ES
  // module worker can do.
  worker: { format: "es" },
});

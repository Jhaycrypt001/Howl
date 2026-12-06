import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
// Self-hosted, not Google Fonts: no third-party request on the critical path, no layout shift
// waiting on a foreign CDN, and nothing leaks a visitor's IP to anyone but us. All three are
// variable fonts with `font-display: swap`, so text paints immediately in the fallback.
import "@fontsource-variable/outfit";
import "@fontsource-variable/dm-sans";
import "@fontsource/jetbrains-mono/400.css";
import { App } from "./App.tsx";
import "./styles.css";
import "./entry.css";
import "./landing.css";
import "./fight.css";

// Development only (see dev/probe.ts): times an encryption in this browser. Vite drops this
// whole block, and the probe with it, from a production build.
if (import.meta.env.MODE === "development") {
  Object.assign(window, {
    __zamaProbe: (address: `0x${string}`, offload?: boolean | "auto" | "ours") =>
      import("./dev/probe.ts").then((m) => m.probeEncrypt(address, offload)),
  });
}

const host = document.getElementById("root");
if (!host) throw new Error("no #root in the document");

createRoot(host).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

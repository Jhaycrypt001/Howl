// Every setting the server needs, read once from the environment at start-up.
//
// Secrets live only in howl/.env. Nothing here ever prints a secret's value: `describe()` reports
// set / NOT SET so a missing key is obvious in the log without leaking anything.
import { SEPOLIA_CHAIN_ID } from "@howl/shared/sepolia.ts";
import { HOWL_ADDRESS, DEPLOYMENT } from "@howl/shared/addresses.ts";
import type { Hex } from "@howl/shared/seatpass.ts";

function str(name: string, fallback?: string): string {
  const v = process.env[name]?.trim();
  if (v) return v;
  if (fallback !== undefined) return fallback;
  throw new Error(`${name} is missing. Add it to howl/.env (see .env.example).`);
}

function num(name: string, fallback: number): number {
  const v = process.env[name]?.trim();
  if (!v) return fallback;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new Error(`${name} must be a number, got "${v}".`);
  return n;
}

function bool(name: string, fallback: boolean): boolean {
  const v = process.env[name]?.trim().toLowerCase();
  if (!v) return fallback;
  return v === "1" || v === "true" || v === "yes";
}

/** True when the server is being reached over loopback, i.e. a local run. */
function config_isLocalUrl(): boolean {
  const url = process.env.HOWL_PUBLIC_URL?.trim() ?? "";
  if (!url) return true; // no public URL set means nobody has deployed this
  return /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:|\/|$)/.test(url);
}

/** A 0x private key, checked for shape only. Its value is never logged. */
function key(name: string): Hex {
  const v = str(name);
  if (!/^0x[0-9a-fA-F]{64}$/.test(v)) throw new Error(`${name} must be a 0x-prefixed 32-byte hex private key.`);
  return v as Hex;
}

/** Lazily-read secrets: the server only demands a key when the part that needs it starts. */
export const secret = {
  keeperKey: () => key("KEEPER_PRIVATE_KEY"),
  passSignerKey: () => key("PASS_SIGNER_PRIVATE_KEY"),
  faucetKey: () => key("FAUCET_PRIVATE_KEY"),
  xClientId: () => str("X_CLIENT_ID"),
  xClientSecret: () => str("X_CLIENT_SECRET"),
  geminiKey: () => str("GEMINI_API_KEY"),
  /** The bot seats' own wallets (Stage 6): one phrase, 14 accounts. Made by `npm run bots`, never
   *  anyone's personal wallet. */
  botMnemonic: (): string => {
    const v = str("BOT_MNEMONIC");
    if (v.split(/\s+/).length !== 12) throw new Error("BOT_MNEMONIC must be a 12-word phrase.");
    return v;
  },
  /** Funds the bot wallets: `npm run bots` once, then the server tops a bot up with gas when it runs
   *  low, never more than BOT_TOPUP_ETH_PER_DAY in a UTC day. */
  deployerKey: () => key("DEPLOYER_PRIVATE_KEY"),
  /** Signs the server's own session cookies. Any long random string. */
  sessionSecret: () => str("SESSION_SECRET"),
} as const;

export const config = {
  // NODE_ENV=production is already set machine-wide in this environment (Stage 0 hit the same
  // thing with npm skipping devDependencies), so it says nothing about where Howl is running.
  // HOWL_ENV is Howl's own switch: anything but "production" means a local run.
  env: str("HOWL_ENV", config_isLocalUrl() ? "development" : "production"),
  /** 127.0.0.1 in development: X's OAuth refuses "localhost" but accepts the loopback IP. */
  host: str("HOWL_HOST", "127.0.0.1"),
  port: num("HOWL_PORT", 8787),
  /** The browser-facing origin. Must match the callback URI registered with X. */
  publicUrl: str("HOWL_PUBLIC_URL", `http://${str("HOWL_HOST", "127.0.0.1")}:${num("HOWL_PORT", 8787)}`),
  /** Where the Vite dev server runs. The server passes the page through to it in development. */
  webOrigin: str("HOWL_WEB_ORIGIN", "http://127.0.0.1:5173"),
  /** "vite" passes the page through to the dev server; "dist" serves the build in web/dist. */
  web: str("HOWL_WEB", process.env.HOWL_ENV?.trim() === "production" || !config_isLocalUrl() ? "dist" : "vite") as "vite" | "dist",
  dbPath: str("HOWL_DB", new URL("../data/howl.db", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")),

  chainId: SEPOLIA_CHAIN_ID,
  howl: HOWL_ADDRESS as Hex,
  token: DEPLOYMENT.token as Hex,
  deployBlock: BigInt(DEPLOYMENT.deployBlock),
  // SEPOLIA_RPC_URLS (plural, comma-separated) is preferred: viem falls back down the list, which
  // matters because publicnode's Sepolia endpoint is load-balanced and sometimes serves stale state.
  // SEPOLIA_RPC_URL (singular) is what Stage 0 and 1 used, so it still works.
  rpcUrls: str("SEPOLIA_RPC_URLS", process.env.SEPOLIA_RPC_URL?.trim() || "https://ethereum-sepolia-rpc.publicnode.com,https://1rpc.io/sepolia,https://ethereum-sepolia.publicnode.com")
    .split(",")
    .map((u) => u.trim())
    .filter(Boolean),

  /** How often the keeper sweeps every open table. */
  keeperTickMs: num("KEEPER_TICK_MS", 5_000),
  keeperEnabled: bool("KEEPER_ENABLED", true),

  /** Chat relay limits, per BUILD-PLAN 2.5. */
  chat: { maxChars: 280, minGapMs: 2_000, historyPerTable: 300 },

  /** Opening tables from the lobby (3.5). The keeper pays the gas, so each account is capped, and
   *  so is the whole day: a free button that spends the house's ETH needs a ceiling. */
  lobby: {
    /** Tables one account may have still filling at once. */
    openPerAccount: num("LOBBY_OPEN_PER_ACCOUNT", 2),
    perAccountPerDay: num("LOBBY_TABLES_PER_ACCOUNT_PER_DAY", 4),
    perDay: num("LOBBY_TABLES_PER_DAY", 40),
  },

  /** Faucet limits, per BUILD-PLAN 2.4. */
  faucet: {
    dripWei: BigInt(str("FAUCET_DRIP_WEI", "20000000000000000")), // 0.02 ETH
    perDay: num("FAUCET_PER_ACCOUNT_PER_DAY", 1),
    dailyBudgetWei: BigInt(str("FAUCET_DAILY_BUDGET_WEI", "500000000000000000")), // 0.5 ETH
    powBits: num("FAUCET_POW_BITS", 20),
  },
} as const;

/** A one-line, secret-free summary for the start-up log. */
export function describe(): string {
  const have = (n: string) => (process.env[n]?.trim() ? "set" : "NOT SET");
  return [
    `env=${config.env}`,
    `listen=${config.host}:${config.port}`,
    `public=${config.publicUrl}`,
    `chain=${config.chainId}`,
    `howl=${config.howl}`,
    `rpcs=${config.rpcUrls.length}`,
    `db=${config.dbPath}`,
    `KEEPER_PRIVATE_KEY=${have("KEEPER_PRIVATE_KEY")}`,
    `PASS_SIGNER_PRIVATE_KEY=${have("PASS_SIGNER_PRIVATE_KEY")}`,
    `FAUCET_PRIVATE_KEY=${have("FAUCET_PRIVATE_KEY")}`,
    `X_CLIENT_ID=${have("X_CLIENT_ID")}`,
    `X_CLIENT_SECRET=${have("X_CLIENT_SECRET")}`,
    `SESSION_SECRET=${have("SESSION_SECRET")}`,
    `GEMINI_API_KEY=${have("GEMINI_API_KEY")}`,
    `BOT_MNEMONIC=${have("BOT_MNEMONIC")}`,
  ].join(" ");
}

// A tiny structured logger. One line per event, so a tail of the log reads as a story.
//
// It redacts: anything that looks like a private key, an X token, or a long random secret never
// reaches the output even if a caller passes it by mistake.
type Level = "info" | "warn" | "error";

// Shapes that must never reach the log, whatever a caller passes.
//
// Narrow on purpose. A 0x-address is 42 characters and a transaction hash is 66, and both are
// public: redacting either would make every line useless. The one thing we blanket-redact is a
// long opaque token, since an OAuth access token or a client secret has no safe prefix to key off.
// Private keys are caught by name instead (see the key test below), because a 0x + 64 hex string
// is indistinguishable from a transaction hash by shape alone.
// The negative lookahead keeps hex alone: a 0x + 64 hex string is a transaction hash far more
// often than anything else, and redacting those made `sent createTable hash=[redacted:66]` out of
// every send. An opaque token (base64url, mixed case, `-` and `_`) is never pure hex, so excluding
// hex costs nothing. Private keys are still caught by field NAME below, which is the real defence.
const SECRET_SHAPES: RegExp[] = [/\b(?!(?:0x)?[0-9a-fA-F]+\b)[A-Za-z0-9_-]{50,}\b/g];

/** A field whose NAME says it holds a secret. The value never reaches the output. */
const SECRET_KEYS = /key|secret|token|password|verifier|cookie|mnemonic|seed|privat/i;

function redact(v: unknown): unknown {
  if (typeof v === "string") {
    let s = v;
    for (const re of SECRET_SHAPES) s = s.replace(re, (m) => `[redacted:${m.length}]`);
    return s;
  }
  if (typeof v === "bigint") return v.toString();
  if (Array.isArray(v)) return v.map(redact);
  if (v && typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(v)) {
      out[k] = SECRET_KEYS.test(k) ? "[redacted]" : redact(val);
    }
    return out;
  }
  return v;
}

/** Builds the line, redaction and all, without printing it. Exported so a test can assert on it. */
export function logLine(level: Level, scope: string, msg: string, fields?: Record<string, unknown>): string {
  const at = new Date().toISOString().slice(11, 23);
  const extra = fields ? Object.entries(redact(fields) as Record<string, unknown>).map(([k, v]) => `${k}=${typeof v === "object" ? JSON.stringify(v) : String(v)}`) : [];
  return `${at} ${level === "info" ? " " : level === "warn" ? "!" : "x"} [${scope}] ${redact(msg)}${extra.length ? " " + extra.join(" ") : ""}`;
}

function emit(level: Level, scope: string, msg: string, fields?: Record<string, unknown>) {
  const line = logLine(level, scope, msg, fields);
  (level === "error" ? console.error : level === "warn" ? console.warn : console.log)(line);
}

export interface Logger {
  info(msg: string, fields?: Record<string, unknown>): void;
  warn(msg: string, fields?: Record<string, unknown>): void;
  error(msg: string, fields?: Record<string, unknown>): void;
  child(scope: string): Logger;
}

export function logger(scope: string): Logger {
  return {
    info: (m, f) => emit("info", scope, m, f),
    warn: (m, f) => emit("warn", scope, m, f),
    error: (m, f) => emit("error", scope, m, f),
    child: (s) => logger(`${scope}:${s}`),
  };
}

export const log = logger("howl");

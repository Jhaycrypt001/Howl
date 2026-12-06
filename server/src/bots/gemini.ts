// Gemini, for what the bots say and whom they suspect. The one file that holds the key.
//
// Three rules, because many people at once will be playing against these bots:
//   1. The key goes in the `x-goog-api-key` header and nowhere else: never a URL, never a log line.
//   2. Every call goes through one limiter: so many a minute and so many a day, across every table.
//      A free-tier key has hard per-minute and per-day quotas, and a quota blown at 9am is a game
//      with silent bots for the rest of the day.
//   3. A slow, refused or failing call returns null, never an exception. The caller falls back to
//      the bots' own lines, so a Gemini outage makes the bots plainer, never stops a game.
import { secret } from "../config.ts";
import { one, run, utcDay } from "../db.ts";
import { log } from "../log.ts";

const logg = log.child("bots:gemini");

const API = "https://generativelanguage.googleapis.com/v1beta/models";

function envNum(name: string, fallback: number): number {
  const v = Number(process.env[name]?.trim());
  return Number.isFinite(v) && v > 0 ? v : fallback;
}

/** Tried in order on every call: one that's overloaded or slow hands the call to the next. One that
 *  answers "no such model" is skipped for the rest of the process. */
const MODELS = (process.env.GEMINI_MODELS?.trim() || "gemini-3.5-flash-lite,gemini-flash-lite-latest,gemini-3.1-flash-lite,gemini-3.5-flash")
  .split(",")
  .map((m) => m.trim())
  .filter((m) => /^[a-z0-9.-]+$/.test(m));

// Measured Dec 3 from this machine: gemini-3.5-flash-lite answers a table's beat in 3.5–7 s, but
// under Google's "high demand" a call can 503 at once or hang past 20 s. So a single call gets 10 s,
// and a beat gets 22 s across models before the bots fall back to their own lines.
export const GEMINI_LIMITS = {
  perMinute: envNum("GEMINI_RPM", 12),
  perDay: envNum("GEMINI_PER_DAY", 1500),
  timeoutMs: envNum("GEMINI_TIMEOUT_MS", 10_000),
  budgetMs: envNum("GEMINI_BUDGET_MS", 22_000),
};

/** Calls in the last minute, as timestamps. */
const recent: number[] = [];
/** Set by a 429: nothing is sent before this. */
let coolUntil = 0;
/** Models that answered "not found": skipped for the rest of the process. */
const dead = new Set<string>();
let lastModel: string | null = null;
let lastError: string | null = null;

function usedToday(): { calls: number; fails: number } {
  const r = one<{ calls: number; fails: number }>("SELECT calls, fails FROM bot_llm_usage WHERE day = ?", utcDay());
  return { calls: Number(r?.calls ?? 0), fails: Number(r?.fails ?? 0) };
}

function count(field: "calls" | "fails"): void {
  run(
    `INSERT INTO bot_llm_usage (day, calls, fails) VALUES (?, ?, ?)
     ON CONFLICT(day) DO UPDATE SET ${field} = ${field} + 1`,
    utcDay(),
    field === "calls" ? 1 : 0,
    field === "fails" ? 1 : 0,
  );
}

export function geminiConfigured(): boolean {
  return !!process.env.GEMINI_API_KEY?.trim();
}

/** Why a call can't go out right now, or null if it can. */
function refusal(): string | null {
  if (!geminiConfigured()) return "no GEMINI_API_KEY";
  const t = Date.now();
  if (t < coolUntil) return `rate-limited by Gemini for ${Math.ceil((coolUntil - t) / 1000)}s`;
  while (recent.length && t - recent[0]! > 60_000) recent.shift();
  if (recent.length >= GEMINI_LIMITS.perMinute) return `this server's own limit of ${GEMINI_LIMITS.perMinute} calls a minute`;
  if (usedToday().calls >= GEMINI_LIMITS.perDay) return `this server's own limit of ${GEMINI_LIMITS.perDay} calls a day`;
  if (!MODELS.some((m) => !dead.has(m))) return "no Gemini model left that answers";
  return null;
}

/** True when a call made now would be sent. */
export function geminiAvailable(): boolean {
  return refusal() === null;
}

export interface GeminiStatus {
  configured: boolean;
  available: boolean;
  why: string | null;
  model: string | null;
  callsToday: number;
  failsToday: number;
  perDay: number;
  perMinute: number;
  lastError: string | null;
}

export function geminiStatus(): GeminiStatus {
  const why = refusal();
  const u = usedToday();
  return {
    configured: geminiConfigured(),
    available: why === null,
    why,
    model: lastModel,
    callsToday: u.calls,
    failsToday: u.fails,
    perDay: GEMINI_LIMITS.perDay,
    perMinute: GEMINI_LIMITS.perMinute,
    lastError,
  };
}

/** "23s" or "1.5s" from a 429's RetryInfo, in ms. */
function retryDelayOf(body: unknown): number {
  const details = (body as { error?: { details?: { retryDelay?: string }[] } })?.error?.details ?? [];
  for (const d of details) {
    const m = /^(\d+(?:\.\d+)?)s$/.exec(d.retryDelay ?? "");
    if (m) return Math.ceil(Number(m[1]) * 1000);
  }
  return 60_000;
}

/** Strips anything that could be a key from an error before it is logged. */
function clean(s: string): string {
  return s.replace(/AIza[0-9A-Za-z_-]{20,}/g, "[key]").slice(0, 200);
}

/**
 * One JSON answer from Gemini, shaped by `schema` (an OpenAPI-style response schema).
 * Returns null whenever it can't: no key, over a limit, slow, refused, or unreadable.
 */
export async function askJson<T>(system: string, prompt: string, schema: object, opts: { temperature?: number; maxTokens?: number } = {}): Promise<T | null> {
  // A model that 404s, 503s or runs out its time hands the call to the next one, for as long as the
  // beat's budget lasts. Under 2.5 s left isn't worth a request: no model answers that fast under load.
  const deadline = Date.now() + GEMINI_LIMITS.budgetMs;
  for (const model of MODELS) {
    if (dead.has(model)) continue;
    const left = deadline - Date.now();
    if (left < 2_500 || refusal()) return null;
    const out = await callOnce<T>(model, system, prompt, schema, opts, Math.min(GEMINI_LIMITS.timeoutMs, left));
    if (out !== NEXT_MODEL) return out;
  }
  return null;
}

const NEXT_MODEL = Symbol("next model");

async function callOnce<T>(
  model: string,
  system: string,
  prompt: string,
  schema: object,
  opts: { temperature?: number; maxTokens?: number },
  timeoutMs: number,
): Promise<T | null | typeof NEXT_MODEL> {
  recent.push(Date.now());
  count("calls");

  const generationConfig: Record<string, unknown> = {
    responseMimeType: "application/json",
    responseSchema: schema,
    temperature: opts.temperature ?? 1.0,
    maxOutputTokens: opts.maxTokens ?? 500,
  };
  // Thinking costs seconds a table doesn't have; a line of banter needs none of it.
  if (model.startsWith("gemini-2.5")) generationConfig.thinkingConfig = { thinkingBudget: 0 };
  else if (model.startsWith("gemini-3")) generationConfig.thinkingConfig = { thinkingLevel: "minimal" };

  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const res = await fetch(`${API}/${model}:generateContent`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": secret.geminiKey() },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system }] },
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        generationConfig,
      }),
      signal: ac.signal,
    });
    const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    const apiMsg = (body as { error?: { message?: string } } | null)?.error?.message ?? `HTTP ${res.status}`;
    if (res.status === 429) {
      coolUntil = Date.now() + retryDelayOf(body);
      throw new Error(`429 from ${model}; cooling down ${Math.round((coolUntil - Date.now()) / 1000)}s`);
    }
    if (res.status === 404) {
      dead.add(model);
      count("fails");
      lastError = clean(`${model}: ${apiMsg}`);
      logg.warn("a Gemini model isn't available to this key; trying the next", { model, err: lastError });
      return NEXT_MODEL;
    }
    if (res.status === 503 || res.status === 500) {
      // "High demand": Google's side, and usually one model at a time. Try the next one now.
      count("fails");
      lastError = clean(`${model}: ${apiMsg}`);
      logg.warn("a Gemini model is overloaded; trying the next", { model, status: res.status });
      return NEXT_MODEL;
    }
    if (!res.ok) throw new Error(`${model}: ${apiMsg}`);
    const cand = (body as { candidates?: { content?: { parts?: { text?: string }[] }; finishReason?: string }[] })?.candidates?.[0];
    const text = cand?.content?.parts?.map((p) => p.text ?? "").join("") ?? "";
    if (!text) throw new Error(`${model} returned no text (${cand?.finishReason ?? "no candidate"})`);
    lastModel = model;
    lastError = null;
    return JSON.parse(text) as T;
  } catch (e) {
    count("fails");
    if (e instanceof Error && e.name === "AbortError") {
      // Slow under load, like a 503 that took its time to say so: the next model may be quicker.
      lastError = clean(`${model} took over ${timeoutMs} ms`);
      logg.warn("a Gemini model was too slow; trying the next", { model, ms: timeoutMs });
      return NEXT_MODEL;
    }
    const why = clean(e instanceof Error ? e.message : String(e));
    lastError = why;
    logg.warn("gemini call failed; the bots use their own lines", { err: why });
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export { MODELS };

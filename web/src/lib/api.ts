// Talking to Howl's own server. Same origin always: the page is served by the API server (or by
// Vite, which passes these paths through), so the session cookie rides along without any CORS.

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/** True when the failure means "the server isn't there", not "the server said no". */
export const isUnreachable = (e: unknown): boolean =>
  e instanceof TypeError || (e instanceof ApiError && (e.status === 502 || e.status === 503 || e.status === 504 || e.code === "unreachable"));

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers: Record<string, string> = { accept: "application/json" };
  if (init.body !== undefined) headers["content-type"] = "application/json";
  const res = await fetch(path, { credentials: "same-origin", ...init, headers: { ...headers, ...(init.headers as Record<string, string> | undefined) } });
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    // Not JSON. In development that is Vite's own error page when the API server is down.
    if (!res.ok) throw new ApiError(res.status, "unreachable", "Howl's server isn't answering.");
  }
  if (!res.ok) {
    const d = data as { error?: string; message?: string } | null;
    throw new ApiError(res.status, d?.error ?? `http_${res.status}`, d?.message ?? `The server answered ${res.status}.`);
  }
  return data as T;
}

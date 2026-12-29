/**
 * Same-origin API client. Every request has a timeout and mutations carry the
 * per-session CSRF token held only in this module's memory.
 *
 * The optional `setTransport` hook lets the static browser demo route the exact
 * same API calls to an in-tab SQLite-WASM instance instead of HTTP.
 */

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly details: string[] = [],
    readonly confirmToken?: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export type Query = Record<string, string | number | boolean | null | undefined>;

export type ApiTransport = (
  method: "GET" | "POST" | "PUT" | "PATCH",
  path: string,
  query?: Query,
  body?: unknown,
) => Promise<unknown>;

const TIMEOUT_MS = 15_000;
let csrfToken: string | null = null;
let transport: ApiTransport | null = null;

export function setCsrfToken(token: string): void {
  csrfToken = token;
}

export function setTransport(fn: ApiTransport | null): void {
  transport = fn;
}

async function fetchWithTimeout(
  input: string,
  init: RequestInit,
  ms = TIMEOUT_MS,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    return await fetch(input, { ...init, signal: controller.signal, credentials: "same-origin" });
  } catch (e) {
    if (controller.signal.aborted) throw new ApiError(0, "The request timed out.");
    throw new ApiError(0, e instanceof Error ? e.message : "Network error.");
  } finally {
    clearTimeout(timer);
  }
}

interface ErrorBody {
  error?: { message?: string; details?: string[]; confirmToken?: string };
}

async function handle<T>(res: Response): Promise<T> {
  const body = (await res.json().catch(() => ({}))) as unknown;
  if (!res.ok) {
    const err = (body as ErrorBody).error;
    throw new ApiError(
      res.status,
      err?.message ?? `Request failed (${res.status})`,
      err?.details ?? [],
      err?.confirmToken,
    );
  }
  return body as T;
}

export function withQuery(path: string, query: Query = {}): string {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) {
    if (v !== undefined && v !== null && v !== "") params.set(k, String(v));
  }
  const s = params.toString();
  return s ? `${path}?${s}` : path;
}

export async function get<T>(path: string, query?: Query): Promise<T> {
  if (transport) return (await transport("GET", path, query)) as T;
  const headers: Record<string, string> = csrfToken ? { "X-CSRF-Token": csrfToken } : {};
  return handle<T>(await fetchWithTimeout(withQuery(path, query), { method: "GET", headers }));
}

export async function send<T>(
  method: "POST" | "PUT" | "PATCH",
  path: string,
  body: unknown,
): Promise<T> {
  if (transport) return (await transport(method, path, undefined, body)) as T;
  if (!csrfToken) throw new ApiError(0, "Session not ready yet.");
  return handle<T>(
    await fetchWithTimeout(
      path,
      {
        method,
        headers: { "Content-Type": "application/json", "X-CSRF-Token": csrfToken },
        body: JSON.stringify(body),
      },
      60_000,
    ),
  );
}

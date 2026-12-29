import { createApiRouter } from "./api/router.ts";
import type { AssetMap } from "./assets.ts";
import type { Ctx } from "./domain/context.ts";
import { AppError } from "./domain/errors.ts";
import {
  applySecurityHeaders,
  localPolicy,
  readCookie,
  SESSION_COOKIE,
  type SessionStore,
  safeEqual,
  sessionCookie,
} from "./security.ts";

export interface AppOptions {
  ctx: Ctx;
  sessions: SessionStore;
  assets: AssetMap;
  /** Read on every request, so a server started on port 0 can fill it in after binding. */
  port: () => number;
}

function json(status: number, body: unknown, extra?: Record<string, string>): Response {
  const headers = new Headers({
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  for (const [k, v] of Object.entries(extra ?? {})) headers.set(k, v);
  applySecurityHeaders(headers);
  return new Response(JSON.stringify(body), { status, headers });
}

function errorResponse(e: AppError): Response {
  return json(e.status, {
    error: {
      code: e.code,
      message: e.message,
      ...(e.details ? { details: e.details } : {}),
      ...(e.confirmToken ? { confirmToken: e.confirmToken } : {}),
    },
  });
}

function queryObject(url: URL): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of url.searchParams) {
    if (k in out) throw new AppError(400, "validation_failed", `duplicate query parameter ${k}`);
    out[k] = v;
  }
  return out;
}

async function readBody(req: Request, max: number): Promise<unknown> {
  const type = req.headers.get("content-type") ?? "";
  if (!/^application\/json(\s*;\s*charset=utf-8)?$/i.test(type.trim())) {
    throw new AppError(415, "unsupported_media_type", "send application/json");
  }
  const declared = Number(req.headers.get("content-length") ?? "0");
  if (declared > max) throw new AppError(413, "payload_too_large", "request body is too large");
  if (!req.body) throw new AppError(400, "bad_request", "request body is required");
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel();
      throw new AppError(413, "payload_too_large", "request body is too large");
    }
    chunks.push(value);
  }
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
    return JSON.parse(text) as unknown;
  } catch {
    throw new AppError(400, "bad_request", "request body is not valid UTF-8 JSON");
  }
}

export function createApp(opts: AppOptions): {
  fetch: (req: Request) => Promise<Response>;
  getPatterns: RegExp[];
} {
  const { ctx, sessions, assets } = opts;
  const router = createApiRouter(ctx);
  const policy = () => localPolicy(opts.port());

  const page = assets.get("/");
  if (!page) throw new Error("web build produced no page");
  const { body: pageBody, type: pageType } = page;

  function servePage(req: Request): Response {
    const headers = new Headers({ "Content-Type": pageType, "Cache-Control": "no-store" });
    applySecurityHeaders(headers);
    // Mint a session only for a real page load: a GET whose fetch destination
    // is a document. HEAD requests and cross-site subresource loads never mint sessions.
    const dest = req.headers.get("sec-fetch-dest");
    const isPageLoad = req.method === "GET" && (dest === null || dest === "document");
    if (isPageLoad) {
      const existing = sessions.get(readCookie(req, SESSION_COOKIE));
      if (!existing) {
        const minted = sessions.create();
        headers.append("Set-Cookie", sessionCookie(minted.token));
      }
    }
    return new Response(pageBody, { status: 200, headers });
  }

  async function handleApi(req: Request, url: URL): Promise<Response> {
    const fetchSite = req.headers.get("sec-fetch-site");
    if (fetchSite !== null && fetchSite !== "same-origin" && fetchSite !== "none") {
      throw new AppError(403, "forbidden", "cross-site requests are refused");
    }
    const session = sessions.get(readCookie(req, SESSION_COOKIE));
    if (!session) throw new AppError(401, "unauthenticated", "no session; reload the app");
    const access = policy();

    const { route, allow } = router.match(req.method, url.pathname);
    if (allow.length === 0) throw new AppError(404, "not_found", "no such endpoint");
    if (!route) {
      return json(
        405,
        { error: { code: "bad_request", message: "method not allowed" } },
        { Allow: allow.join(", ") },
      );
    }
    if (route.method !== "GET") {
      const origin = req.headers.get("origin");
      if (!origin || !access.origins.has(origin)) {
        throw new AppError(403, "forbidden", "missing or foreign Origin");
      }
      const csrf = req.headers.get("x-csrf-token");
      if (!csrf || csrf.length > 128 || !safeEqual(csrf, session.csrfToken)) {
        throw new AppError(403, "forbidden", "missing or invalid CSRF token");
      }
    }
    const body = await router.dispatch({
      method: req.method,
      pathname: url.pathname,
      query: queryObject(url),
      readBody: (max) => readBody(req, max),
      csrfToken: session.csrfToken,
    });
    return json(200, body);
  }

  async function fetch(req: Request): Promise<Response> {
    try {
      const access = policy();
      const host = req.headers.get("host");
      if (!host || !access.hosts.has(host.toLowerCase())) {
        throw new AppError(421, "misdirected_request", "unexpected Host header");
      }
      const url = new URL(req.url);
      if (url.pathname === "/health") {
        if (req.method !== "GET") throw new AppError(405, "bad_request", "method not allowed");
        return json(200, { ok: true });
      }
      if (url.pathname.startsWith("/api/")) return await handleApi(req, url);
      if (req.method !== "GET" && req.method !== "HEAD") {
        throw new AppError(405, "bad_request", "method not allowed");
      }
      if (url.pathname === "/" || url.pathname === "/index.html") return servePage(req);
      if (url.pathname === "/favicon.ico") {
        const headers = new Headers({ "Cache-Control": "public, max-age=86400" });
        applySecurityHeaders(headers);
        return new Response(null, { status: 204, headers });
      }
      const asset = assets.get(url.pathname);
      if (!asset) throw new AppError(404, "not_found", "not found");
      const headers = new Headers({
        "Content-Type": asset.type,
        "Cache-Control": "public, max-age=31536000, immutable",
      });
      applySecurityHeaders(headers);
      return new Response(asset.body, { status: 200, headers });
    } catch (e) {
      if (e instanceof AppError) return errorResponse(e);
      console.error("unhandled error", e instanceof Error ? e.message : e);
      return json(500, { error: { code: "internal", message: "internal error" } });
    }
  }

  return { fetch, getPatterns: router.getPatterns };
}

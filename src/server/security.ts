import { timingSafeEqual } from "node:crypto";
import { APP } from "../shared/brand.ts";

/**
 * Session model:
 * - The server binds 127.0.0.1 only. Every request must carry a loopback Host
 *   (127.0.0.1:<port> or localhost:<port>), which defeats DNS rebinding.
 * - Loading the app page mints a session automatically (no sign-in). The
 *   session token lives only in an HttpOnly, Secure, SameSite=Strict cookie;
 *   the server keeps only its SHA-256 in memory.
 * - Every /api route except /health needs that session.
 * - Mutations also need a same-origin Origin header and the per-session CSRF
 *   token in X-CSRF-Token, compared in constant time.
 */
export const SESSION_COOKIE = APP.cookieName;
export const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const MAX_SESSIONS = 200;

function randomToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return Buffer.from(bytes).toString("base64url");
}

function sha256(value: string): Buffer {
  return Buffer.from(new Bun.CryptoHasher("sha256").update(value).digest());
}

/** Constant-time string equality via fixed-length digests. */
export function safeEqual(a: string, b: string): boolean {
  return timingSafeEqual(sha256(a), sha256(b));
}

interface SessionEntry {
  csrfToken: string;
  expiresAt: number;
}

export class SessionStore {
  private readonly sessions = new Map<string, SessionEntry>();

  constructor(private readonly clock: () => number = Date.now) {}

  create(): { token: string; csrfToken: string } {
    this.prune();
    while (this.sessions.size >= MAX_SESSIONS) {
      const oldest = this.sessions.keys().next().value;
      if (oldest === undefined) break;
      this.sessions.delete(oldest);
    }
    const token = randomToken();
    const csrfToken = randomToken();
    this.sessions.set(sha256(token).toString("hex"), {
      csrfToken,
      expiresAt: this.clock() + SESSION_TTL_MS,
    });
    return { token, csrfToken };
  }

  get(token: string | null): SessionEntry | null {
    if (!token || token.length > 128) return null;
    const entry = this.sessions.get(sha256(token).toString("hex"));
    if (!entry) return null;
    if (entry.expiresAt <= this.clock()) {
      this.sessions.delete(sha256(token).toString("hex"));
      return null;
    }
    return entry;
  }

  get size(): number {
    return this.sessions.size;
  }

  private prune(): void {
    const now = this.clock();
    for (const [k, v] of this.sessions) if (v.expiresAt <= now) this.sessions.delete(k);
  }
}

export function readCookie(req: Request, name: string): string | null {
  const header = req.headers.get("cookie");
  if (!header) return null;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq < 0) continue;
    if (part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
  }
  return null;
}

export function sessionCookie(token: string): string {
  return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${SESSION_TTL_MS / 1000}`;
}

export interface AccessPolicy {
  hosts: ReadonlySet<string>;
  origins: ReadonlySet<string>;
}

export function localPolicy(port: number): AccessPolicy {
  return {
    hosts: new Set([`127.0.0.1:${port}`, `localhost:${port}`]),
    origins: new Set([`http://127.0.0.1:${port}`, `http://localhost:${port}`]),
  };
}

export const CONTENT_SECURITY_POLICY = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ");

export function applySecurityHeaders(headers: Headers): void {
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("X-Frame-Options", "DENY");
  headers.set("Strict-Transport-Security", "max-age=31536000");
  headers.set("Content-Security-Policy", CONTENT_SECURITY_POLICY);
  headers.set("Referrer-Policy", "no-referrer");
  headers.set("Cross-Origin-Opener-Policy", "same-origin");
  headers.set("Cross-Origin-Resource-Policy", "same-origin");
  headers.set("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=()");
}

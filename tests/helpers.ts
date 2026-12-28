import { createApp } from "../src/server/app.ts";
import type { AssetMap } from "../src/server/assets.ts";
import { openDatabase } from "../src/server/db/schema.ts";
import { type Ctx, fixedClock } from "../src/server/domain/context.ts";
import { SessionStore } from "../src/server/security.ts";
import { seedDemo, seedReferenceData } from "../src/server/seed/seed.ts";
import type { Db } from "../src/shared/db.ts";

export const NOW = "2026-12-16T12:00:00.000Z";

/** Empty schema + reference data (categories, projects, services, accounts). */
export function freshCtx(): Ctx {
  const db = openDatabase(":memory:");
  seedReferenceData(db);
  return { db, now: fixedClock(NOW) };
}

/** Full synthetic demo. */
export function seededCtx(): Ctx {
  const db = openDatabase(":memory:");
  seedDemo(db);
  return { db, now: fixedClock(NOW) };
}

export function idOf(
  db: Db,
  table: "accounts" | "projects" | "services" | "categories",
  slug: string,
): number {
  const row = db
    .query<{ id: number }, [string]>(`SELECT id FROM ${table} WHERE slug = ?1`)
    .get(slug);
  if (!row) throw new Error(`${table}.${slug} missing`);
  return row.id;
}

export function count(db: Db, sql: string, ...params: (string | number)[]): number {
  return db.query<{ n: number }, (string | number)[]>(sql).get(...params)?.n ?? 0;
}

export function csv(
  rows: [
    date: string,
    description: string,
    amount: string,
    category?: string,
    reference?: string,
  ][],
): string {
  const withRef = rows.some((r) => r[4] !== undefined);
  const header = withRef
    ? "date,description,amount,category,reference"
    : "date,description,amount,category";
  const lines = rows.map((r) => {
    const base = [r[0], r[1], r[2], r[3] ?? ""];
    if (withRef) base.push(r[4] ?? "");
    return base.join(",");
  });
  return `${[header, ...lines].join("\n")}\n`;
}

export const PORT = 4317;
export const ORIGIN = `http://127.0.0.1:${PORT}`;

const STUB_ASSETS: AssetMap = new Map([
  [
    "/",
    {
      body: new TextEncoder().encode("<!doctype html><title>t</title>"),
      type: "text/html; charset=utf-8",
    },
  ],
  ["/app.js", { body: new TextEncoder().encode("export {}"), type: "text/javascript" }],
]);

export function testApp(ctx: Ctx = seededCtx()) {
  const app = createApp({
    ctx,
    sessions: new SessionStore(),
    assets: STUB_ASSETS,
    port: () => PORT,
  });
  const defaultHost = new URL(ORIGIN).host;
  const call = (path: string, init: RequestInit & { host?: string } = {}): Promise<Response> => {
    const headers = new Headers(init.headers);
    if (!headers.has("host")) headers.set("host", init.host ?? defaultHost);
    return app.fetch(new Request(`${ORIGIN}${path}`, { ...init, headers }));
  };
  return { app, ctx, call };
}

/** Loads the page (minting a session) and reads the CSRF token, like the browser does. */
export async function login(
  call: ReturnType<typeof testApp>["call"],
): Promise<{ cookie: string; csrf: string }> {
  const page = await call("/");
  const setCookie = page.headers.get("set-cookie") ?? "";
  const cookie = setCookie.split(";")[0] ?? "";
  const session = await call("/api/session", { headers: { cookie } });
  const body = (await session.json()) as { csrfToken: string };
  return { cookie, csrf: body.csrfToken };
}

export function mutation(
  auth: { cookie: string; csrf: string },
  method: string,
  body: unknown,
  extra: Record<string, string> = {},
): RequestInit {
  return {
    method,
    headers: {
      cookie: auth.cookie,
      origin: ORIGIN,
      "content-type": "application/json",
      "x-csrf-token": auth.csrf,
      ...extra,
    },
    body: JSON.stringify(body),
  };
}

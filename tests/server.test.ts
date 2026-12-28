import { afterAll, describe, expect, test } from "bun:test";
import { loadConfig } from "../src/server/config.ts";
import { openDatabase } from "../src/server/db/schema.ts";
import { fixedClock } from "../src/server/domain/context.ts";
import { seedDemo } from "../src/server/seed/seed.ts";
import { LOOPBACK, startServer } from "../src/server/server.ts";
import { APP } from "../src/shared/brand.ts";

describe("server binding", () => {
  const db = openDatabase(":memory:");
  seedDemo(db);
  const started = startServer({
    ctx: { db, now: fixedClock("2026-12-16T00:00:00Z") },
    port: 0,
    production: true,
  });
  afterAll(async () => (await started).stop(true));

  test("listens on 127.0.0.1 only and serves the built app", async () => {
    const server = await started;
    expect(LOOPBACK).toBe("127.0.0.1");
    expect(server.hostname).toBe("127.0.0.1");
    const base = `http://127.0.0.1:${server.port}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const page = await fetch(`${base}/`, { signal: controller.signal });
      expect(page.status).toBe(200);
      const html = await page.text();
      const script = /src="\.\/(chunk-[a-z0-9]+\.js)"/.exec(html)?.[1];
      expect(script).toBeDefined();
      const js = await fetch(`${base}/${script}`, { signal: controller.signal });
      expect(js.status).toBe(200);
      expect(js.headers.get("x-content-type-options")).toBe("nosniff");
    } finally {
      clearTimeout(timer);
    }
  });
});

describe("config", () => {
  const portVar = `${APP.envPrefix}_PORT`;
  const dbVar = `${APP.envPrefix}_DB`;

  test("uses app-prefixed variables only and ignores generic PORT/DATABASE_URL", () => {
    const c = loadConfig({
      PORT: "80",
      DATABASE_URL: "postgres://elsewhere",
      [dbVar]: ":memory:",
    });
    expect(c.port).toBe(4317);
    expect(c.dbPath).toBe(":memory:");
  });

  test("rejects bad ports", () => {
    expect(() => loadConfig({ [portVar]: "80" })).toThrow();
    expect(() => loadConfig({ [portVar]: "4317; rm" })).toThrow();
    expect(loadConfig({ [portVar]: "5123" }).port).toBe(5123);
  });
});

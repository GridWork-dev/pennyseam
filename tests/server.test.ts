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

  test("accepts a valid under-2 MB quote-heavy CSV whose JSON body exceeds 2.2 MB", async () => {
    const server = await started;
    const base = `http://127.0.0.1:${server.port}`;
    const page = await fetch(`${base}/`);
    const cookie = (page.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    const { csrfToken } = (await (
      await fetch(`${base}/api/session`, { headers: { cookie } })
    ).json()) as { csrfToken: string };
    const accountId =
      db.query<{ id: number }, []>("SELECT id FROM accounts WHERE slug = 'vellumfield-card'").get()
        ?.id ?? 0;
    const text = `date,description,amount,note\n${`2026-04-02,QUOTE SHOP,-1.00,"${'""'.repeat(490)}"\n`.repeat(1960)}`;
    expect(text.length).toBeGreaterThan(1_970_000);
    expect(text.length).toBeLessThanOrEqual(2_000_000);
    const body = JSON.stringify({ accountId, sourceName: "quotes.csv", csv: text });
    expect(Buffer.byteLength(body, "utf8")).toBeGreaterThan(2_200_000);
    const res = await fetch(`${base}/api/imports`, {
      method: "POST",
      headers: {
        cookie,
        origin: base,
        "content-type": "application/json",
        "x-csrf-token": csrfToken,
      },
      body,
    });
    expect(res.status).toBe(200);
    const json = (await res.json()) as { insertedCount: number };
    expect(json.insertedCount).toBe(1960);
  });

  test("enforces the 2,000,000 UTF-8 byte CSV limit on multi-byte letters and keeps the 4,100,000-byte wire cap", async () => {
    const server = await started;
    const base = `http://127.0.0.1:${server.port}`;
    const page = await fetch(`${base}/`);
    const cookie = (page.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    const { csrfToken } = (await (
      await fetch(`${base}/api/session`, { headers: { cookie } })
    ).json()) as { csrfToken: string };
    const accountId =
      db.query<{ id: number }, []>("SELECT id FROM accounts WHERE slug = 'pebbleknot-wallet'").get()
        ?.id ?? 0;
    const post = (csvText: string) =>
      fetch(`${base}/api/imports`, {
        method: "POST",
        headers: {
          cookie,
          origin: base,
          "content-type": "application/json",
          "x-csrf-token": csrfToken,
        },
        body: JSON.stringify({ accountId, sourceName: "utf8.csv", csv: csvText }),
      });

    // Build a CSV of 2-byte (é) and 3-byte (漢) letters whose code-unit length is under 900k.
    const header = "date,description,amount,note\n";
    const row = `2026-04-03,UTF8 SHOP,-1.00,${"é漢".repeat(400)}\n`;
    const bodyRows = row.repeat(986);
    const prefix = `${header}${bodyRows}2026-04-03,UTF8 SHOP,-1.00,`;
    const padLen = 2_000_000 - Buffer.byteLength(`${prefix}\n`, "utf8");
    const exactCsv = `${prefix}${"a".repeat(padLen)}\n`;
    const overCsv = `${prefix}${"a".repeat(padLen + 1)}\n`;
    expect(exactCsv.length).toBeLessThan(1_000_000);
    expect(Buffer.byteLength(exactCsv, "utf8")).toBe(2_000_000);
    expect(Buffer.byteLength(overCsv, "utf8")).toBe(2_000_001);

    const overRes = await post(overCsv);
    expect(overRes.status).toBe(413);
    const overJson = (await overRes.json()) as { error?: { message: string } };
    expect(overJson.error?.message).toBe(
      "Nothing from this file was imported. It is larger than 2 MB. Split it into smaller files of whole days.",
    );

    const okRes = await post(exactCsv);
    expect(okRes.status).toBe(200);
    expect(((await okRes.json()) as { insertedCount: number }).insertedCount).toBe(987);

    // A 2,000,001-byte ASCII CSV also gets the same 413 guidance (within the 4,100,000-byte wire cap).
    const asciiRow = `2026-04-04,ASCII,-1.00,${"x".repeat(977)}\n`;
    const asciiOver = `${header}${asciiRow.repeat(2000)}2026-04-04,ASCII,-1.00,${"x".repeat(500)}\n`;
    expect(Buffer.byteLength(asciiOver, "utf8")).toBeGreaterThan(2_000_000);
    const asciiRes = await post(asciiOver);
    expect(asciiRes.status).toBe(413);
    expect(((await asciiRes.json()) as { error?: { message: string } }).error?.message).toBe(
      "Nothing from this file was imported. It is larger than 2 MB. Split it into smaller files of whole days.",
    );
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

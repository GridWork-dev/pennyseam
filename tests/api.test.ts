import { describe, expect, test } from "bun:test";
import { APP } from "../src/shared/brand.ts";
import type {
  DevSpendSummary,
  ImportResult,
  TransactionDetail,
  TransactionList,
} from "../src/shared/types.ts";
import { count, csv, login, mutation, ORIGIN, seededCtx, testApp } from "./helpers.ts";

describe("transport and session security", () => {
  test("/health needs no session and carries the security headers", async () => {
    const { call } = testApp();
    const res = await call("/health");
    expect(res.status).toBe(200);
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("x-frame-options")).toBe("DENY");
    expect(res.headers.get("strict-transport-security")).toContain("max-age=");
    expect(res.headers.get("content-security-policy")).toContain("default-src 'none'");
    expect(res.headers.get("access-control-allow-origin")).toBeNull();
  });

  test("a non-loopback Host (DNS rebinding) is refused everywhere", async () => {
    const { call } = testApp();
    for (const host of [
      "evil.example:4317",
      "127.0.0.1.nip.io:4317",
      "127.0.0.1:9999",
      "192.0.2.5:4317",
    ]) {
      expect((await call("/health", { host })).status).toBe(421);
      expect((await call("/", { host })).status).toBe(421);
    }
    expect((await call("/health", { host: "localhost:4317" })).status).toBe(200);
  });

  test("loading the page mints a Secure, HttpOnly, SameSite=Strict session cookie once", async () => {
    const { call } = testApp();
    const first = await call("/");
    const cookie = first.headers.get("set-cookie") ?? "";
    expect(cookie).toMatch(new RegExp(`^${APP.cookieName}=[A-Za-z0-9_-]{43};`));
    for (const flag of ["Path=/", "HttpOnly", "Secure", "SameSite=Strict"])
      expect(cookie).toContain(flag);
    const again = await call("/", { headers: { cookie: cookie.split(";")[0] ?? "" } });
    expect(again.headers.get("set-cookie")).toBeNull();
  });

  test("every registered API GET route needs the session", async () => {
    const { app, call } = testApp();
    const paths = app.getPatterns.map((pattern) => {
      const path = pattern.source.slice(1, -1).replaceAll("\\/", "/").replace("(\\d{1,9})", "1");
      expect(pattern.test(path)).toBe(true);
      return path.endsWith("/summary") ? `${path}?month=2026-11` : path;
    });
    expect(paths.length).toBe(11);
    for (const path of paths) {
      expect((await call(path)).status).toBe(401);
      expect((await call(path, { headers: { cookie: `${APP.cookieName}=forged` } })).status).toBe(
        401,
      );
    }
    expect((await call("/api/demo/reset", { method: "POST" })).status).toBe(401);
  });

  test("cross-site fetches are refused even with a session", async () => {
    const { call } = testApp();
    const auth = await login(call);
    const res = await call("/api/meta", {
      headers: { cookie: auth.cookie, "sec-fetch-site": "cross-site" },
    });
    expect(res.status).toBe(403);
  });
});

describe("CSRF and request validation on mutations", () => {
  const body = { dismissed: true };

  test("needs the CSRF token, a matching session and a same-origin Origin", async () => {
    const { call } = testApp();
    const auth = await login(call);
    const other = await login(call);
    const path = "/api/alerts/dismiss-all";
    const without = mutation(auth, "POST", body);
    (without.headers as Record<string, string>)["x-csrf-token"] = "";
    expect((await call(path, without)).status).toBe(403);
    expect(
      (await call(path, mutation({ cookie: auth.cookie, csrf: "x".repeat(43) }, "POST", body)))
        .status,
    ).toBe(403);
    expect(
      (await call(path, mutation({ cookie: auth.cookie, csrf: other.csrf }, "POST", body))).status,
    ).toBe(403);
    expect(
      (await call(path, mutation(auth, "POST", body, { origin: "https://evil.example" }))).status,
    ).toBe(403);
    expect((await call(path, mutation(auth, "POST", body, { origin: "null" }))).status).toBe(403);
    const noOrigin = mutation(auth, "POST", body);
    delete (noOrigin.headers as Record<string, string>).origin;
    expect((await call(path, noOrigin)).status).toBe(403);
    expect((await call(path, mutation(auth, "POST", body))).status).toBe(200);
    expect(
      (await call(path, mutation(auth, "POST", body, { origin: "http://localhost:4317" }))).status,
    ).toBe(200);
  });

  test("rejects wrong content types, oversized and malformed bodies, and unknown keys", async () => {
    const { call } = testApp();
    const auth = await login(call);
    const path = "/api/alerts/dismiss-all";
    expect(
      (await call(path, mutation(auth, "POST", body, { "content-type": "text/plain" }))).status,
    ).toBe(415);
    const big = mutation(auth, "POST", { dismissed: true, pad: "x".repeat(70_000) });
    expect((await call(path, big)).status).toBe(413);
    const broken = { ...mutation(auth, "POST", body), body: "{not json" };
    expect((await call(path, broken)).status).toBe(400);
    const latin1 = {
      ...mutation(auth, "POST", body),
      body: new Uint8Array([0x7b, 0xff, 0xfe, 0x7d]),
    };
    expect((await call(path, latin1)).status).toBe(400);
    const extra = await call(path, mutation(auth, "POST", { dismissed: true, admin: true }));
    expect(extra.status).toBe(400);
    expect(((await extra.json()) as { error: { code: string } }).error.code).toBe(
      "validation_failed",
    );
  });

  test("query strings are validated strictly", async () => {
    const { call } = testApp();
    const auth = await login(call);
    const get = (path: string) => call(path, { headers: { cookie: auth.cookie } });
    expect((await get("/api/transactions?limit=5000")).status).toBe(400);
    expect((await get("/api/transactions?scope=everything")).status).toBe(400);
    expect((await get("/api/transactions?bogus=1")).status).toBe(400);
    expect((await get("/api/transactions?q=a&q=b")).status).toBe(400);
    expect((await get("/api/dashboard?from=2026-13")).status).toBe(400);
    expect((await get("/api/dev-spend/summary")).status).toBe(400);
    expect((await get("/api/nope")).status).toBe(404);
    expect(
      (await call("/api/rules", { method: "DELETE", headers: { cookie: auth.cookie } })).status,
    ).toBe(405);
  });
});

describe("editing through the API", () => {
  test("split a charge, see history, revert; the original never changes", async () => {
    const ctx = seededCtx();
    const { call } = testApp(ctx);
    const auth = await login(call);
    const list = (await (
      await call("/api/transactions?q=BORAGEFIELD&limit=1", { headers: { cookie: auth.cookie } })
    ).json()) as TransactionList;
    const txn = list.items[0];
    if (!txn) throw new Error("no txn");
    const original = ctx.db
      .query<{ original_json: string; amount_cents: number }, [number]>(
        "SELECT original_json, amount_cents FROM transactions WHERE id = ?1",
      )
      .get(txn.id);
    const half = Math.trunc(txn.amountCents / 2);
    const overhead =
      ctx.db.query<{ id: number }, []>("SELECT id FROM projects WHERE is_overhead = 1").get()?.id ??
      0;
    const firstLine = txn.lines[0];
    if (!firstLine) throw new Error("no line");
    const lines = [
      {
        amountCents: half,
        scope: "personal",
        categoryId: firstLine.categoryId,
        projectId: null,
        serviceId: null,
      },
      {
        amountCents: txn.amountCents - half,
        scope: "business",
        categoryId: firstLine.categoryId,
        projectId: overhead,
        serviceId: null,
        note: "office snacks",
      },
    ];

    const unbalanced = await call(
      `/api/transactions/${txn.id}/classification`,
      mutation(auth, "PUT", {
        expectedVersion: txn.version,
        lines: [{ ...lines[0], amountCents: half }],
      }),
    );
    expect(unbalanced.status).toBe(400);
    const floaty = await call(
      `/api/transactions/${txn.id}/classification`,
      mutation(auth, "PUT", {
        expectedVersion: txn.version,
        lines: [{ ...lines[0], amountCents: txn.amountCents + 0.5 }],
      }),
    );
    expect(floaty.status).toBe(400);

    const saved = await call(
      `/api/transactions/${txn.id}/classification`,
      mutation(auth, "PUT", { expectedVersion: txn.version, lines, reason: "shared purchase" }),
    );
    expect(saved.status).toBe(200);
    const detail = ((await saved.json()) as { transaction: TransactionDetail }).transaction;
    expect(detail.source).toBe("split");
    expect(detail.lines.map((l) => l.amountCents).reduce((a, b) => a + b, 0)).toBe(txn.amountCents);
    expect(detail.history.map((h) => h.action)).toEqual(["initial", "split"]);
    expect(detail.history[1]?.reason).toBe("shared purchase");

    const stale = await call(
      `/api/transactions/${txn.id}/classification`,
      mutation(auth, "PUT", { expectedVersion: txn.version, lines }),
    );
    expect(stale.status).toBe(409);

    const reverted = await call(
      `/api/transactions/${txn.id}/revert`,
      mutation(auth, "POST", { expectedVersion: detail.version }),
    );
    expect(reverted.status).toBe(200);
    const after = ((await reverted.json()) as { transaction: TransactionDetail }).transaction;
    expect(after.source).toBe(txn.source);
    expect(after.history.map((h) => h.action)).toEqual(["initial", "split", "revert"]);
    expect(
      ctx.db
        .query<{ original_json: string; amount_cents: number }, [number]>(
          "SELECT original_json, amount_cents FROM transactions WHERE id = ?1",
        )
        .get(txn.id),
    ).toEqual(original);
  });

  test("CSV import over the API is idempotent", async () => {
    const ctx = seededCtx();
    const { call } = testApp(ctx);
    const auth = await login(call);
    const before = count(ctx.db, "SELECT COUNT(*) AS n FROM transactions");
    const accountId =
      ctx.db
        .query<{ id: number }, []>("SELECT id FROM accounts WHERE slug = 'pebbleknot-wallet'")
        .get()?.id ?? 0;
    const file = csv([
      ["2026-12-14", "WALLET CARD LINTWASH & PRESS", "-7.25", "Shopping", "PW-T1"],
    ]);
    const first = (await (
      await call(
        "/api/imports",
        mutation(auth, "POST", { accountId, sourceName: "t.csv", csv: file }),
      )
    ).json()) as ImportResult;
    const second = (await (
      await call(
        "/api/imports",
        mutation(auth, "POST", { accountId, sourceName: "t.csv", csv: file }),
      )
    ).json()) as ImportResult;
    expect([first.insertedCount, second.insertedCount, second.duplicateCount]).toEqual([1, 0, 1]);
    expect(count(ctx.db, "SELECT COUNT(*) AS n FROM transactions")).toBe(before + 1);
    const badName = await call(
      "/api/imports",
      mutation(auth, "POST", { accountId, sourceName: "../../etc/passwd", csv: file }),
    );
    expect(badName.status).toBe(400);
  });

  test("rules, projects, subscriptions and the monthly dev-spend summary round-trip", async () => {
    const { call } = testApp();
    const auth = await login(call);
    const projects = await call(
      "/api/projects",
      mutation(auth, "POST", { name: "Pebbleknot Studio", color: "#123abc" }),
    );
    expect(projects.status).toBe(200);
    expect(((await projects.json()) as { project: { slug: string } }).project.slug).toBe(
      "pebbleknot-studio",
    );
    expect(
      (await call("/api/projects", mutation(auth, "POST", { name: "<script>", color: "red" })))
        .status,
    ).toBe(400);
    expect((await call("/api/projects/1", mutation(auth, "PATCH", { active: false }))).status).toBe(
      409,
    );

    const subs = (await (
      await call("/api/subscriptions", { headers: { cookie: auth.cookie } })
    ).json()) as { subscriptions: { id: number; status: string }[] };
    const active = subs.subscriptions.find((s) => s.status === "active");
    if (!active) throw new Error("no subscription");
    expect(
      (
        await call(
          `/api/subscriptions/${active.id}`,
          mutation(auth, "PATCH", { status: "cancelled", cancelledOn: "2026-12-01" }),
        )
      ).status,
    ).toBe(200);
    expect(
      (await call(`/api/subscriptions/${active.id}`, mutation(auth, "PATCH", { status: "paused" })))
        .status,
    ).toBe(400);

    const agg = await call("/api/dev-spend/summary?month=2026-11", {
      headers: { cookie: auth.cookie },
    });
    const json = (await agg.json()) as DevSpendSummary;
    expect(json.schema).toBe(APP.summarySchema);
    expect(json.demo).toBe(true);
    expect(agg.headers.get("cache-control")).toBe("no-store");
  });

  test("demo reset needs an explicit confirmation", async () => {
    const { call } = testApp();
    const auth = await login(call);
    expect((await call("/api/demo/reset", mutation(auth, "POST", {}))).status).toBe(400);
    expect(
      (await call("/api/demo/reset", mutation(auth, "POST", { confirm: "reset-demo-data" })))
        .status,
    ).toBe(200);
  });

  test("ORIGIN constant is loopback", () => {
    expect(new URL(ORIGIN).hostname).toBe("127.0.0.1");
  });
});

import { describe, expect, test } from "bun:test";
import initSqlJs from "sql.js";
import { z } from "zod";
import { createApiRouter } from "../src/server/api/router.ts";
import { dashboardQuery } from "../src/server/api/schemas.ts";
import { migrate } from "../src/server/db/ddl.ts";
import { fixedClock } from "../src/server/domain/context.ts";
import { dashboard, devSpendSummary } from "../src/server/domain/reports.ts";
import { seedDemo } from "../src/server/seed/seed.ts";
import { sha256Hex } from "../src/shared/sha256.ts";
import { wrapSqlJs } from "../src/web/static-runtime.ts";
import { NOW, seededCtx } from "./helpers.ts";

describe("pure sha256Hex", () => {
  test("matches Bun.CryptoHasher across empty, short, UTF-8 and multi-block inputs", () => {
    for (const input of [
      "",
      "abc",
      "ref\u0000AC-100123",
      "émoji-€-日本語-csv-row",
      "x".repeat(55),
      "x".repeat(56),
      "x".repeat(64),
      "x".repeat(1000),
    ]) {
      const expected = new Bun.CryptoHasher("sha256").update(input).digest("hex");
      expect(sha256Hex(input)).toBe(expected);
    }
  });
});

describe("browser SQLite-WASM adapter", () => {
  test("runs the same schema, seed and API router and matches bun:sqlite to the cent", async () => {
    const SQL = await initSqlJs();
    const wasmDb = wrapSqlJs(new SQL.Database());
    try {
      wasmDb.run("PRAGMA foreign_keys = ON");
      migrate(wasmDb);
      const seeded = seedDemo(wasmDb);
      expect(seeded.transactions).toBe(649);
      expect(() => wasmDb.run("DELETE FROM transactions WHERE id = 1")).toThrow(/immutable/);

      const native = seededCtx();
      try {
        const range = { scope: "combined" as const, from: "2026-01", to: "2026-12" };
        expect(dashboard(wasmDb, range)).toEqual(dashboard(native.db, range));
        expect(devSpendSummary(wasmDb, "2026-11")).toEqual(devSpendSummary(native.db, "2026-11"));
      } finally {
        native.db.close();
      }

      const router = createApiRouter({ db: wasmDb, now: fixedClock(NOW) });
      const meta = (await router.dispatch({
        method: "GET",
        pathname: "/api/meta",
        query: {},
        readBody: async () => ({}),
        csrfToken: "in-tab",
      })) as { demo: boolean; accounts: unknown[] };
      expect(meta.demo).toBe(true);
      expect(meta.accounts).toHaveLength(5);
    } finally {
      wasmDb.close();
    }
  });

  test("disables Zod JIT compilation so strict CSP never triggers eval/Function", () => {
    expect(z.config().jitless).toBe(true);
    expect(dashboardQuery.safeParse({ scope: "combined" }).success).toBe(true);
  });
});

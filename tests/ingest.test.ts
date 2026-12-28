import { describe, expect, test } from "bun:test";
import { parseCsv, toCsvField } from "../src/server/domain/csv.ts";
import { AppError } from "../src/server/domain/errors.ts";
import { importStatement, parseStatement } from "../src/server/domain/ingest.ts";
import { count, csv, freshCtx, idOf } from "./helpers.ts";

const statement = csv([
  ["2026-11-01", "BORAGEFIELD GROCERS #0412", "-45.10", "Groceries"],
  ["2026-11-02", "CINDERKETTLE COFFEE #7", "-4.50", "Restaurants"],
  ["2026-11-02", "CINDERKETTLE COFFEE #7", "-4.50", "Restaurants"],
  ["2026-11-03", "INTEREST PAYMENT", "1.23", "Interest"],
]);

function totals(ctx: ReturnType<typeof freshCtx>): { n: number; sum: number } {
  return (
    ctx.db
      .query<{ n: number; sum: number }, []>(
        "SELECT COUNT(*) AS n, COALESCE(SUM(amount_cents), 0) AS sum FROM transactions",
      )
      .get() ?? { n: 0, sum: 0 }
  );
}

describe("idempotent ingestion", () => {
  test("re-importing the same file adds nothing and keeps totals", () => {
    const ctx = freshCtx();
    const accountId = idOf(ctx.db, "accounts", "reedsluice-checking");
    const first = importStatement(ctx, { accountId, sourceName: "a.csv", csv: statement });
    expect(first).toMatchObject({ rowCount: 4, insertedCount: 4, duplicateCount: 0 });
    const before = totals(ctx);
    expect(before).toEqual({ n: 4, sum: -4510 - 450 - 450 + 123 });
    const second = importStatement(ctx, { accountId, sourceName: "a-again.csv", csv: statement });
    expect(second).toMatchObject({ insertedCount: 0, duplicateCount: 4 });
    expect(totals(ctx)).toEqual(before);
    expect(count(ctx.db, "SELECT COUNT(*) AS n FROM allocations")).toBe(4);
  });

  test("two identical charges on one day both count, exactly once each", () => {
    const ctx = freshCtx();
    const accountId = idOf(ctx.db, "accounts", "reedsluice-checking");
    importStatement(ctx, { accountId, sourceName: "a.csv", csv: statement });
    expect(
      count(
        ctx.db,
        "SELECT COUNT(*) AS n FROM transactions WHERE description LIKE 'CINDERKETTLE COFFEE%'",
      ),
    ).toBe(2);
  });

  test("an overlapping export counts shared rows once", () => {
    const ctx = freshCtx();
    const accountId = idOf(ctx.db, "accounts", "reedsluice-checking");
    importStatement(ctx, { accountId, sourceName: "nov.csv", csv: statement });
    const overlap = csv([
      ["2026-11-02", "CINDERKETTLE COFFEE #7", "-4.50", "Restaurants"],
      ["2026-11-02", "CINDERKETTLE COFFEE #7", "-4.50", "Restaurants"],
      ["2026-11-03", "INTEREST PAYMENT", "1.23", "Interest"],
      ["2026-11-04", "MUNICIPAL POWER & WATER", "-88.00", "Utilities"],
    ]);
    const res = importStatement(ctx, { accountId, sourceName: "overlap.csv", csv: overlap });
    expect(res).toMatchObject({ insertedCount: 1, duplicateCount: 3 });
    expect(totals(ctx).n).toBe(5);
  });

  test("the same row on another account is a different transaction", () => {
    const ctx = freshCtx();
    importStatement(ctx, {
      accountId: idOf(ctx.db, "accounts", "reedsluice-checking"),
      sourceName: "a.csv",
      csv: statement,
    });
    const res = importStatement(ctx, {
      accountId: idOf(ctx.db, "accounts", "pebbleknot-wallet"),
      sourceName: "b.csv",
      csv: statement,
    });
    expect(res.insertedCount).toBe(4);
  });
});

describe("validation", () => {
  test("one bad row rejects the whole file and writes nothing", () => {
    const ctx = freshCtx();
    const accountId = idOf(ctx.db, "accounts", "reedsluice-checking");
    const bad = csv([
      ["2026-11-01", "OK ROW", "-1.00"],
      ["2026-13-01", "BAD DATE", "-1.00"],
      ["2026-11-02", "BAD AMOUNT", "-1.005"],
    ]);
    let err: unknown;
    try {
      importStatement(ctx, { accountId, sourceName: "bad.csv", csv: bad });
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(AppError);
    expect((err as AppError).details?.length).toBe(2);
    expect(count(ctx.db, "SELECT COUNT(*) AS n FROM transactions")).toBe(0);
    expect(count(ctx.db, "SELECT COUNT(*) AS n FROM import_batches")).toBe(0);
  });

  test("requires the date, description and amount columns", () => {
    expect(() => parseStatement("date,amount\n2026-01-01,1.00\n")).toThrow(AppError);
  });

  test("rejects control characters and unterminated quotes", () => {
    expect(() => parseStatement('date,description,amount\n2026-01-01,"oops,1.00\n')).toThrow(
      AppError,
    );
    expect(() =>
      parseStatement("date,description,amount\n2026-01-01,bad\u0007bell,1.00\n"),
    ).toThrow(AppError);
  });

  test("skips zero-amount rows without failing", () => {
    const { rows, skippedZero } = parseStatement(
      "date,description,amount\n2026-01-01,AUTH HOLD,0.00\n2026-01-02,REAL,-1.00\n",
    );
    expect(rows.length).toBe(1);
    expect(skippedZero).toBe(1);
  });
});

describe("originals are immutable", () => {
  test("stored amounts are SQLite integers and the original row is kept verbatim", () => {
    const ctx = freshCtx();
    const accountId = idOf(ctx.db, "accounts", "reedsluice-checking");
    importStatement(ctx, { accountId, sourceName: "a.csv", csv: statement });
    expect(
      count(
        ctx.db,
        "SELECT COUNT(*) AS n FROM transactions WHERE typeof(amount_cents) <> 'integer'",
      ),
    ).toBe(0);
    expect(
      count(
        ctx.db,
        "SELECT COUNT(*) AS n FROM allocations WHERE typeof(amount_cents) <> 'integer'",
      ),
    ).toBe(0);
    const row = ctx.db
      .query<{ original_json: string }, []>(
        "SELECT original_json FROM transactions WHERE description LIKE 'BORAGEFIELD%'",
      )
      .get();
    expect(JSON.parse(row?.original_json ?? "{}")).toEqual({
      date: "2026-11-01",
      description: "BORAGEFIELD GROCERS #0412",
      amount: "-45.10",
      category: "Groceries",
    });
  });

  test("UPDATE and DELETE on imported transactions are refused by the database", () => {
    const ctx = freshCtx();
    importStatement(ctx, {
      accountId: idOf(ctx.db, "accounts", "reedsluice-checking"),
      sourceName: "a.csv",
      csv: statement,
    });
    expect(() => ctx.db.run("UPDATE transactions SET amount_cents = 1")).toThrow(/immutable/);
    expect(() => ctx.db.run("UPDATE transactions SET description = 'x'")).toThrow(/immutable/);
    expect(() => ctx.db.run("DELETE FROM transactions")).toThrow(/immutable/);
    expect(count(ctx.db, "SELECT COUNT(*) AS n FROM transactions")).toBe(4);
  });

  test("classification history is append-only", () => {
    const ctx = freshCtx();
    importStatement(ctx, {
      accountId: idOf(ctx.db, "accounts", "reedsluice-checking"),
      sourceName: "a.csv",
      csv: statement,
    });
    expect(() => ctx.db.run("UPDATE classification_events SET reason = 'x'")).toThrow(
      /append-only/,
    );
    expect(() => ctx.db.run("DELETE FROM classification_events")).toThrow(/append-only/);
  });

  test("REAL money values are refused by the STRICT schema", () => {
    const ctx = freshCtx();
    importStatement(ctx, {
      accountId: idOf(ctx.db, "accounts", "reedsluice-checking"),
      sourceName: "a.csv",
      csv: statement,
    });
    expect(() =>
      ctx.db.run(
        "INSERT INTO allocations (transaction_id, line_no, amount_cents, scope, category_id) VALUES (1, 9, 1.5, 'personal', 1)",
      ),
    ).toThrow();
  });
});

describe("CSV parser and serializer helpers", () => {
  test("CSV parser enforces row, column and field bounds directly", () => {
    const limits = { rows: 2, columns: 2, field: 3 };
    expect(parseCsv("abc,d\ne,f", limits)).toHaveLength(2);
    for (const text of ["a\nb\nc", "a,b,c", "a,b,c\n", "a,b,", "abcd,e", "a,abcd", '"abcd",x'])
      expect(() => parseCsv(text, limits)).toThrow("CSV limits exceeded");
  });

  test("CSV text export neutralizes formula prefixes before quoting", () => {
    for (const prefix of ["=", "+", "-", "@", "\t", "\r", "\n"]) {
      const field = `${prefix}SUM("a",2)`;
      expect(parseCsv(toCsvField(field))).toEqual([[`'${field}`]]);
    }
    expect(toCsvField("=1")).toBe("'=1");
    expect(toCsvField("A+B")).toBe("A+B");
  });
});

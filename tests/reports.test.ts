import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { exampleFiles } from "../scripts/examples.ts";
import { devSpendSummarySchema } from "../src/server/api/schemas.ts";
import { setManualClassification } from "../src/server/domain/classification.ts";
import { importStatement } from "../src/server/domain/ingest.ts";
import { dashboard, devSpend, devSpendSummary } from "../src/server/domain/reports.ts";
import { count, csv, freshCtx, idOf, seededCtx } from "./helpers.ts";

const RANGE = { from: "2025-11", to: "2026-12" };

describe("counting once", () => {
  const ctx = seededCtx();
  const { db } = ctx;

  test("every charge's lines add up to the charge", () => {
    expect(count(db, "SELECT COUNT(*) AS n FROM transactions")).toBeGreaterThan(500);
    expect(
      count(
        db,
        `SELECT COUNT(*) AS n FROM transactions t
         WHERE t.amount_cents <> (SELECT SUM(a.amount_cents) FROM allocations a WHERE a.transaction_id = t.id)`,
      ),
    ).toBe(0);
  });

  test("combined is exactly personal + business, overall and per month", () => {
    const p = dashboard(db, { scope: "personal", ...RANGE });
    const b = dashboard(db, { scope: "business", ...RANGE });
    const c = dashboard(db, { scope: "combined", ...RANGE });
    expect(c.spendCents).toBe(p.spendCents + b.spendCents);
    expect(c.incomeCents).toBe(p.incomeCents + b.incomeCents);
    expect(c.transferCents).toBeLessThanOrEqual(p.transferCents + b.transferCents);
    c.months.forEach((m, i) => {
      expect(m.personalSpendCents).toBe(p.months[i]?.personalSpendCents ?? -1);
      expect(m.businessSpendCents).toBe(b.months[i]?.businessSpendCents ?? -1);
    });
    expect(c.months.reduce((a, m) => a + m.personalSpendCents + m.businessSpendCents, 0)).toBe(
      c.spendCents,
    );
  });

  test("spend equals expense lines summed independently", () => {
    const raw = db
      .query<{ s: number }, []>(
        `SELECT -SUM(a.amount_cents) AS s FROM allocations a JOIN categories c ON c.id = a.category_id WHERE c.kind = 'expense'`,
      )
      .get();
    expect(dashboard(db, { scope: "combined", ...RANGE }).spendCents).toBe(raw?.s ?? -1);
  });

  test("monthly series covers ranges longer than 50 years within 2000-2099 without dropping totals", () => {
    const ctx = freshCtx();
    const acct = idOf(ctx.db, "accounts", "reedsluice-checking");
    const lateCtx = { db: ctx.db, now: () => "2065-12-31T12:00:00.000Z" };
    importStatement(lateCtx, {
      accountId: acct,
      sourceName: "span.csv",
      csv: csv([
        ["2001-01-15", "EARLY SHOP", "-12.34", "Groceries"],
        ["2065-12-15", "LATE SHOP", "-56.78", "Groceries"],
      ]),
    });
    const d = dashboard(ctx.db, { scope: "combined", from: "2001-01", to: "2065-12" });
    expect(d.months.length).toBe(65 * 12);
    expect(d.spendCents).toBe(1234 + 5678);
    expect(d.months.reduce((a, m) => a + m.personalSpendCents + m.businessSpendCents, 0)).toBe(
      d.spendCents,
    );
  });
});

describe("transfers between your own accounts", () => {
  test("the synthetic Reedsluice → Pebbleknot Wallet and Reedsluice → Vellumfield transfers appear on both sides and are excluded", () => {
    const { db } = seededCtx();
    const pairs = (out: string, inn: string, outAcct: string, inAcct: string): number =>
      count(
        db,
        `SELECT COUNT(*) AS n FROM transactions o JOIN transactions i
           ON i.posted_on = o.posted_on AND i.amount_cents = -o.amount_cents
         WHERE o.account_id = ?1 AND o.description = ?2 AND i.account_id = ?3 AND i.description = ?4`,
        idOf(db, "accounts", outAcct),
        out,
        idOf(db, "accounts", inAcct),
        inn,
      );
    expect(
      pairs(
        "PEBBLEKNOT WALLET TRANSFER",
        "TRANSFER FROM REEDSLUICE",
        "reedsluice-checking",
        "pebbleknot-wallet",
      ),
    ).toBe(14);
    expect(
      count(
        db,
        `SELECT COUNT(*) AS n FROM allocations a JOIN transactions t ON t.id = a.transaction_id JOIN categories c ON c.id = a.category_id
         WHERE t.description IN ('PEBBLEKNOT WALLET TRANSFER', 'TRANSFER FROM REEDSLUICE', 'VELLUMFIELD CARD AUTOPAY', 'PAYMENT RECEIVED - THANK YOU') AND c.kind <> 'transfer'`,
      ),
    ).toBe(0);
  });

  test("adding a transfer pair changes neither spending nor income; the purchase it funds counts once", () => {
    const ctx = freshCtx();
    const checking = idOf(ctx.db, "accounts", "reedsluice-checking");
    const wallet = idOf(ctx.db, "accounts", "pebbleknot-wallet");
    importStatement(ctx, {
      accountId: checking,
      sourceName: "c.csv",
      csv: csv([["2026-11-01", "RENT - BELFRYMOOR FLATS", "-1000.00", "Rent"]]),
    });
    const before = dashboard(ctx.db, { scope: "combined", from: "2026-11", to: "2026-11" });
    // One side at a time: each must be neutral on its own, not just net out.
    importStatement(ctx, {
      accountId: checking,
      sourceName: "c2.csv",
      csv: csv([["2026-11-09", "PEBBLEKNOT WALLET TRANSFER", "-200.00", "Transfer"]]),
    });
    const halfway = dashboard(ctx.db, { scope: "combined", from: "2026-11", to: "2026-11" });
    expect(halfway.spendCents).toBe(before.spendCents);
    expect(halfway.incomeCents).toBe(before.incomeCents);
    importStatement(ctx, {
      accountId: wallet,
      sourceName: "pw.csv",
      csv: csv([["2026-11-09", "TRANSFER FROM REEDSLUICE", "200.00", "Transfer", "PW-1"]]),
    });
    const after = dashboard(ctx.db, { scope: "combined", from: "2026-11", to: "2026-11" });
    expect(after.spendCents).toBe(before.spendCents);
    expect(after.incomeCents).toBe(before.incomeCents);
    expect(after.transferCents).toBe(before.transferCents + 20000);
    importStatement(ctx, {
      accountId: wallet,
      sourceName: "pw2.csv",
      csv: csv([["2026-11-10", "WALLET CARD LARDERHOOK MART", "-25.00", "Groceries", "PW-2"]]),
    });
    expect(
      dashboard(ctx.db, { scope: "combined", from: "2026-11", to: "2026-11" }).spendCents,
    ).toBe(before.spendCents + 2500);
  });
});

describe("dev spend and the monthly summary", () => {
  test("spreading shared overhead keeps totals exact and empties the overhead bucket", () => {
    const { db } = seededCtx();
    const plain = devSpend(db, { ...RANGE, allocateOverhead: false });
    const spread = devSpend(db, { ...RANGE, allocateOverhead: true });
    expect(spread.totalCents).toBe(plain.totalCents);
    expect(spread.byProject.reduce((a, p) => a + p.cents, 0)).toBe(plain.totalCents);
    expect(plain.byProject.some((p) => p.isOverhead)).toBe(true);
    expect(spread.byProject.some((p) => p.isOverhead)).toBe(false);
    expect(plain.byProject.filter((p) => !p.isOverhead).length).toBe(10);
    expect(plain.byService.reduce((a, s) => a + s.cents, 0)).toBe(plain.totalCents);
    expect(plain.excludedPersonalCents).toBeGreaterThan(0);
  });

  test("the aggregate holds only month, service, project and cents, and passes the strict schema", () => {
    const { db } = seededCtx();
    const agg = devSpendSummary(db, "2026-11");
    expect(devSpendSummarySchema.parse(agg)).toEqual(agg);
    expect(Object.keys(agg).sort()).toEqual([
      "byProject",
      "byService",
      "currency",
      "demo",
      "month",
      "schema",
      "totalCents",
    ]);
    expect(agg.byService.reduce((a, s) => a + s.cents, 0)).toBe(agg.totalCents);
    expect(agg.byProject.reduce((a, p) => a + p.cents, 0)).toBe(agg.totalCents);
    const text = JSON.stringify(agg);
    for (const leak of [
      "KILNRACK",
      "Kilnrack Compute",
      "PAYMENT",
      "Vellumfield",
      "Reedsluice",
      "Pebbleknot",
      "client",
      "description",
      "transaction",
    ]) {
      expect(text).not.toContain(leak);
    }
  });

  test("a split charge contributes only its business half; personal dev spend never appears", () => {
    const ctx = freshCtx();
    const { db } = ctx;
    const card = idOf(db, "accounts", "vellumfield-card");
    importStatement(ctx, {
      accountId: card,
      sourceName: "a.csv",
      csv: csv([
        ["2026-11-02", "HEDDLEPIN AI*API", "-100.00", "Software", "Q1"],
        ["2026-11-03", "RULERBENCH UI*PRO", "-12.00", "Software", "G1"],
      ]),
    });
    const q =
      db
        .query<{ id: number }, []>(
          "SELECT id FROM transactions WHERE description = 'HEDDLEPIN AI*API'",
        )
        .get()?.id ?? 0;
    const g =
      db
        .query<{ id: number }, []>(
          "SELECT id FROM transactions WHERE description = 'RULERBENCH UI*PRO'",
        )
        .get()?.id ?? 0;
    const ai = idOf(db, "categories", "ai");
    const heddlepin = idOf(db, "services", "heddlepin-ai");
    setManualClassification(ctx, q, {
      expectedVersion: 1,
      lines: [
        {
          amountCents: -6000,
          scope: "business",
          categoryId: ai,
          projectId: idOf(db, "projects", "wrenhook-bot"),
          serviceId: heddlepin,
        },
        {
          amountCents: -4000,
          scope: "personal",
          categoryId: ai,
          projectId: null,
          serviceId: heddlepin,
        },
      ],
    });
    setManualClassification(ctx, g, {
      expectedVersion: 1,
      lines: [
        {
          amountCents: -1200,
          scope: "personal",
          categoryId: idOf(db, "categories", "software"),
          projectId: null,
          serviceId: idOf(db, "services", "rulerbench-ui"),
        },
      ],
    });
    const agg = devSpendSummary(db, "2026-11");
    expect(agg.totalCents).toBe(6000);
    expect(agg.byService).toEqual([{ service: "heddlepin-ai", cents: 6000 }]);
    expect(agg.byProject).toEqual([{ project: "wrenhook-bot", cents: 6000 }]);
    expect(
      devSpend(db, { from: "2026-11", to: "2026-11", allocateOverhead: false })
        .excludedPersonalCents,
    ).toBe(5200);
  });
});

describe("synthetic example statements", () => {
  test("examples/ matches the generator", () => {
    for (const f of exampleFiles()) expect(readFileSync(f.path, "utf8")).toBe(f.csv);
  });

  test("importing an example into the seeded demo adds nothing", () => {
    const ctx = seededCtx();
    for (const f of exampleFiles()) {
      const slug = f.path.replace(/^.*\//, "").replace(/-2026-11\.synthetic\.csv$/, "");
      const res = importStatement(ctx, {
        accountId: idOf(ctx.db, "accounts", slug),
        sourceName: "example.csv",
        csv: f.csv,
      });
      expect(res.insertedCount).toBe(0);
      expect(res.duplicateCount).toBeGreaterThan(0);
    }
  });
});

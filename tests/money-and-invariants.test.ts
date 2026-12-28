import { describe, expect, test } from "bun:test";
import initSqlJs from "sql.js";
import { migrate } from "../src/server/db/ddl.ts";
import { revertToAutomatic, setManualClassification } from "../src/server/domain/classification.ts";
import { fixedClock } from "../src/server/domain/context.ts";
import { importStatement, MAX_IMPORT_ROWS, parseStatement } from "../src/server/domain/ingest.ts";
import { merchantKey } from "../src/server/domain/merchant.ts";
import {
  dashboard,
  devSpend,
  devSpendSummary,
  listTransactions,
} from "../src/server/domain/reports.ts";
import { listAlerts, listSubscriptions } from "../src/server/domain/subscriptions.ts";
import { SESSION_TTL_MS, SessionStore } from "../src/server/security.ts";
import { prng } from "../src/server/seed/generate.ts";
import { monthlyBarTotals } from "../src/web/components/charts.tsx";
import { wrapSqlJs } from "../src/web/static-runtime.ts";
import {
  devSpendDrilldown,
  overviewDrilldown,
  subscriptionAnnualCents,
} from "../src/web/view-helpers.ts";
import { csv, freshCtx, idOf, seededCtx } from "./helpers.ts";

describe("import deduplication with reused references", () => {
  test("a purchase, its refund and a third charge sharing reference R1 all count once", () => {
    const ctx = freshCtx();
    const accountId = idOf(ctx.db, "accounts", "vellumfield-card");
    const file = csv([
      ["2026-11-05", "BARROWSTALL GOODS", "-50.00", "Shopping", "R1"],
      ["2026-11-06", "BARROWSTALL GOODS REFUND", "50.00", "Shopping", "R1"],
      ["2026-11-07", "BARROWSTALL GOODS", "-9.00", "Shopping", "R1"],
    ]);
    const first = importStatement(ctx, { accountId, sourceName: "r1.csv", csv: file });
    expect(first.insertedCount).toBe(3);
    expect(first.duplicateCount).toBe(0);
    const dash = dashboard(ctx.db, { scope: "combined", from: "2026-11", to: "2026-11" });
    expect(dash.spendCents).toBe(900);
    const again = importStatement(ctx, { accountId, sourceName: "r1-again.csv", csv: file });
    expect(again.insertedCount).toBe(0);
    expect(again.duplicateCount).toBe(3);
  });

  test("twelve monthly files with the same mandate reference and equal rent all import once each", () => {
    const ctx = freshCtx();
    const accountId = idOf(ctx.db, "accounts", "reedsluice-checking");
    const files: string[] = [];
    for (let m = 1; m <= 12; m += 1) {
      const mm = String(m).padStart(2, "0");
      const file = csv([
        [`2026-${mm}-01`, "RENT - BELFRYMOOR FLATS", "-1850.00", "Rent", "MANDATE-4711"],
      ]);
      files.push(file);
      const res = importStatement(ctx, { accountId, sourceName: `rent-${mm}.csv`, csv: file });
      expect(res.insertedCount).toBe(1);
      expect(res.duplicateCount).toBe(0);
    }
    const dash = dashboard(ctx.db, { scope: "combined", from: "2026-01", to: "2026-12" });
    expect(dash.spendCents).toBe(12 * 185000);

    // Re-importing the exact same monthly file reports a duplicate and inserts nothing.
    const dup = importStatement(ctx, {
      accountId,
      sourceName: "rent-06-again.csv",
      csv: files[5] ?? "",
    });
    expect(dup.insertedCount).toBe(0);
    expect(dup.duplicateCount).toBe(1);
    expect(
      dashboard(ctx.db, { scope: "combined", from: "2026-01", to: "2026-12" }).spendCents,
    ).toBe(12 * 185000);
  });
});

describe("transfers between own accounts", () => {
  test("a $200 transfer pair reports $200.00 moved, not $400.00", () => {
    const ctx = freshCtx();
    importStatement(ctx, {
      accountId: idOf(ctx.db, "accounts", "reedsluice-checking"),
      sourceName: "out.csv",
      csv: csv([["2026-11-09", "PEBBLEKNOT WALLET TRANSFER", "-200.00", "Transfer"]]),
    });
    importStatement(ctx, {
      accountId: idOf(ctx.db, "accounts", "pebbleknot-wallet"),
      sourceName: "in.csv",
      csv: csv([["2026-11-09", "TRANSFER FROM REEDSLUICE", "200.00", "Transfer", "BW-1"]]),
    });
    const dash = dashboard(ctx.db, { scope: "combined", from: "2026-11", to: "2026-11" });
    expect(dash.transferCents).toBe(20000);
    expect(dash.spendCents).toBe(0);
    expect(dash.incomeCents).toBe(0);
  });
});

describe("drill-downs, chart tables and exact annual totals", () => {
  test("category, merchant and dev-spend drill-downs match Overview to the cent", () => {
    const { db } = seededCtx();
    for (const scope of ["combined", "personal", "business"] as const) {
      const dash = dashboard(db, { scope, from: "2026-01", to: "2026-12" });
      for (const cat of dash.byCategory) {
        const params = overviewDrilldown({ categoryId: cat.categoryId }, dash.from, dash.to);
        const list = listTransactions(db, {
          scope,
          categoryId: Number(params.categoryId),
          from: String(params.from),
          to: String(params.to),
          limit: 500,
          offset: 0,
        });
        expect(0 - list.sumCents).toBe(cat.spendCents);
      }
      for (const merch of dash.topMerchants) {
        const params = overviewDrilldown({ merchantKey: merch.merchantKey }, dash.from, dash.to);
        const list = listTransactions(db, {
          scope,
          merchantKey: String(params.merchantKey),
          from: String(params.from),
          to: String(params.to),
          limit: 500,
          offset: 0,
        });
        expect(0 - list.sumCents).toBe(merch.spendCents);
      }
    }

    const ds = devSpend(db, { from: "2026-07", to: "2026-12", allocateOverhead: false });
    const firstSvc = ds.byService[0];
    expect(firstSvc).toBeDefined();
    if (firstSvc) {
      const target = devSpendDrilldown("serviceId", firstSvc.serviceId, {
        from: ds.from,
        to: ds.to,
      });
      const list = listTransactions(db, {
        scope: target.scope,
        serviceId: Number(target.params.serviceId),
        from: target.params.from,
        to: target.params.to,
        limit: 500,
        offset: 0,
      });
      expect(0 - list.sumCents).toBe(firstSvc.cents);
    }
  });

  test("exact merchant filter does not pull in longer merchant names with the same prefix", () => {
    const ctx = freshCtx();
    const accountId = idOf(ctx.db, "accounts", "vellumfield-card");
    importStatement(ctx, {
      accountId,
      sourceName: "prefix.csv",
      csv: csv([
        ["2026-11-02", "CAIRNWAY MARKET", "-100.00", "Groceries", "NM-1"],
        ["2026-11-03", "CAIRNWAY MARKET CAFE", "-90.00", "Restaurants", "NM-2"],
      ]),
    });
    const list = listTransactions(ctx.db, {
      scope: "combined",
      merchantKey: "CAIRNWAY MARKET",
      from: "2026-11-01",
      to: "2026-11-30",
      limit: 50,
      offset: 0,
    });
    expect(list.total).toBe(1);
    expect(list.sumCents).toBe(-10000);
  });

  test("monthlyBarTotals keeps exact signed net totals for the table when a month has net refunds", () => {
    const series = [
      { key: "personal", label: "Personal", colorVar: "--gt-series-1" },
      { key: "business", label: "Business", colorVar: "--gt-series-2" },
    ];
    const { barTotals, netTotals } = monthlyBarTotals(["2026-08", "2026-09"], series, {
      personal: [-642789, 120000],
      business: [91228, 30000],
    });
    expect(barTotals).toEqual([91228, 150000]);
    expect(netTotals).toEqual([-642789 + 91228, 150000]);
  });

  test("annual subscription total adds monthly prices × 12 plus exact annual prices", () => {
    const { db } = seededCtx();
    const active = listSubscriptions(db).filter((s) => s.status === "active" && !s.lapsed);
    const combined = active.reduce((a, s) => a + subscriptionAnnualCents(s, "combined"), 0);
    const personal = active.reduce((a, s) => a + subscriptionAnnualCents(s, "personal"), 0);
    const business = active.reduce((a, s) => a + subscriptionAnnualCents(s, "business"), 0);
    expect(combined).toBe(3586171);
    expect(personal + business).toBe(combined);
  });
});

describe("subscription cadence, gaps and lapse handling", () => {
  test("seeded demo produces no false lapsed subscriptions and two equal bills 35 days apart do not establish", () => {
    const { db } = seededCtx();
    const subs = listSubscriptions(db);
    expect(subs.filter((s) => s.lapsed)).toEqual([]);
    expect(subs.length).toBe(23);
    expect(subs.filter((s) => s.status === "active").length).toBe(22);
    expect(listAlerts(db, "all").length).toBe(30);

    const ctx = freshCtx();
    importStatement(ctx, {
      accountId: idOf(ctx.db, "accounts", "vellumfield-card"),
      sourceName: "bistro.csv",
      csv: csv([
        ["2026-05-01", "MARROWTIN BISTRO", "-45.00", "Restaurants", "B1"],
        ["2026-06-05", "MARROWTIN BISTRO", "-45.00", "Restaurants", "B2"],
      ]),
    });
    expect(listSubscriptions(ctx.db)).toEqual([]);
  });

  test("a series that stopped in March 2025 is marked lapsed and excluded from totals by Dec 2026", () => {
    const ctx = freshCtx();
    const accountId = idOf(ctx.db, "accounts", "vellumfield-card");
    importStatement(ctx, {
      accountId,
      sourceName: "old.csv",
      csv: csv([
        ["2025-01-10", "RILLWEIR", "-12.00", "Entertainment", "O1"],
        ["2025-02-10", "RILLWEIR", "-12.00", "Entertainment", "O2"],
        ["2025-03-10", "RILLWEIR", "-12.00", "Entertainment", "O3"],
        ["2026-12-10", "BORAGEFIELD GROCERS", "-40.00", "Groceries", "G1"],
      ]),
    });
    const [sub] = listSubscriptions(ctx.db);
    expect(sub?.lapsed).toBe(true);
    const dash = dashboard(ctx.db, { scope: "combined", from: "2026-01", to: "2026-12" });
    expect(dash.activeSubscriptions).toBe(0);
    expect(dash.subscriptionMonthlyCents).toBe(0);
  });

  test("one skipped month keeps tracking, raises a price-increase alert and advances next expected", () => {
    const ctx = freshCtx();
    const accountId = idOf(ctx.db, "accounts", "vellumfield-card");
    importStatement(ctx, {
      accountId,
      sourceName: "gap.csv",
      csv: csv([
        ["2026-05-10", "WEIRSKIP", "-10.00", "Entertainment", "M1"],
        ["2026-06-10", "WEIRSKIP", "-10.00", "Entertainment", "M2"],
        ["2026-08-10", "WEIRSKIP", "-15.00", "Entertainment", "M3"],
        ["2026-09-10", "WEIRSKIP", "-15.00", "Entertainment", "M4"],
        ["2026-10-10", "WEIRSKIP", "-15.00", "Entertainment", "M5"],
      ]),
    });
    const [sub] = listSubscriptions(ctx.db);
    expect(sub?.currentAmountCents).toBe(1500);
    expect(sub?.nextExpectedOn).toBe("2026-11-10");
    expect(listAlerts(ctx.db, "all").some((a) => a.kind === "price_increase")).toBe(true);
  });

  test("a single charge five days late does not break an established series", () => {
    const ctx = freshCtx();
    const accountId = idOf(ctx.db, "accounts", "vellumfield-card");
    importStatement(ctx, {
      accountId,
      sourceName: "late.csv",
      csv: csv([
        ["2026-08-10", "TARDYRILL", "-10.00", "Entertainment", "L1"],
        ["2026-09-10", "TARDYRILL", "-10.00", "Entertainment", "L2"],
        ["2026-10-15", "TARDYRILL", "-10.00", "Entertainment", "L3"],
        ["2026-11-10", "TARDYRILL", "-10.00", "Entertainment", "L4"],
      ]),
    });
    const [sub] = listSubscriptions(ctx.db);
    expect(sub?.chargeCount).toBe(4);
    expect(sub?.lastChargedOn).toBe("2026-11-10");
  });

  test("annual slack accepts a renewal 6 days late, while 12-day monthly drift does not establish", () => {
    const annual = freshCtx();
    importStatement(annual, {
      accountId: idOf(annual.db, "accounts", "vellumfield-card"),
      sourceName: "annual.csv",
      csv: csv([
        ["2025-11-10", "ALMANACPIN CLUB", "-80.00", "Software", "Y1"],
        ["2026-11-16", "ALMANACPIN CLUB", "-80.00", "Software", "Y2"],
      ]),
    });
    expect(listSubscriptions(annual.db)[0]?.cadence).toBe("annual");

    const drift = freshCtx();
    importStatement(drift, {
      accountId: idOf(drift.db, "accounts", "vellumfield-card"),
      sourceName: "drift.csv",
      csv: csv([
        ["2026-01-05", "IRREGULAR SHOP", "-20.00", "Shopping", "D1"],
        ["2026-02-17", "IRREGULAR SHOP", "-20.00", "Shopping", "D2"],
      ]),
    });
    expect(listSubscriptions(drift.db)).toEqual([]);
  });
});

describe("date boundaries, triggers, validation and normalization", () => {
  test("month-end rows on 29th, 30th, 31st and leap-year Feb 29 are counted in all totals", () => {
    const ctx = freshCtx();
    const accountId = idOf(ctx.db, "accounts", "workshop-card");
    importStatement(ctx, {
      accountId,
      sourceName: "edges.csv",
      csv: csv([
        ["2024-02-29", "KILNRACK COMPUTE", "-10.00", "Cloud Services", "E1"],
        ["2025-02-28", "KILNRACK COMPUTE", "-20.00", "Cloud Services", "E2"],
        ["2026-01-31", "KILNRACK COMPUTE", "-30.00", "Cloud Services", "E3"],
        ["2026-03-29", "KILNRACK COMPUTE", "-40.00", "Cloud Services", "E4"],
        ["2026-04-30", "KILNRACK COMPUTE", "-50.00", "Cloud Services", "E5"],
      ]),
    });
    expect(
      dashboard(ctx.db, { scope: "combined", from: "2024-02", to: "2024-02" }).spendCents,
    ).toBe(1000);
    expect(
      dashboard(ctx.db, { scope: "combined", from: "2025-02", to: "2025-02" }).spendCents,
    ).toBe(2000);
    expect(
      dashboard(ctx.db, { scope: "combined", from: "2026-01", to: "2026-04" }).spendCents,
    ).toBe(12000);
  });

  test("INSERT OR REPLACE on imported transactions is blocked by recursive_triggers", () => {
    const ctx = freshCtx();
    const accountId = idOf(ctx.db, "accounts", "reedsluice-checking");
    importStatement(ctx, {
      accountId,
      sourceName: "immut.csv",
      csv: csv([["2026-11-01", "BORAGEFIELD", "-10.00", "Groceries"]]),
    });
    expect(() =>
      ctx.db.run(
        `INSERT OR REPLACE INTO transactions
         (id, account_id, source_key, posted_on, amount_cents, description, merchant_key, bank_category, external_ref, original_json, import_batch_id, created_at)
         SELECT id, account_id, source_key, posted_on, -99999, description, merchant_key, bank_category, external_ref, original_json, import_batch_id, created_at
         FROM transactions WHERE id = 1`,
      ),
    ).toThrow(/immutable/);
  });

  test("session expires after SESSION_TTL_MS, 5000-row cap rejects 5001, stale revert fails with 409", () => {
    let now = 1_000_000;
    const store = new SessionStore(() => now);
    const { token } = store.create();
    expect(store.get(token)).not.toBeNull();
    now += SESSION_TTL_MS;
    expect(store.get(token)).toBeNull();

    const ctx = freshCtx();
    const accountId = idOf(ctx.db, "accounts", "reedsluice-checking");
    const rows = Array.from({ length: MAX_IMPORT_ROWS + 1 }, (_, i) => [
      "2026-11-01",
      `M${i}`,
      "-1.00",
    ]) as [string, string, string][];
    expect(() =>
      importStatement(ctx, { accountId, sourceName: "big.csv", csv: csv(rows) }),
    ).toThrow(/5000/);

    importStatement(ctx, {
      accountId,
      sourceName: "one.csv",
      csv: csv([["2026-11-01", "ONE", "-5.00", "Dining"]]),
    });
    const id =
      ctx.db.query<{ id: number }, []>("SELECT id FROM transactions LIMIT 1").get()?.id ?? 0;
    setManualClassification(ctx, id, {
      expectedVersion: 1,
      lines: [
        {
          amountCents: -500,
          scope: "personal",
          categoryId: idOf(ctx.db, "categories", "groceries"),
          projectId: null,
          serviceId: null,
        },
      ],
    });
    expect(() => revertToAutomatic(ctx, id, 1)).toThrow(/changed/);
  });

  test("merchantKey preserves scripts and combining marks, splits spaced intermediaries and falls back on digit-only suffixes", () => {
    expect(merchantKey("PEBBLEKNOT *CRANKREEL")).toBe("CRANKREEL");
    expect(merchantKey("PEBBLEKNOT* BOOKS")).toBe("BOOKS");
    expect(merchantKey("PEBBLEKNOT *4029357733")).toBe("PEBBLEKNOT");
    expect(merchantKey("KILNRACK COMPUTE*INV-88213")).toBe("KILNRACK COMPUTE");
    expect(merchantKey("CAFÉ ROMA")).toBe("CAFÉ ROMA");
    expect(merchantKey("कैफ़े")).toBe("कैफ़े");
    expect(merchantKey("東京カフェ")).toBe("東京カフェ");
  });

  test("CSV validation counts bad rows, keeps true line numbers across blanks, rejects duplicate or empty headers, and warns on missing trailing newline", () => {
    const withBlank = "date,description,amount\n\n2026-11-01,OK,-5.00\nbad-date,,nope\n";
    let errMsg = "";
    let details: readonly string[] = [];
    try {
      parseStatement(withBlank);
    } catch (e: unknown) {
      if (e instanceof Error) errMsg = e.message;
      if (typeof e === "object" && e !== null && "details" in e) {
        details = (e as { details: readonly string[] }).details;
      }
    }
    expect(errMsg).toContain("1 row(s)");
    expect(details.every((d) => d.startsWith("line 4:"))).toBe(true);

    expect(() =>
      parseStatement("date,description,amount,note,note\n2026-11-01,OK,-5.00,a,b\n"),
    ).toThrow(/duplicate column/i);
    expect(() => parseStatement("date,description,amount,\n2026-11-01,OK,-5.00,x\n")).toThrow(
      /empty column/i,
    );

    const ctx = freshCtx();
    const res = importStatement(ctx, {
      accountId: idOf(ctx.db, "accounts", "reedsluice-checking"),
      sourceName: "no-eol.csv",
      csv: "date,description,amount\n2026-11-01,OK,-12.3",
    });
    expect(res.insertedCount).toBe(1);
    expect(res.warnings?.length).toBe(1);
  });

  test("static runtime sql.js transaction rolls back on error and enforces recursive_triggers", async () => {
    const SQL = await initSqlJs();
    const db = wrapSqlJs(new SQL.Database());
    db.run("PRAGMA foreign_keys = ON");
    db.run("PRAGMA recursive_triggers = ON");
    migrate(db);
    expect(() =>
      db.transaction(() => {
        db.run(
          "INSERT INTO projects (slug, name, color, is_overhead, active, sort_order) VALUES ('rollback-test', 'Rollback Test', '#123456', 0, 1, 99)",
        );
        throw new Error("boom");
      })(),
    ).toThrow("boom");
    const row = db
      .query<{ id: number }, []>("SELECT id FROM projects WHERE slug = 'rollback-test'")
      .get();
    expect(row).toBeNull();
    db.close();
  });
});

describe("property test: ledger sums agree with an independent input recount to the cent", () => {
  test("random rows, refunds, splits, transfers and reused references reconcile across overview, drill-downs, table and monthly export", () => {
    const rnd = prng(20261228);
    const int = (lo: number, hi: number): number => lo + Math.floor(rnd() * (hi - lo + 1));
    const pick = <T>(xs: readonly T[]): T => {
      const v = xs[Math.floor(rnd() * xs.length)];
      if (v === undefined) throw new Error("empty");
      return v;
    };

    const ctx = { ...freshCtx(), now: fixedClock("2026-12-31T12:00:00.000Z") };
    const { db } = ctx;
    const accts = [
      { id: idOf(db, "accounts", "reedsluice-checking"), scope: "personal" as const },
      { id: idOf(db, "accounts", "vellumfield-card"), scope: "personal" as const },
      { id: idOf(db, "accounts", "workshop-card"), scope: "business" as const },
    ];
    const expCats = [
      { slug: "groceries", bank: "Groceries", id: idOf(db, "categories", "groceries") },
      { slug: "dining", bank: "Restaurants", id: idOf(db, "categories", "dining") },
      { slug: "software", bank: "Software", id: idOf(db, "categories", "software") },
      { slug: "cloud", bank: "Cloud Services", id: idOf(db, "categories", "cloud") },
      { slug: "shopping", bank: "Shopping", id: idOf(db, "categories", "shopping") },
    ];
    const incCat = idOf(db, "categories", "client-income");
    const xferCat = idOf(db, "categories", "internal-transfer");
    const projects = ["shared-overhead", "finchpin-api", "taperpin-web"].map((s) => ({
      slug: s,
      id: idOf(db, "projects", s),
    }));
    const services = ["kilnrack-compute", "heddlepin-ai", "joinerbench-git"].map((s) => ({
      slug: s,
      id: idOf(db, "services", s),
    }));

    const months = ["2026-07", "2026-08", "2026-09", "2026-10", "2026-11", "2026-12"];
    const daysByMonth: Record<string, number> = {
      "2026-07": 31,
      "2026-08": 31,
      "2026-09": 30,
      "2026-10": 31,
      "2026-11": 30,
      "2026-12": 31,
    };

    interface PlainLine {
      month: string;
      scope: "personal" | "business";
      kind: "expense" | "income" | "transfer";
      categoryId: number;
      projectSlug: string | null;
      serviceSlug: string | null;
      merchantKey: string;
      cents: number;
    }

    interface InputRow {
      key: string;
      accountId: number;
      defaultScope: "personal" | "business";
      date: string;
      month: string;
      description: string;
      mKey: string;
      cents: number;
      bankCat: string;
      categoryId: number;
      kind: "expense" | "income" | "transfer";
      ref: string;
    }

    // Generate 100 rows and track expected lines strictly from our own inputs (not DB allocations).
    const inputs: InputRow[] = [];
    const rowsByAcct = new Map<number, [string, string, string, string, string][]>();
    for (const a of accts) rowsByAcct.set(a.id, []);
    const merchants = [
      "BORAGEFIELD",
      "MARROWTIN BISTRO",
      "CAIRNWAY MARKET",
      "CAIRNWAY MARKET CAFE",
      "BARROWSTALL GOODS",
    ];

    for (let i = 0; i < 100; i += 1) {
      const a = pick(accts);
      const m = pick(months);
      const d = String(int(1, daysByMonth[m] ?? 28)).padStart(2, "0");
      const date = `${m}-${d}`;
      const kindRoll = rnd();
      let cents: number;
      let bankCat: string;
      let categoryId: number;
      let kind: "expense" | "income" | "transfer";
      const merch = pick(merchants);
      const ref = i % 7 === 0 ? `SHARED-${Math.floor(i / 14)}` : `P-${i}`;
      if (kindRoll < 0.12) {
        cents = int(5000, 50000);
        bankCat = "Client Payment";
        categoryId = incCat;
        kind = "income";
      } else if (kindRoll < 0.22) {
        cents = rnd() < 0.5 ? -int(5000, 30000) : int(5000, 30000);
        bankCat = "Transfer";
        categoryId = xferCat;
        kind = "transfer";
      } else if (kindRoll < 0.32) {
        cents = int(1000, 60000);
        const c = expCats[4];
        if (!c) throw new Error("missing cat");
        bankCat = c.bank;
        categoryId = c.id;
        kind = "expense";
      } else {
        cents = -int(500, 25000);
        const c = pick(expCats);
        bankCat = c.bank;
        categoryId = c.id;
        kind = "expense";
      }
      const amtText = `${cents < 0 ? "-" : ""}${Math.floor(Math.abs(cents) / 100)}.${String(Math.abs(cents) % 100).padStart(2, "0")}`;
      rowsByAcct.get(a.id)?.push([date, merch, amtText, bankCat, ref]);
      inputs.push({
        key: `${a.id}:${date}:${cents}:${ref}:${i}`,
        accountId: a.id,
        defaultScope: a.scope,
        date,
        month: m,
        description: merch,
        mKey: merchantKey(merch),
        cents,
        bankCat,
        categoryId,
        kind,
        ref,
      });
    }

    for (const [accountId, rows] of rowsByAcct) {
      if (rows.length === 0) continue;
      const res = importStatement(ctx, {
        accountId,
        sourceName: `p-${accountId}.csv`,
        csv: csv(rows),
      });
      expect(res.insertedCount).toBe(rows.length);
    }

    // Verify all 100 input rows landed and map each transaction ID to its generated InputRow.
    const allTxns = db
      .query<
        {
          id: number;
          account_id: number;
          posted_on: string;
          amount_cents: number;
          external_ref: string;
        },
        []
      >(
        "SELECT id, account_id, posted_on, amount_cents, external_ref FROM transactions ORDER BY id",
      )
      .all();
    expect(allTxns.length).toBe(inputs.length);

    // Build expected plain-JS ledger purely from generated inputs + the edits we issue below.
    const remainingInputs = [...inputs];
    const ledger: PlainLine[] = [];

    for (const t of allTxns) {
      const idx = remainingInputs.findIndex(
        (r) =>
          r.accountId === t.account_id &&
          r.date === t.posted_on &&
          r.cents === t.amount_cents &&
          r.ref === t.external_ref,
      );
      expect(idx).toBeGreaterThanOrEqual(0);
      const inp = remainingInputs.splice(idx, 1)[0];
      if (!inp) throw new Error("unmatched input");

      const r = rnd();
      if (r < 0.25 && Math.abs(inp.cents) >= 4) {
        const part1 = Math.trunc(inp.cents / 2);
        const part2 = inp.cents - part1;
        const c1 = pick(expCats);
        const c2 = pick(expCats);
        const p2 = pick(projects);
        const s2 = rnd() < 0.6 ? pick(services) : null;
        setManualClassification(ctx, t.id, {
          expectedVersion: 1,
          lines: [
            {
              amountCents: part1,
              scope: "personal",
              categoryId: c1.id,
              projectId: null,
              serviceId: null,
            },
            {
              amountCents: part2,
              scope: "business",
              categoryId: c2.id,
              projectId: p2.id,
              serviceId: s2?.id ?? null,
            },
          ],
        });
        ledger.push(
          {
            month: inp.month,
            scope: "personal",
            kind: "expense",
            categoryId: c1.id,
            projectSlug: null,
            serviceSlug: null,
            merchantKey: inp.mKey,
            cents: part1,
          },
          {
            month: inp.month,
            scope: "business",
            kind: "expense",
            categoryId: c2.id,
            projectSlug: p2.slug,
            serviceSlug: s2?.slug ?? null,
            merchantKey: inp.mKey,
            cents: part2,
          },
        );
      } else if (r < 0.4) {
        const isBiz = rnd() < 0.5;
        let catId: number;
        let kind: "expense" | "income" | "transfer";
        if (rnd() < 0.8) {
          catId = pick(expCats).id;
          kind = "expense";
        } else if (rnd() < 0.5) {
          catId = incCat;
          kind = "income";
        } else {
          catId = xferCat;
          kind = "transfer";
        }
        const p = isBiz ? pick(projects) : null;
        const s = isBiz && rnd() < 0.7 ? pick(services) : null;
        setManualClassification(ctx, t.id, {
          expectedVersion: 1,
          lines: [
            {
              amountCents: inp.cents,
              scope: isBiz ? "business" : "personal",
              categoryId: catId,
              projectId: p?.id ?? null,
              serviceId: s?.id ?? null,
            },
          ],
        });
        ledger.push({
          month: inp.month,
          scope: isBiz ? "business" : "personal",
          kind,
          categoryId: catId,
          projectSlug: p?.slug ?? null,
          serviceSlug: s?.slug ?? null,
          merchantKey: inp.mKey,
          cents: inp.cents,
        });
      } else {
        ledger.push({
          month: inp.month,
          scope: inp.defaultScope,
          kind: inp.kind,
          categoryId: inp.categoryId,
          projectSlug: inp.defaultScope === "business" ? "shared-overhead" : null,
          serviceSlug: null,
          merchantKey: inp.mKey,
          cents: inp.cents,
        });
      }
    }

    const from = "2026-08";
    const to = "2026-11";
    const inWin = (l: PlainLine) => l.month >= from && l.month <= to;

    for (const scope of ["combined", "personal", "business"] as const) {
      const scoped = ledger.filter((l) => inWin(l) && (scope === "combined" || l.scope === scope));
      const expectedSpend =
        0 - scoped.filter((l) => l.kind === "expense").reduce((a, l) => a + l.cents, 0);
      const expectedIncome = scoped
        .filter((l) => l.kind === "income")
        .reduce((a, l) => a + l.cents, 0);
      const xferIn = scoped
        .filter((l) => l.kind === "transfer" && l.cents > 0)
        .reduce((a, l) => a + l.cents, 0);
      const xferOut = scoped
        .filter((l) => l.kind === "transfer" && l.cents < 0)
        .reduce((a, l) => a - l.cents, 0);

      const d = dashboard(db, { scope, from, to });
      expect(d.spendCents).toBe(expectedSpend);
      expect(d.incomeCents).toBe(expectedIncome);
      expect(d.netCents).toBe(expectedIncome - expectedSpend);
      expect(d.transferCents).toBe(Math.max(xferIn, xferOut));

      const chartSeries = [
        { key: "personal", label: "Personal", colorVar: "--gt-series-1" },
        { key: "business", label: "Business", colorVar: "--gt-series-2" },
      ];
      const { netTotals } = monthlyBarTotals(
        d.months.map((m) => m.month),
        chartSeries,
        {
          personal: d.months.map((m) => m.personalSpendCents),
          business: d.months.map((m) => m.businessSpendCents),
        },
      );
      d.months.forEach((m, idx) => {
        const expectedMonth =
          0 -
          scoped
            .filter((l) => l.month === m.month && l.kind === "expense")
            .reduce((a, l) => a + l.cents, 0);
        expect(netTotals[idx]).toBe(expectedMonth);
      });
      expect(netTotals.reduce((a, b) => a + b, 0)).toBe(expectedSpend);

      for (const cat of d.byCategory) {
        const params = overviewDrilldown({ categoryId: cat.categoryId }, d.from, d.to);
        const drilled = listTransactions(db, {
          scope,
          categoryId: Number(params.categoryId),
          from: String(params.from),
          to: String(params.to),
          limit: 200,
          offset: 0,
        });
        expect(0 - drilled.sumCents).toBe(cat.spendCents);
      }

      for (const merch of d.topMerchants) {
        const expectedMerch =
          0 -
          scoped
            .filter((l) => l.kind === "expense" && l.merchantKey === merch.merchantKey)
            .reduce((a, l) => a + l.cents, 0);
        expect(merch.spendCents).toBe(expectedMerch);
        const params = overviewDrilldown({ merchantKey: merch.merchantKey }, d.from, d.to);
        const drilled = listTransactions(db, {
          scope,
          merchantKey: String(params.merchantKey),
          from: String(params.from),
          to: String(params.to),
          limit: 200,
          offset: 0,
        });
        const expectedAllKinds = scoped
          .filter((l) => l.merchantKey === merch.merchantKey)
          .reduce((a, l) => a + l.cents, 0);
        expect(drilled.sumCents).toBe(expectedAllKinds);
      }
    }

    const ds = devSpend(db, { from, to, allocateOverhead: false });
    const expectedDev =
      0 -
      ledger
        .filter(
          (l) =>
            inWin(l) && l.scope === "business" && l.kind === "expense" && l.serviceSlug !== null,
        )
        .reduce((a, l) => a + l.cents, 0);
    expect(ds.totalCents).toBe(expectedDev);

    const dsSpread = devSpend(db, { from, to, allocateOverhead: true });
    expect(dsSpread.totalCents).toBe(expectedDev);

    for (const m of ["2026-08", "2026-09", "2026-10", "2026-11"]) {
      const sum = devSpendSummary(db, m);
      const expectedM =
        0 -
        ledger
          .filter(
            (l) =>
              l.month === m &&
              l.scope === "business" &&
              l.kind === "expense" &&
              l.serviceSlug !== null,
          )
          .reduce((a, l) => a + l.cents, 0);
      expect(sum.totalCents).toBe(expectedM);
      expect(sum.byService.reduce((a, s) => a + s.cents, 0)).toBe(expectedM);
      expect(sum.byProject.reduce((a, p) => a + p.cents, 0)).toBe(expectedM);
    }
  });
});

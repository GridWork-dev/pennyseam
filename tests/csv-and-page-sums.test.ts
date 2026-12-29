import { describe, expect, test } from "bun:test";
import {
  createRule,
  setManualClassification,
  validateLines,
} from "../src/server/domain/classification.ts";
import { type Ctx, fixedClock } from "../src/server/domain/context.ts";
import { addDays, monthEnd } from "../src/server/domain/dates.ts";
import { AppError } from "../src/server/domain/errors.ts";
import { importStatement, parseStatement } from "../src/server/domain/ingest.ts";
import { createProject, updateProject } from "../src/server/domain/projects.ts";
import { listRules } from "../src/server/domain/reference.ts";
import {
  dashboard,
  devSpend,
  devSpendSummary,
  listTransactions,
} from "../src/server/domain/reports.ts";
import { listAlerts, listSubscriptions } from "../src/server/domain/subscriptions.ts";
import { prng } from "../src/server/seed/generate.ts";
import { allocateLargestRemainder } from "../src/shared/money.ts";
import type { ScopeFilter } from "../src/shared/types.ts";
import { dateLabel, dateTimeLabel, monthRangeDates } from "../src/web/format.ts";
import {
  overviewDrilldown,
  subscriptionAnnualCents,
  subscriptionCost,
  subscriptionInScope,
} from "../src/web/view-helpers.ts";
import { count, csv, freshCtx, idOf } from "./helpers.ts";

describe("CSV import edge cases", () => {
  test("amounts with thousands commas, decimal commas, or accounting brackets are refused atomically", () => {
    const ctx = freshCtx();
    const accountId = idOf(ctx.db, "accounts", "vellumfield-card");
    for (const amount of ["1,234.56", "-1,000.00", "12,34", "-12,34", "(12.34)", "($12.34)"]) {
      const file = `date,description,amount\n2026-11-01,VALID,-5.00\n2026-11-02,BAD,"${amount}"\n`;
      expect(() =>
        importStatement(ctx, { accountId, sourceName: "bad-amt.csv", csv: file }),
      ).toThrow(AppError);
    }
    expect(count(ctx.db, "SELECT COUNT(*) AS n FROM transactions")).toBe(0);
    expect(count(ctx.db, "SELECT COUNT(*) AS n FROM import_batches")).toBe(0);
  });

  test("non-ISO date orders are refused atomically and never misparsed", () => {
    const ctx = freshCtx();
    const accountId = idOf(ctx.db, "accounts", "vellumfield-card");
    for (const badDate of [
      "11/03/2026",
      "03/11/2026",
      "03-11-2026",
      "2026/11/03",
      "2026-11-3",
      "2026-02-29",
      "1999-12-31",
      "2100-01-01",
    ]) {
      const file = `date,description,amount\n2026-11-01,OK,-1.00\n${badDate},BAD,-2.00\n`;
      expect(() =>
        importStatement(ctx, { accountId, sourceName: "bad-date.csv", csv: file }),
      ).toThrow(AppError);
    }
    expect(count(ctx.db, "SELECT COUNT(*) AS n FROM transactions")).toBe(0);
  });

  test("Excel files: UTF-8 BOM and CRLF import cleanly and dedupe against plain UTF-8 LF; semicolon files are refused", () => {
    const ctx = freshCtx();
    const accountId = idOf(ctx.db, "accounts", "vellumfield-card");
    const excelCsv =
      '\uFEFF"date","description","amount","category","reference"\r\n2026-11-01,"BORAGEFIELD, INC",-42.50,Groceries,EX-1\r\n2026-11-01,"BORAGEFIELD, INC",-42.50,Groceries,EX-1\r\n';
    const first = importStatement(ctx, {
      accountId,
      sourceName: "excel.csv",
      csv: excelCsv,
    });
    expect(first.insertedCount).toBe(2);
    expect(first.warnings).toBeUndefined();

    // Importing the same rows without BOM, with LF endings, and with different description casing adds nothing.
    const plainCsv = excelCsv
      .slice(1)
      .replaceAll("\r\n", "\n")
      .replaceAll("BORAGEFIELD, INC", "boragefield, inc");
    const second = importStatement(ctx, {
      accountId,
      sourceName: "plain.csv",
      csv: plainCsv,
    });
    expect(second.insertedCount).toBe(0);
    expect(second.duplicateCount).toBe(2);

    // Semicolon-separated Excel export is refused without writing anything.
    const semiCsv = "\uFEFFdate;description;amount\r\n2026-11-02;SHOP;-10.00\r\n";
    expect(() => importStatement(ctx, { accountId, sourceName: "semi.csv", csv: semiCsv })).toThrow(
      AppError,
    );
    expect(count(ctx.db, "SELECT COUNT(*) AS n FROM transactions")).toBe(2);
  });

  test("validateLines rejects unbalanced splits before writeSnapshot", () => {
    const ctx = freshCtx();
    const accountId = idOf(ctx.db, "accounts", "vellumfield-card");
    importStatement(ctx, {
      accountId,
      sourceName: "split.csv",
      csv: csv([["2026-11-01", "SHOP", "-10.00", "Shopping"]]),
    });
    const txn = ctx.db
      .query<Parameters<typeof validateLines>[1], []>("SELECT * FROM transactions LIMIT 1")
      .get();
    if (!txn) throw new Error("missing txn");
    expect(() =>
      validateLines(ctx.db, txn, [
        {
          amountCents: -600,
          scope: "personal",
          categoryId: idOf(ctx.db, "categories", "shopping"),
          projectId: null,
          serviceId: null,
        },
        {
          amountCents: -399,
          scope: "personal",
          categoryId: idOf(ctx.db, "categories", "shopping"),
          projectId: null,
          serviceId: null,
        },
      ]),
    ).toThrow(/classification is invalid/);
  });

  test("empty, BOM-only, whitespace-only and header-only files are refused", () => {
    for (const text of [
      "",
      "\n",
      "\r\n",
      "\uFEFF",
      "   \n",
      "date,description,amount\n",
      "date,description,amount\n,,\n",
    ]) {
      expect(() => parseStatement(text)).toThrow(AppError);
    }
  });

  test("50,000-row CSV is rejected quickly by the 5,000-row cap with zero rows stored", () => {
    const ctx = freshCtx();
    const accountId = idOf(ctx.db, "accounts", "reedsluice-checking");
    const bigCsv = `date,description,amount\n${"2026-11-01,SHOP,-1.00\n".repeat(50_000)}`;
    expect(bigCsv.length).toBeLessThan(2_000_000);
    const t0 = performance.now();
    expect(() => importStatement(ctx, { accountId, sourceName: "50k.csv", csv: bigCsv })).toThrow(
      /5000/,
    );
    expect(performance.now() - t0).toBeLessThan(2000);
    expect(count(ctx.db, "SELECT COUNT(*) AS n FROM transactions")).toBe(0);
  });

  test("splitting a charge into thirds sums to the exact cent across personal, business and projects", () => {
    const ctx = freshCtx();
    const { db } = ctx;
    const card = idOf(db, "accounts", "vellumfield-card");
    importStatement(ctx, {
      accountId: card,
      sourceName: "thirds.csv",
      csv: csv([
        ["2026-11-10", "HEDDLEPIN AI*API", "-10.00", "Software", "TH-1"],
        ["2026-11-11", "HEDDLEPIN AI*API", "-1.00", "Software", "TH-2"],
        ["2026-11-12", "HEDDLEPIN AI*API", "-100.01", "Software", "TH-3"],
      ]),
    });
    const ai = idOf(db, "categories", "ai");
    const svc = idOf(db, "services", "heddlepin-ai");
    const p1 = idOf(db, "projects", "finchpin-api");
    const p2 = idOf(db, "projects", "taperpin-web");
    const txns = db
      .query<{ id: number; amount_cents: number }, []>(
        "SELECT id, amount_cents FROM transactions ORDER BY id",
      )
      .all();
    for (const t of txns) {
      const parts = allocateLargestRemainder(t.amount_cents, [1, 1, 1]);
      expect(parts.reduce((a, b) => a + b, 0)).toBe(t.amount_cents);
      setManualClassification(ctx, t.id, {
        expectedVersion: 1,
        lines: [
          {
            amountCents: parts[0] ?? 0,
            scope: "personal",
            categoryId: ai,
            projectId: null,
            serviceId: svc,
          },
          {
            amountCents: parts[1] ?? 0,
            scope: "business",
            categoryId: ai,
            projectId: p1,
            serviceId: svc,
          },
          {
            amountCents: parts[2] ?? 0,
            scope: "business",
            categoryId: ai,
            projectId: p2,
            serviceId: svc,
          },
        ],
      });
    }
    const p = dashboard(db, { scope: "personal", from: "2026-11", to: "2026-11" });
    const b = dashboard(db, { scope: "business", from: "2026-11", to: "2026-11" });
    const c = dashboard(db, { scope: "combined", from: "2026-11", to: "2026-11" });
    expect(p.spendCents).toBe(334 + 34 + 3334);
    expect(b.spendCents).toBe(666 + 66 + 6667);
    expect(p.spendCents + b.spendCents).toBe(c.spendCents);
    expect(c.spendCents).toBe(1000 + 100 + 10001);
    const ds = devSpend(db, { from: "2026-11", to: "2026-11", allocateOverhead: false });
    expect(ds.totalCents).toBe(b.spendCents);
    expect(ds.excludedPersonalCents).toBe(p.spendCents);
  });

  test("month ends, year ends and UTC timezone boundaries never shift dates or sums", () => {
    const ctx: Ctx = { ...freshCtx(), now: fixedClock("2026-12-31T23:59:59.000Z") };
    const { db } = ctx;
    const acct = idOf(db, "accounts", "reedsluice-checking");
    importStatement(ctx, {
      accountId: acct,
      sourceName: "year-edges.csv",
      csv: csv([
        ["2025-12-31", "NEW YEAR EVE SHOP", "-11.11", "Shopping"],
        ["2026-01-01", "NEW YEAR DAY SHOP", "-22.22", "Shopping"],
        ["2026-01-31", "JAN END SHOP", "-33.33", "Shopping"],
        ["2026-02-28", "FEB END SHOP", "-44.44", "Shopping"],
        ["2026-12-31", "DEC END SHOP", "-55.55", "Shopping"],
        // Exactly 7 days ahead in UTC from 2026-12-31 is 2027-01-07.
        ["2027-01-07", "SEVEN DAYS AHEAD", "-66.66", "Shopping"],
      ]),
    });
    // 8 days ahead in UTC is rejected.
    let futureErr: unknown;
    try {
      importStatement(ctx, {
        accountId: acct,
        sourceName: "too-far.csv",
        csv: csv([["2027-01-08", "EIGHT DAYS AHEAD", "-1.00", "Shopping"]]),
      });
    } catch (e) {
      futureErr = e;
    }
    expect(futureErr).toBeInstanceOf(AppError);
    expect((futureErr as AppError).details?.join(" ")).toMatch(/future/);

    const dec25 = dashboard(db, { scope: "combined", from: "2025-12", to: "2025-12" });
    const yr26 = dashboard(db, { scope: "combined", from: "2026-01", to: "2026-12" });
    const jan27 = dashboard(db, { scope: "combined", from: "2027-01", to: "2027-01" });
    expect(dec25.spendCents).toBe(1111);
    expect(yr26.spendCents).toBe(2222 + 3333 + 4444 + 5555);
    expect(jan27.spendCents).toBe(6666);

    // Date formatting and range bounds are timezone-independent string/UTC operations.
    expect(monthRangeDates("2025-12", "2026-02")).toEqual({ from: "2025-12-01", to: "2026-02-28" });
    expect(dateLabel("2026-01-01")).toBe("Jan 1, 2026");
    expect(dateTimeLabel("2026-12-31T23:59:00.000Z")).toBe("Dec 31, 2026 23:59 UTC");

    // Verify identical import + dashboard results under extreme negative and positive TZ offsets.
    for (const tz of ["Pacific/Honolulu", "UTC", "Pacific/Kiritimati"]) {
      const proc = Bun.spawnSync(
        [
          process.execPath,
          "-e",
          `import { openDatabase } from "./src/server/db/schema.ts";
           import { seedReferenceData } from "./src/server/seed/seed.ts";
           import { importStatement } from "./src/server/domain/ingest.ts";
           import { dashboard } from "./src/server/domain/reports.ts";
           const db = openDatabase(":memory:");
           seedReferenceData(db);
           const id = db.query("SELECT id FROM accounts WHERE slug = 'reedsluice-checking'").get().id;
           importStatement({ db, now: () => "2026-12-31T23:30:00.000Z" }, {
             accountId: id,
             sourceName: "tz.csv",
             csv: "date,description,amount,category\\n2025-12-31,A,-10.00,Shopping\\n2026-01-01,B,-20.00,Shopping\\n2027-01-07,C,-30.00,Shopping\\n",
           });
           const d = dashboard(db, { scope: "combined", from: "2025-12", to: "2027-01" });
           console.log(JSON.stringify({ spend: d.spendCents, m0: d.months[0].personalSpendCents, m1: d.months[1].personalSpendCents, mLast: d.months.at(-1).personalSpendCents }));`,
        ],
        {
          env: { PATH: process.env.PATH ?? "/usr/bin:/bin", TZ: tz },
          stdout: "pipe",
          stderr: "pipe",
        },
      );
      expect(proc.exitCode).toBe(0);
      expect(JSON.parse(proc.stdout.toString().trim())).toEqual({
        spend: 6000,
        m0: 1000,
        m1: 2000,
        mLast: 3000,
      });
    }
  });
});

describe("fixed-seed randomized ledgers: every total on every page equals the sum of its rows", () => {
  test("10 seeded random ledgers with overlapping files, refunds, splits into thirds, rules and subscriptions reconcile everywhere", () => {
    const rnd = prng(20261229);
    const int = (lo: number, hi: number): number => lo + Math.floor(rnd() * (hi - lo + 1));
    const pick = <T>(xs: readonly T[]): T => {
      const v = xs[Math.floor(rnd() * xs.length)];
      if (v === undefined) throw new Error("empty");
      return v;
    };

    const months = [
      "2025-11",
      "2025-12",
      "2026-01",
      "2026-02",
      "2026-03",
      "2026-04",
      "2026-05",
      "2026-06",
      "2026-07",
      "2026-08",
      "2026-09",
      "2026-10",
      "2026-11",
      "2026-12",
    ];

    for (let trial = 0; trial < 10; trial += 1) {
      const ctx: Ctx = { ...freshCtx(), now: fixedClock("2026-12-31T12:00:00.000Z") };
      const { db } = ctx;
      const acctSlugs = ["reedsluice-checking", "vellumfield-card", "workshop-card"] as const;
      const accts = acctSlugs.map((s) => idOf(db, "accounts", s));
      const expCats = [
        { bank: "Groceries", id: idOf(db, "categories", "groceries") },
        { bank: "Restaurants", id: idOf(db, "categories", "dining") },
        { bank: "Software", id: idOf(db, "categories", "software") },
        { bank: "Cloud Services", id: idOf(db, "categories", "cloud") },
        { bank: "Shopping", id: idOf(db, "categories", "shopping") },
      ];
      const incCat = idOf(db, "categories", "client-income");
      const xferCat = idOf(db, "categories", "internal-transfer");
      const projIds = [
        idOf(db, "projects", "shared-overhead"),
        idOf(db, "projects", "finchpin-api"),
        idOf(db, "projects", "taperpin-web"),
        idOf(db, "projects", "wrenhook-bot"),
      ];
      const svcIds = [
        idOf(db, "services", "kilnrack-compute"),
        idOf(db, "services", "heddlepin-ai"),
        idOf(db, "services", "joinerbench-git"),
      ];

      // Build per-account rows including equal same-day purchases, refunds, transfers, income and monthly subscriptions.
      type RawRow = [string, string, string, string, string];
      const perAcct = new Map<number, RawRow[]>(accts.map((id) => [id, []]));
      const shops = [
        "BORAGEFIELD",
        "MARROWTIN BISTRO",
        "KILNRACK COMPUTE",
        "HEDDLEPIN AI",
        "BARROWSTALL",
      ];

      // Add 2 recurring monthly plans + 1 annual plan so Subscriptions page is populated.
      const cardId = accts[1] ?? 1;
      const bizCardId = accts[2] ?? 1;
      for (const m of months.slice(-5)) {
        perAcct
          .get(cardId)
          ?.push([`${m}-06`, "CRANKREEL*MEMBERSHIP", "-15.49", "Entertainment", `SUB-${m}`]);
        perAcct
          .get(bizCardId)
          ?.push([`${m}-14`, "JOINERBENCH GIT*TEAM", "-21.00", "Software", `BIZ-${m}`]);
      }
      perAcct
        .get(cardId)
        ?.push(["2025-11-20", "SHUTTERTIN PHOTOS ANNUAL", "-99.99", "Software", "ANN-1"]);
      perAcct
        .get(cardId)
        ?.push(["2026-11-20", "SHUTTERTIN PHOTOS ANNUAL", "-99.99", "Software", "ANN-2"]);

      for (let i = 0; i < 65; i += 1) {
        const acctId = pick(accts);
        const m = pick(months);
        const maxDay = Number(monthEnd(m).slice(8));
        const d = rnd() < 0.2 ? maxDay : int(1, maxDay);
        const date = `${m}-${String(d).padStart(2, "0")}`;
        const roll = rnd();
        let cents: number;
        let bankCat: string;
        if (roll < 0.12) {
          cents = int(1000, 40000);
          bankCat = "Client Payment";
        } else if (roll < 0.22) {
          cents = rnd() < 0.5 ? -int(5000, 25000) : int(5000, 25000);
          bankCat = "Transfer";
        } else if (roll < 0.34) {
          cents = int(100, 15000);
          bankCat = pick(expCats).bank;
        } else {
          cents = -int(300, 25000);
          bankCat = pick(expCats).bank;
        }
        const amt = `${cents < 0 ? "-" : ""}${Math.floor(Math.abs(cents) / 100)}.${String(Math.abs(cents) % 100).padStart(2, "0")}`;
        const shop = pick(shops);
        const ref = rnd() < 0.3 ? "" : `R-${trial}-${i}`;
        perAcct.get(acctId)?.push([date, shop, amt, bankCat, ref]);
        // Occasionally duplicate a purchase on the exact same day.
        if (cents < 0 && rnd() < 0.12) {
          perAcct.get(acctId)?.push([date, shop, amt, bankCat, ref]);
        }
      }

      // Import in 2 overlapping whole-day chunks per account (one with Excel BOM + CRLF), then re-import chunk 2.
      for (const [acctId, rows] of perAcct) {
        const days = [...new Set(rows.map((r) => r[0]))].sort();
        const mid = Math.max(1, Math.floor(days.length / 2));
        const cutDay = days[mid] ?? "2026-06-01";
        const overlapDay = addDays(cutDay, -5);
        const part1 = rows.filter((r) => r[0] <= cutDay);
        const part2 = rows.filter((r) => r[0] >= overlapDay);
        if (part1.length > 0) {
          const excelPart1 = `\uFEFF${csv(part1).replaceAll("\n", "\r\n")}`;
          importStatement(ctx, { accountId: acctId, sourceName: "p1.csv", csv: excelPart1 });
        }
        if (part2.length > 0) {
          const text2 = csv(part2);
          importStatement(ctx, { accountId: acctId, sourceName: "p2.csv", csv: text2 });
          const dup = importStatement(ctx, {
            accountId: acctId,
            sourceName: "p2-dup.csv",
            csv: text2,
          });
          expect(dup.insertedCount).toBe(0);
        }
      }

      // Apply rules, edits, and splits into thirds (including on a subscription's latest charge).
      createRule(ctx, {
        merchantKey: "KILNRACK COMPUTE",
        accountId: null,
        scope: "business",
        categoryId: idOf(db, "categories", "cloud"),
        projectId: projIds[0] ?? 1,
        serviceId: svcIds[0] ?? 1,
      });
      createRule(ctx, {
        merchantKey: "HEDDLEPIN AI",
        accountId: null,
        scope: "business",
        categoryId: idOf(db, "categories", "ai"),
        projectId: projIds[3] ?? 1,
        serviceId: svcIds[1] ?? 1,
      });
      const extraProj = createProject(ctx, { name: `Trial ${trial}`, color: "#3263c3" });

      const allTxns = db
        .query<{ id: number; amount_cents: number }, []>(
          "SELECT id, amount_cents FROM transactions ORDER BY id",
        )
        .all();
      for (const t of allTxns) {
        const r = rnd();
        const ver =
          db
            .query<{ version: number }, [number]>(
              "SELECT version FROM classifications WHERE transaction_id = ?1",
            )
            .get(t.id)?.version ?? 1;
        if (r < 0.18 && Math.abs(t.amount_cents) >= 3) {
          const parts = allocateLargestRemainder(t.amount_cents, [1, 1, 1]);
          const c1 = pick(expCats).id;
          const c2 = pick(expCats).id;
          const c3 = pick(expCats).id;
          setManualClassification(ctx, t.id, {
            expectedVersion: ver,
            lines: [
              {
                amountCents: parts[0] ?? 0,
                scope: "personal",
                categoryId: c1,
                projectId: null,
                serviceId: rnd() < 0.4 ? pick(svcIds) : null,
              },
              {
                amountCents: parts[1] ?? 0,
                scope: "business",
                categoryId: c2,
                projectId: pick(projIds),
                serviceId: rnd() < 0.6 ? pick(svcIds) : null,
              },
              {
                amountCents: parts[2] ?? 0,
                scope: "business",
                categoryId: c3,
                projectId: rnd() < 0.3 ? extraProj.id : pick(projIds),
                serviceId: rnd() < 0.6 ? pick(svcIds) : null,
              },
            ],
          });
        } else if (r < 0.28) {
          const isBiz = rnd() < 0.5;
          const catId = rnd() < 0.75 ? pick(expCats).id : rnd() < 0.5 ? incCat : xferCat;
          setManualClassification(ctx, t.id, {
            expectedVersion: ver,
            lines: [
              {
                amountCents: t.amount_cents,
                scope: isBiz ? "business" : "personal",
                categoryId: catId,
                projectId: isBiz ? pick(projIds) : null,
                serviceId: isBiz && rnd() < 0.5 ? pick(svcIds) : null,
              },
            ],
          });
        }
      }
      // Archive the temporary project (still referenced by historical split lines).
      updateProject(ctx, extraProj.id, { active: false });

      // 0. Every money column in SQLite is strictly integer cents.
      for (const [table, col] of [
        ["transactions", "amount_cents"],
        ["allocations", "amount_cents"],
        ["subscriptions", "current_amount_cents"],
        ["subscription_prices", "amount_cents"],
        ["alerts", "amount_cents"],
      ] as const) {
        expect(
          count(db, `SELECT COUNT(*) AS n FROM ${table} WHERE typeof(${col}) <> 'integer'`),
        ).toBe(0);
      }

      const from = "2025-11";
      const to = "2026-12";
      const scopes: ScopeFilter[] = ["combined", "personal", "business"];

      // 1. Overview page + Subscriptions page reconciliation for every scope.
      const dashByScope = Object.fromEntries(
        scopes.map((scope) => [scope, dashboard(db, { scope, from, to })]),
      ) as Record<ScopeFilter, ReturnType<typeof dashboard>>;

      expect(dashByScope.combined.spendCents).toBe(
        dashByScope.personal.spendCents + dashByScope.business.spendCents,
      );
      expect(dashByScope.combined.incomeCents).toBe(
        dashByScope.personal.incomeCents + dashByScope.business.incomeCents,
      );
      expect(dashByScope.combined.netCents).toBe(
        dashByScope.personal.netCents + dashByScope.business.netCents,
      );
      expect(dashByScope.combined.subscriptionMonthlyCents).toBe(
        dashByScope.personal.subscriptionMonthlyCents +
          dashByScope.business.subscriptionMonthlyCents,
      );

      const allSubs = listSubscriptions(db);
      for (const s of allSubs) {
        expect(s.shares.personal.amountCents + s.shares.business.amountCents).toBe(
          s.currentAmountCents,
        );
        expect(s.shares.personal.monthlyCents + s.shares.business.monthlyCents).toBe(
          s.monthlyEquivalentCents,
        );
      }

      for (const scope of scopes) {
        const d = dashByScope[scope];
        // Overview: monthly chart rows sum to spendCents and incomeCents.
        expect(d.months.reduce((a, m) => a + m.personalSpendCents + m.businessSpendCents, 0)).toBe(
          d.spendCents,
        );
        expect(d.months.reduce((a, m) => a + m.incomeCents, 0)).toBe(d.incomeCents);
        expect(d.netCents).toBe(d.incomeCents - d.spendCents);
        // Overview: category rows sum to spendCents, and each category drills down to exact Transactions sum.
        expect(d.byCategory.reduce((a, c) => a + c.spendCents, 0)).toBe(d.spendCents);
        for (const cat of d.byCategory) {
          const p = overviewDrilldown({ categoryId: cat.categoryId }, d.from, d.to);
          const drilled = listTransactions(db, {
            scope,
            categoryId: Number(p.categoryId),
            from: String(p.from),
            to: String(p.to),
            limit: 200,
            offset: 0,
          });
          expect(0 - drilled.sumCents).toBe(cat.spendCents);
        }
        expect(d.openAlerts).toBe(listAlerts(db, "open").length);
        expect(d.manualCount).toBe(
          listTransactions(db, { scope, source: "manual", limit: 1, offset: 0 }).total,
        );

        // Subscriptions page: sum of active non-lapsed rows matches Overview recurring total.
        const activeScoped = allSubs.filter(
          (s) => subscriptionInScope(s, scope) && s.status === "active" && !s.lapsed,
        );
        expect(activeScoped.length).toBe(d.activeSubscriptions);
        expect(activeScoped.reduce((a, s) => a + subscriptionCost(s, scope).monthlyCents, 0)).toBe(
          d.subscriptionMonthlyCents,
        );

        // Transactions page: paginating all rows sums to list.sumCents and every row's lines sum to amountCents.
        let offset = 0;
        let seen = 0;
        let rowSum = 0;
        let expectedTotal = 0;
        let expectedSum = 0;
        while (true) {
          const page = listTransactions(db, { scope, limit: 25, offset });
          if (offset === 0) {
            expectedTotal = page.total;
            expectedSum = page.sumCents;
          }
          for (const item of page.items) {
            expect(item.lines.reduce((a, l) => a + l.amountCents, 0)).toBe(item.amountCents);
            rowSum += item.matchedCents;
            seen += 1;
          }
          if (page.items.length < 25) break;
          offset += 25;
        }
        expect(seen).toBe(expectedTotal);
        expect(rowSum).toBe(expectedSum);
      }

      // Subscriptions annual totals: personal + business === combined.
      const activeAll = allSubs.filter((s) => s.status === "active" && !s.lapsed);
      const annCombined = activeAll.reduce((a, s) => a + subscriptionAnnualCents(s, "combined"), 0);
      const annPersonal = activeAll
        .filter((s) => subscriptionInScope(s, "personal"))
        .reduce((a, s) => a + subscriptionAnnualCents(s, "personal"), 0);
      const annBusiness = activeAll
        .filter((s) => subscriptionInScope(s, "business"))
        .reduce((a, s) => a + subscriptionAnnualCents(s, "business"), 0);
      expect(annPersonal + annBusiness).toBe(annCombined);

      // Transactions: personal.sumCents + business.sumCents === combined.sumCents.
      const txCombined = listTransactions(db, { scope: "combined", limit: 1, offset: 0 });
      const txPersonal = listTransactions(db, { scope: "personal", limit: 1, offset: 0 });
      const txBusiness = listTransactions(db, { scope: "business", limit: 1, offset: 0 });
      expect(txPersonal.sumCents + txBusiness.sumCents).toBe(txCombined.sumCents);

      // 2. Dev spend page (plain + spread overhead + matrix rows/cols + monthly summary).
      const dsPlain = devSpend(db, { from, to, allocateOverhead: false });
      const dsSpread = devSpend(db, { from, to, allocateOverhead: true });
      expect(dsSpread.totalCents).toBe(dsPlain.totalCents);
      for (const ds of [dsPlain, dsSpread]) {
        expect(ds.byService.reduce((a, s) => a + s.cents, 0)).toBe(ds.totalCents);
        expect(ds.byProject.reduce((a, p) => a + p.cents, 0)).toBe(ds.totalCents);
        expect(ds.byMonth.reduce((a, m) => a + m.cents, 0)).toBe(ds.totalCents);
        expect(ds.matrix.reduce((a, c) => a + c.cents, 0)).toBe(ds.totalCents);
        for (const s of ds.byService) {
          expect(
            ds.matrix.filter((c) => c.serviceId === s.serviceId).reduce((a, c) => a + c.cents, 0),
          ).toBe(s.cents);
        }
        for (const p of ds.byProject) {
          expect(
            ds.matrix.filter((c) => c.projectId === p.projectId).reduce((a, c) => a + c.cents, 0),
          ).toBe(p.cents);
        }
      }
      let monthlySummarySum = 0;
      for (const m of months) {
        const s = devSpendSummary(db, m);
        expect(s.byService.reduce((a, x) => a + x.cents, 0)).toBe(s.totalCents);
        expect(s.byProject.reduce((a, x) => a + x.cents, 0)).toBe(s.totalCents);
        monthlySummarySum += s.totalCents;
      }
      expect(monthlySummarySum).toBe(dsPlain.totalCents);

      // 3. Rules page: sum of match counts equals rule-classified transactions.
      const rules = listRules(db);
      const ruleTotal = listTransactions(db, {
        scope: "combined",
        source: "rule",
        limit: 1,
        offset: 0,
      }).total;
      expect(rules.reduce((a, r) => a + r.matchCount, 0)).toBe(ruleTotal);

      db.close();
    }
  });
});

import { describe, expect, test } from "bun:test";
import { setManualClassification } from "../src/server/domain/classification.ts";
import { parseCsvWithLines } from "../src/server/domain/csv.ts";
import { addDays } from "../src/server/domain/dates.ts";
import { AppError } from "../src/server/domain/errors.ts";
import { importStatement, parseStatement } from "../src/server/domain/ingest.ts";
import { merchantKey } from "../src/server/domain/merchant.ts";
import { dashboard, listTransactions } from "../src/server/domain/reports.ts";
import { listAlerts, listSubscriptions } from "../src/server/domain/subscriptions.ts";
import { prng } from "../src/server/seed/generate.ts";
import { monthlyBarTotals } from "../src/web/components/charts.tsx";
import { csv, freshCtx, idOf, login, testApp } from "./helpers.ts";

describe("import edge cases", () => {
  test("repeated reference across different dates or amounts in one file or across files keeps every row", () => {
    const ctx = freshCtx();
    const accountId = idOf(ctx.db, "accounts", "vellumfield-card");
    const first = importStatement(ctx, {
      accountId,
      sourceName: "batch1.csv",
      csv: csv([
        ["2026-11-01", "BARROWSTALL GOODS", "-30.00", "Shopping", "REF-DUP"],
        ["2026-11-02", "BARROWSTALL GOODS", "-30.00", "Shopping", "REF-DUP"],
        ["2026-11-02", "BARROWSTALL GOODS", "-15.00", "Shopping", "REF-DUP"],
      ]),
    });
    expect(first.insertedCount).toBe(3);

    const batch2Csv = csv([
      ["2026-11-05", "BARROWSTALL GOODS", "-30.00", "Shopping", "REF-DUP"],
      ["2026-11-01", "BARROWSTALL GOODS", "-42.00", "Shopping", "REF-DUP"],
    ]);
    let token: string | undefined;
    try {
      importStatement(ctx, { accountId, sourceName: "batch2.csv", csv: batch2Csv });
    } catch (e) {
      if (e instanceof AppError) token = e.confirmToken;
    }
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    const second = importStatement(ctx, {
      accountId,
      sourceName: "batch2.csv",
      csv: batch2Csv,
      confirmToken: token,
    });
    expect(second.insertedCount).toBe(2);
    expect(
      dashboard(ctx.db, { scope: "combined", from: "2026-11", to: "2026-11" }).spendCents,
    ).toBe(3000 + 3000 + 1500 + 3000 + 4200);
  });

  test("rows inside one file are never cross-compared, and re-importing the same file stays idempotent", () => {
    const ctx = freshCtx();
    const accountId = idOf(ctx.db, "accounts", "vellumfield-card");
    const mixed = csv([
      ["2026-11-04", "CINDERKETTLE COFFEE #7", "-4.50", "Restaurants", "KB-1"],
      ["2026-11-04", "CINDERKETTLE COFFEE #7", "-4.50", "Restaurants", ""],
    ]);
    expect(
      importStatement(ctx, { accountId, sourceName: "m1.csv", csv: mixed }).insertedCount,
    ).toBe(2);
    expect(
      importStatement(ctx, { accountId, sourceName: "m1-again.csv", csv: mixed }).insertedCount,
    ).toBe(0);
    expect(
      dashboard(ctx.db, { scope: "combined", from: "2026-11", to: "2026-11" }).spendCents,
    ).toBe(900);
  });

  test("a far-future date is rejected atomically and default dashboard window stays on sensible dates", async () => {
    const ctx = freshCtx();
    const accountId = idOf(ctx.db, "accounts", "vellumfield-card");
    importStatement(ctx, {
      accountId,
      sourceName: "nov.csv",
      csv: csv([["2026-11-10", "BORAGEFIELD GROCERS", "-50.00", "Groceries", "G1"]]),
    });

    const typoFile = csv([
      ["2026-11-12", "MARROWTIN BISTRO", "-25.00", "Restaurants", "T1"],
      ["2062-11-13", "MARROWTIN BISTRO", "-18.00", "Restaurants", "T2"],
    ]);
    let typoMsg = "";
    let typoDetails: readonly string[] = [];
    try {
      importStatement(ctx, { accountId, sourceName: "typo.csv", csv: typoFile });
    } catch (e: unknown) {
      if (e instanceof Error) typoMsg = e.message;
      if (typeof e === "object" && e !== null && "details" in e) {
        typoDetails = (e as { details: readonly string[] }).details;
      }
    }
    expect(typoMsg).toContain("1 row(s)");
    expect(typoDetails.join(" ")).toMatch(/line 3:.*future/i);

    const corrected = csv([
      ["2026-11-12", "MARROWTIN BISTRO", "-25.00", "Restaurants", "T1"],
      ["2026-11-13", "MARROWTIN BISTRO", "-18.00", "Restaurants", "T2"],
    ]);
    const res = importStatement(ctx, { accountId, sourceName: "fixed.csv", csv: corrected });
    expect(res.insertedCount).toBe(2);
    expect(res.duplicateCount).toBe(0);

    // Even if a pre-existing database row carries a far-future date, default dashboard stays on sensible dates.
    const batchId =
      ctx.db.query<{ id: number }, []>("SELECT id FROM import_batches LIMIT 1").get()?.id ?? 1;
    ctx.db
      .query(
        `INSERT INTO transactions (account_id, source_key, posted_on, amount_cents, description, merchant_key, bank_category, external_ref, original_json, import_batch_id, created_at)
         VALUES (?1, 'future-direct', '2062-05-01', -100, 'FUTURE ROW', 'FUTURE ROW', NULL, NULL, '{}', ?2, '2026-12-16T00:00:00Z')`,
      )
      .run(accountId, batchId);

    const { call } = testApp(ctx);
    const auth = await login(call);
    const dash = (await (
      await call("/api/dashboard", { headers: { cookie: auth.cookie } })
    ).json()) as { spendCents: number; to: string };
    expect(dash.spendCents).toBe(5000 + 2500 + 1800);
    expect(dash.to).toBe("2026-11");
  });

  test("invalid UTF-8 replacement characters are rejected with a clear message", () => {
    const damaged = "date,description,amount\n2026-11-01,CAF\uFFFD ROMA,-6.50\n";
    expect(() => parseStatement(damaged)).toThrow(/utf-8/i);
  });

  test("stray quotes and line breaks in any column are rejected with the line number", () => {
    const bad = [
      "date,description,amount",
      '2026-11-01,"FIRST ROW,-10.00',
      "2026-11-02,SWALLOWED ROW,-20.00",
      '2026-11-03,"SECOND ROW,-30.00',
    ].join("\n");
    expect(() => parseCsvWithLines(bad)).toThrow(/line 4/i);
    let errDetails: readonly string[] = [];
    try {
      parseStatement(bad);
    } catch (e: unknown) {
      if (typeof e === "object" && e !== null && "details" in e) {
        errDetails = (e as { details: readonly string[] }).details;
      }
    }
    expect(errDetails.join(" ")).toMatch(/line 4/i);

    // Embedded line break in description
    expect(() =>
      parseStatement('date,description,amount\n2026-11-01,"LINE ONE\nLINE TWO",-10.00\n'),
    ).toThrow(/1 row\(s\)/);

    // Stray quotes swallowing a row inside category or an extra note column
    const badCategory = [
      "date,description,amount,category",
      '2026-11-01,SHOP A,-10.00,"Groceries',
      '2026-11-02,SHOP B,-20.00,Dining"',
    ].join("\n");
    expect(() => parseStatement(badCategory)).toThrow(/1 row\(s\)/);

    const badNote = [
      "date,description,amount,note",
      '2026-11-01,SHOP A,-10.00,"first note',
      '2026-11-02,SHOP B,-20.00,second note"',
    ].join("\n");
    expect(() => parseStatement(badNote)).toThrow(/1 row\(s\)/);

    // Control characters (tab, bell) are rejected in every column, not just description.
    expect(() =>
      parseStatement("date,description,amount,category\n2026-11-01,SHOP A,-10.00,Gro\tceries\n"),
    ).toThrow(/1 row\(s\)/);
    expect(() =>
      parseStatement("date,description,amount,note\n2026-11-01,SHOP A,-10.00,ok\u0007bell\n"),
    ).toThrow(/1 row\(s\)/);
  });
});

describe("merchant normalization", () => {
  test("payment services and short prefixes before shop names stay distinct so rules never move another shop", () => {
    expect(merchantKey("PEBBLEKNOT *SHOP A")).not.toBe(merchantKey("PEBBLEKNOT *SHOP B"));
    expect(merchantKey("BRM*SHOP A")).not.toBe(merchantKey("BRM*SHOP B"));
    expect(merchantKey("PEBBLEKNOTPAY*SHOP A")).not.toBe(merchantKey("PEBBLEKNOTPAY*SHOP B"));
    expect(merchantKey("PEBBLEKNOT - SHOP A")).not.toBe(merchantKey("PEBBLEKNOT - SHOP B"));
    expect(merchantKey("BRM*PREMIUM")).not.toBe(merchantKey("ALD*PREMIUM"));

    const ctx = freshCtx();
    const accountId = idOf(ctx.db, "accounts", "vellumfield-card");
    importStatement(ctx, {
      accountId,
      sourceName: "shops.csv",
      csv: csv([
        ["2026-11-01", "BRM*PREMIUM", "-12.00", "Shopping", "S1"],
        ["2026-11-02", "ALD*PREMIUM", "-18.00", "Shopping", "S2"],
      ]),
    });
    const brm = ctx.db
      .query<{ id: number }, []>("SELECT id FROM transactions WHERE description = 'BRM*PREMIUM'")
      .get();
    if (!brm) throw new Error("missing txn");
    const dining = idOf(ctx.db, "categories", "dining");
    setManualClassification(ctx, brm.id, {
      expectedVersion: 1,
      lines: [
        {
          amountCents: -1200,
          scope: "personal",
          categoryId: dining,
          projectId: null,
          serviceId: null,
        },
      ],
      rememberRule: { accountOnly: false },
    });
    const listAld = listTransactions(ctx.db, {
      scope: "combined",
      q: "ALD*PREMIUM",
      limit: 10,
      offset: 0,
    });
    expect(listAld.items[0]?.lines[0]?.categoryId).toBe(idOf(ctx.db, "categories", "shopping"));
  });

  test("brand names with digits and cheques stay whole while dates, months and trailing codes collapse into one shop", () => {
    expect(merchantKey("7TINSMITHS 40112")).toBe("7TINSMITHS");
    expect(merchantKey("1HEDDLE")).toBe("1HEDDLE");
    expect(merchantKey("CHECK 1042")).not.toBe(merchantKey("CHECK 1043"));
    expect(merchantKey("CHEQUE #501")).not.toBe(merchantKey("CHEQUE #502"));
    expect(merchantKey("BARROWSTALL*2K4AB1CD0")).toBe("BARROWSTALL");
    expect(merchantKey("BARROWSTALL*7H1XQ9ZZ2")).toBe("BARROWSTALL");
    expect(merchantKey("BARROWSTALL*ABC12")).toBe("BARROWSTALL");
    expect(merchantKey("BARROWSTALL*X99ZZ")).toBe("BARROWSTALL");
    expect(merchantKey("HEDDLEPIN AI*OCT 2026")).toBe("HEDDLEPIN AI");
    expect(merchantKey("HEDDLEPIN AI*NOV 2026")).toBe("HEDDLEPIN AI");
    expect(merchantKey("CINDERKETTLE COFFEE 03NOV")).toBe("CINDERKETTLE COFFEE");
    expect(merchantKey("CINDERKETTLE COFFEE 04NOV")).toBe("CINDERKETTLE COFFEE");
    // Leading month+year date tokens must not be mistaken for a brand name with digits.
    expect(merchantKey("NOV26 CINDERKETTLE COFFEE")).toBe("CINDERKETTLE COFFEE");
    expect(merchantKey("DEC26 CINDERKETTLE COFFEE")).toBe("CINDERKETTLE COFFEE");
  });
});

describe("subscription resilience and period averages", () => {
  test("late, skipped, 3x and confirmed 8x price rises update the series while off-day, late-and-dearer, or followed-by-old-price purchases do not", () => {
    // Late (8d same price), skipped month, and 3x step on usual billing day
    const ctx = freshCtx();
    const accountId = idOf(ctx.db, "accounts", "vellumfield-card");
    importStatement(ctx, {
      accountId,
      sourceName: "subs.csv",
      csv: csv([
        ["2026-06-10", "SLUICEWEIR NOTES", "-10.00", "Software", "C1"],
        ["2026-07-10", "SLUICEWEIR NOTES", "-10.00", "Software", "C2"],
        ["2026-08-18", "SLUICEWEIR NOTES", "-10.00", "Software", "C3"],
        ["2026-10-10", "SLUICEWEIR NOTES", "-30.00", "Software", "C4"],
      ]),
    });
    const [sub] = listSubscriptions(ctx.db);
    expect(sub?.currentAmountCents).toBe(3000);
    expect(sub?.lastChargedOn).toBe("2026-10-10");
    expect(sub?.chargeCount).toBe(4);
    expect(listAlerts(ctx.db, "all").some((a) => a.kind === "price_increase")).toBe(true);

    // Confirmed 8x tier upgrade ($10 -> $80, $80 on usual billing day) stays ONE continuous series
    const ctxTier = freshCtx();
    importStatement(ctxTier, {
      accountId: idOf(ctxTier.db, "accounts", "vellumfield-card"),
      sourceName: "tier.csv",
      csv: csv([
        ["2026-06-10", "SLUICEWEIR NOTES", "-10.00", "Software", "T1"],
        ["2026-07-10", "SLUICEWEIR NOTES", "-10.00", "Software", "T2"],
        ["2026-08-10", "SLUICEWEIR NOTES", "-80.00", "Software", "T3"],
        ["2026-09-10", "SLUICEWEIR NOTES", "-80.00", "Software", "T4"],
      ]),
    });
    const [tierSub] = listSubscriptions(ctxTier.db);
    expect(tierSub?.currentAmountCents).toBe(8000);
    expect(tierSub?.chargeCount).toBe(4);
    expect(tierSub?.firstChargedOn).toBe("2026-06-10");
    expect(tierSub?.prices.length).toBe(2);
    expect(listAlerts(ctxTier.db, "all").some((a) => a.kind === "price_increase")).toBe(true);

    // A 3x charge on the usual billing day followed immediately by the old $15 price is ignored (oldPriceFollows)
    const ctxOldFollows = freshCtx();
    importStatement(ctxOldFollows, {
      accountId: idOf(ctxOldFollows.db, "accounts", "vellumfield-card"),
      sourceName: "old-follows.csv",
      csv: csv([
        ["2026-06-10", "BARROWSTALL PASS", "-15.00", "Shopping", "OF1"],
        ["2026-07-10", "BARROWSTALL PASS", "-15.00", "Shopping", "OF2"],
        ["2026-08-10", "BARROWSTALL PASS", "-45.00", "Shopping", "OF3"],
        ["2026-08-11", "BARROWSTALL PASS", "-15.00", "Shopping", "OF4"],
        ["2026-09-10", "BARROWSTALL PASS", "-15.00", "Shopping", "OF5"],
      ]),
    });
    const [ofSub] = listSubscriptions(ctxOldFollows.db);
    expect(ofSub?.currentAmountCents).toBe(1500);
    expect(ofSub?.chargeCount).toBe(4);
    expect(listAlerts(ctxOldFollows.db, "all").some((a) => a.kind === "price_increase")).toBe(
      false,
    );

    // A 3x charge 5 days off the usual billing day (no old price following) is ignored (onDay)
    const ctxOffDay = freshCtx();
    importStatement(ctxOffDay, {
      accountId: idOf(ctxOffDay.db, "accounts", "vellumfield-card"),
      sourceName: "off-day.csv",
      csv: csv([
        ["2026-06-10", "BARROWSTALL PASS", "-15.00", "Shopping", "OD1"],
        ["2026-07-10", "BARROWSTALL PASS", "-15.00", "Shopping", "OD2"],
        ["2026-08-15", "BARROWSTALL PASS", "-45.00", "Shopping", "OD3"],
      ]),
    });
    const [odSub] = listSubscriptions(ctxOffDay.db);
    expect(odSub?.currentAmountCents).toBe(1500);
    expect(odSub?.chargeCount).toBe(2);
    expect(listAlerts(ctxOffDay.db, "all").some((a) => a.kind === "price_increase")).toBe(false);

    // Late AND dearer (+20% but 8 days late on a fixed plan) is ignored (late or dearer, not both)
    const ctxLateDearer = freshCtx();
    importStatement(ctxLateDearer, {
      accountId: idOf(ctxLateDearer.db, "accounts", "vellumfield-card"),
      sourceName: "late-dearer.csv",
      csv: csv([
        ["2026-06-10", "BARROWSTALL PASS", "-15.00", "Shopping", "LD1"],
        ["2026-07-10", "BARROWSTALL PASS", "-15.00", "Shopping", "LD2"],
        ["2026-08-18", "BARROWSTALL PASS", "-18.00", "Shopping", "LD3"],
      ]),
    });
    const [ldSub] = listSubscriptions(ctxLateDearer.db);
    expect(ldSub?.currentAmountCents).toBe(1500);
    expect(ldSub?.chargeCount).toBe(2);

    // Two $400 one-time purchases in one week alongside a $15 plan stay out of the series
    const ctxShop = freshCtx();
    importStatement(ctxShop, {
      accountId: idOf(ctxShop.db, "accounts", "vellumfield-card"),
      sourceName: "shop.csv",
      csv: csv([
        ["2026-06-10", "BARROWSTALL PASS", "-15.00", "Shopping", "P1"],
        ["2026-07-10", "BARROWSTALL PASS", "-15.00", "Shopping", "P2"],
        ["2026-08-05", "BARROWSTALL PASS", "-400.00", "Shopping", "P3"],
        ["2026-08-08", "BARROWSTALL PASS", "-400.00", "Shopping", "P4"],
        ["2026-08-10", "BARROWSTALL PASS", "-15.00", "Shopping", "P5"],
        ["2026-09-10", "BARROWSTALL PASS", "-15.00", "Shopping", "P6"],
      ]),
    });
    const [shopSub] = listSubscriptions(ctxShop.db);
    expect(shopSub?.currentAmountCents).toBe(1500);
    expect(listAlerts(ctxShop.db, "all").some((a) => a.kind === "price_increase")).toBe(false);
  });

  test("usage-based bills arriving 6 to 10 days late once stay unbroken across 100 random series", () => {
    const rnd = prng(20261229);
    for (let trial = 0; trial < 100; trial += 1) {
      const ctx = freshCtx();
      const accountId = idOf(ctx.db, "accounts", "reedsluice-checking");
      const baseDay = 5 + Math.floor(rnd() * 15);
      const lateDays = 6 + Math.floor(rnd() * 5); // 6..10 days late in month 4
      let price = 6000 + Math.floor(rnd() * 8000);
      const rows: [string, string, string, string, string][] = [];
      for (let m = 1; m <= 6; m += 1) {
        const mm = String(m).padStart(2, "0");
        const nominal = `2026-${mm}-${String(baseDay).padStart(2, "0")}`;
        const posted = m === 4 ? addDays(nominal, lateDays) : nominal;
        // Vary amount each month within ±20% (never equal to previous)
        const delta = Math.max(150, Math.floor(price * (0.04 + rnd() * 0.14)));
        price = m === 1 ? price : rnd() < 0.5 ? price + delta : Math.max(2000, price - delta);
        const amt = `-${Math.floor(price / 100)}.${String(price % 100).padStart(2, "0")}`;
        rows.push([posted, "MUNICIPAL POWER & WATER", amt, "Utilities", `U${trial}-${m}`]);
      }
      importStatement(ctx, { accountId, sourceName: `u-${trial}.csv`, csv: csv(rows) });
      const subs = listSubscriptions(ctx.db);
      expect(subs.length).toBe(1);
      expect(subs[0]?.pricing).toBe("variable");
      expect(subs[0]?.chargeCount).toBe(6);
      expect(subs[0]?.lapsed).toBe(false);
      expect(
        dashboard(ctx.db, { scope: "combined", from: "2026-01", to: "2026-06" })
          .activeSubscriptions,
      ).toBe(1);
    }
  });

  test("moved subscriptions leave the old card, simultaneous plans on two cards both stay active, and returning to the first card resumes", () => {
    // 1. Simple move from card A to card B
    const ctx = freshCtx();
    const cardA = idOf(ctx.db, "accounts", "vellumfield-card");
    const cardB = idOf(ctx.db, "accounts", "workshop-card");
    importStatement(ctx, {
      accountId: cardA,
      sourceName: "card-a.csv",
      csv: csv([
        ["2026-07-10", "CRANKREEL*MEMBERSHIP", "-15.00", "Entertainment", "A1"],
        ["2026-08-10", "CRANKREEL*MEMBERSHIP", "-15.00", "Entertainment", "A2"],
        ["2026-09-10", "CRANKREEL*MEMBERSHIP", "-15.00", "Entertainment", "A3"],
      ]),
    });
    importStatement(ctx, {
      accountId: cardB,
      sourceName: "card-b.csv",
      csv: csv([
        ["2026-10-10", "CRANKREEL*MEMBERSHIP", "-15.00", "Entertainment", "B1"],
        ["2026-11-10", "CRANKREEL*MEMBERSHIP", "-15.00", "Entertainment", "B2"],
      ]),
    });
    expect(listSubscriptions(ctx.db).filter((s) => s.status === "active" && !s.lapsed).length).toBe(
      1,
    );
    expect(
      dashboard(ctx.db, { scope: "combined", from: "2026-07", to: "2026-11" })
        .subscriptionMonthlyCents,
    ).toBe(1500);

    // 2. Simultaneous plans on two cards (1st and 28th): both stay active
    const ctxDual = freshCtx();
    const dualA = idOf(ctxDual.db, "accounts", "vellumfield-card");
    const dualB = idOf(ctxDual.db, "accounts", "workshop-card");
    importStatement(ctxDual, {
      accountId: dualA,
      sourceName: "dual-a.csv",
      csv: csv([
        ["2026-09-01", "JOINERBENCH GIT*PERSONAL PRO", "-7.00", "Software", "DA1"],
        ["2026-10-01", "JOINERBENCH GIT*PERSONAL PRO", "-7.00", "Software", "DA2"],
        ["2026-11-01", "JOINERBENCH GIT*PERSONAL PRO", "-7.00", "Software", "DA3"],
      ]),
    });
    importStatement(ctxDual, {
      accountId: dualB,
      sourceName: "dual-b.csv",
      csv: csv([
        ["2026-09-28", "JOINERBENCH GIT*TEAM", "-21.00", "Software", "DB1"],
        ["2026-10-28", "JOINERBENCH GIT*TEAM", "-21.00", "Software", "DB2"],
        ["2026-11-28", "JOINERBENCH GIT*TEAM", "-21.00", "Software", "DB3"],
      ]),
    });
    expect(
      listSubscriptions(ctxDual.db).filter((s) => s.status === "active" && !s.lapsed).length,
    ).toBe(2);
    expect(
      dashboard(ctxDual.db, { scope: "combined", from: "2026-09", to: "2026-11" })
        .subscriptionMonthlyCents,
    ).toBe(2800);

    // 3. Card 1 -> Card 2 -> back to Card 1: newest series on Card 1 stays active
    const ctxBack = freshCtx();
    const backA = idOf(ctxBack.db, "accounts", "vellumfield-card");
    const backB = idOf(ctxBack.db, "accounts", "workshop-card");
    importStatement(ctxBack, {
      accountId: backA,
      sourceName: "back-a.csv",
      csv: csv([
        ["2026-01-10", "CRANKREEL*MEMBERSHIP", "-15.00", "Entertainment", "R1"],
        ["2026-02-10", "CRANKREEL*MEMBERSHIP", "-15.00", "Entertainment", "R2"],
        ["2026-03-10", "CRANKREEL*MEMBERSHIP", "-15.00", "Entertainment", "R3"],
        ["2026-08-10", "CRANKREEL*MEMBERSHIP", "-15.00", "Entertainment", "R7"],
        ["2026-09-10", "CRANKREEL*MEMBERSHIP", "-15.00", "Entertainment", "R8"],
        ["2026-10-10", "CRANKREEL*MEMBERSHIP", "-15.00", "Entertainment", "R9"],
        ["2026-11-10", "CRANKREEL*MEMBERSHIP", "-15.00", "Entertainment", "R10"],
      ]),
    });
    importStatement(ctxBack, {
      accountId: backB,
      sourceName: "back-b.csv",
      csv: csv([
        ["2026-04-10", "CRANKREEL*MEMBERSHIP", "-15.00", "Entertainment", "R4"],
        ["2026-05-10", "CRANKREEL*MEMBERSHIP", "-15.00", "Entertainment", "R5"],
        ["2026-06-10", "CRANKREEL*MEMBERSHIP", "-15.00", "Entertainment", "R6"],
      ]),
    });
    const activeBack = listSubscriptions(ctxBack.db).filter(
      (s) => s.status === "active" && !s.lapsed,
    );
    expect(activeBack.length).toBe(1);
    expect(activeBack[0]?.accountId).toBe(backA);
    expect(activeBack[0]?.lastChargedOn).toBe("2026-11-10");
  });

  test("default dashboard window with only three months of data spans three months, not twelve", async () => {
    const ctx = freshCtx();
    const accountId = idOf(ctx.db, "accounts", "vellumfield-card");
    importStatement(ctx, {
      accountId,
      sourceName: "q4.csv",
      csv: csv([
        ["2026-10-05", "BORAGEFIELD GROCERS", "-300.00", "Groceries", "Q1"],
        ["2026-11-05", "BORAGEFIELD GROCERS", "-300.00", "Groceries", "Q2"],
        ["2026-12-05", "BORAGEFIELD GROCERS", "-300.00", "Groceries", "Q3"],
      ]),
    });
    const { call } = testApp(ctx);
    const auth = await login(call);
    const dash = (await (
      await call("/api/dashboard", { headers: { cookie: auth.cookie } })
    ).json()) as { from: string; to: string; months: { month: string }[]; spendCents: number };
    expect(dash.from).toBe("2026-10");
    expect(dash.to).toBe("2026-12");
    expect(dash.months.length).toBe(3);
    expect(Math.round(dash.spendCents / dash.months.length)).toBe(30000);
  });
});

describe("net refund totals and uncategorized money in", () => {
  test("chart and table month total equals signed sum when one side is a net refund ($1,000 and -$400 is $600)", () => {
    const series = [
      { key: "personal", label: "Personal", colorVar: "--gt-series-1" },
      { key: "business", label: "Business", colorVar: "--gt-series-2" },
    ];
    const { barTotals, netTotals } = monthlyBarTotals(["2026-11"], series, {
      personal: [100000],
      business: [-40000],
    });
    expect(barTotals).toEqual([100000]);
    expect(netTotals).toEqual([60000]);
  });

  test("money in without a known category counts as income and never lowers spending", () => {
    const ctx = freshCtx();
    const accountId = idOf(ctx.db, "accounts", "reedsluice-checking");
    importStatement(ctx, {
      accountId,
      sourceName: "inflow.csv",
      csv: csv([
        ["2026-11-02", "BORAGEFIELD GROCERS", "-200.00", "Groceries", "I1"],
        ["2026-11-05", "REIMBURSEMENT DEPOSIT", "500.00", "", "I2"],
        ["2026-11-06", "BONUS CREDIT", "100.00", "Unknown Bank Label", "I3"],
        ["2026-11-08", "BORAGEFIELD RETURN", "20.00", "Groceries", "I4"],
      ]),
    });
    const dash = dashboard(ctx.db, { scope: "combined", from: "2026-11", to: "2026-11" });
    expect(dash.spendCents).toBe(18000);
    expect(dash.incomeCents).toBe(60000);
    expect(dash.netCents).toBe(42000);
  });

  test("cross-scope transfers show the larger side in each scope and combined rather than adding both sides", () => {
    const ctx = freshCtx();
    importStatement(ctx, {
      accountId: idOf(ctx.db, "accounts", "reedsluice-checking"),
      sourceName: "personal.csv",
      csv: csv([["2026-11-05", "OWNER DRAW TRANSFER", "100.00", "Owner Draw"]]),
    });
    importStatement(ctx, {
      accountId: idOf(ctx.db, "accounts", "workshop-checking"),
      sourceName: "business.csv",
      csv: csv([["2026-11-05", "OWNER DRAW TRANSFER", "-100.00", "Owner Draw"]]),
    });
    const personal = dashboard(ctx.db, { scope: "personal", from: "2026-11", to: "2026-11" });
    const business = dashboard(ctx.db, { scope: "business", from: "2026-11", to: "2026-11" });
    const combined = dashboard(ctx.db, { scope: "combined", from: "2026-11", to: "2026-11" });
    expect(personal.transferCents).toBe(10000);
    expect(business.transferCents).toBe(10000);
    expect(combined.transferCents).toBe(10000);
  });
});

describe("spaced star tags, month-end lapse and header checks", () => {
  test("after a spaced star, a month, date or number is a tag; a word like PRO or TEAM alone stays a distinct shop", () => {
    expect(merchantKey("BARROWSTALL * JAN 2026")).toBe("BARROWSTALL");
    expect(merchantKey("BARROWSTALL * FEB 2026")).toBe("BARROWSTALL");
    expect(merchantKey("BARROWSTALL * 2026-01-15")).toBe("BARROWSTALL");
    expect(merchantKey("BARROWSTALL * 42")).toBe("BARROWSTALL");
    expect(merchantKey("PEBBLEKNOT *CRANKREEL")).toBe("CRANKREEL");
    expect(merchantKey("PEBBLEKNOT * PRO")).toBe("PRO");
    expect(merchantKey("PEBBLEKNOT * TEAM")).toBe("TEAM");
    expect(merchantKey("PEBBLEKNOT * INVOICE")).toBe("INVOICE");
    expect(merchantKey("PEBBLEKNOT * 7TINSMITHS")).toBe("7TINSMITHS");

    const ctx = freshCtx();
    const accountId = idOf(ctx.db, "accounts", "vellumfield-card");
    importStatement(ctx, {
      accountId,
      sourceName: "spaced.csv",
      csv: csv([
        ["2026-01-05", "BARROWSTALL * JAN 2026", "-15.00", "Software", "SP1"],
        ["2026-02-05", "BARROWSTALL * FEB 2026", "-15.00", "Software", "SP2"],
        ["2026-02-10", "PEBBLEKNOT * PRO", "-4.25", "Shopping", "SP3"],
        ["2026-02-10", "PEBBLEKNOT * TEAM", "-5.25", "Shopping", "SP4"],
      ]),
    });
    const subs = listSubscriptions(ctx.db);
    expect(subs.length).toBe(1);
    expect(subs[0]?.merchantKey).toBe("BARROWSTALL");

    const pro = ctx.db
      .query<{ id: number }, []>(
        "SELECT id FROM transactions WHERE description = 'PEBBLEKNOT * PRO'",
      )
      .get();
    if (!pro) throw new Error("missing PRO txn");
    setManualClassification(ctx, pro.id, {
      expectedVersion: 1,
      lines: [
        {
          amountCents: -425,
          scope: "business",
          categoryId: idOf(ctx.db, "categories", "software"),
          projectId: idOf(ctx.db, "projects", "shared-overhead"),
          serviceId: null,
        },
      ],
      rememberRule: { accountOnly: false },
    });
    expect(
      dashboard(ctx.db, { scope: "personal", from: "2026-02", to: "2026-02" }).spendCents,
    ).toBe(1500 + 525);
    expect(
      dashboard(ctx.db, { scope: "business", from: "2026-02", to: "2026-02" }).spendCents,
    ).toBe(425);
  });

  test("a single late month-end outlier does not push a 28th-of-month plan past its lapse date", () => {
    const ctx = freshCtx();
    const accountId = idOf(ctx.db, "accounts", "vellumfield-card");
    importStatement(ctx, {
      accountId,
      sourceName: "outlier.csv",
      csv: csv([
        ["2024-10-28", "SLUICEWEIR NOTES", "-10.00", "Software", "O1"],
        ["2024-11-28", "SLUICEWEIR NOTES", "-10.00", "Software", "O2"],
        ["2024-12-31", "SLUICEWEIR NOTES", "-10.00", "Software", "O3"],
        ["2025-01-28", "SLUICEWEIR NOTES", "-10.00", "Software", "O4"],
        ["2025-02-28", "SLUICEWEIR NOTES", "-10.00", "Software", "O5"],
        ["2025-05-09", "BORAGEFIELD GROCERS", "-5.00", "Groceries", "O6"],
      ]),
    });
    const [sub] = listSubscriptions(ctx.db);
    expect(sub?.nextExpectedOn).toBe("2025-03-28");
    expect(sub?.lapsed).toBe(true);
    expect(
      dashboard(ctx.db, { scope: "combined", from: "2024-10", to: "2025-05" })
        .subscriptionMonthlyCents,
    ).toBe(0);
  });

  test("control characters in the CSV header row are rejected", () => {
    expect(() =>
      parseStatement("date\t,description,amount\n2026-11-01,BORAGEFIELD GROCERS,-5.00\n"),
    ).toThrow(/control characters/i);
    expect(() =>
      parseStatement("date,description\u0007,amount\n2026-11-01,BORAGEFIELD GROCERS,-5.00\n"),
    ).toThrow(/control characters/i);
  });

  test("documented opening-charge limits: a late third usage bill hides the series, and an opening price change is variable or starts a new series without an alert", () => {
    const lateOpening = freshCtx();
    importStatement(lateOpening, {
      accountId: idOf(lateOpening.db, "accounts", "reedsluice-checking"),
      sourceName: "late-open.csv",
      csv: csv([
        ["2026-01-05", "MUNICIPAL POWER & WATER", "-40.00", "Utilities", "LO1"],
        ["2026-02-05", "MUNICIPAL POWER & WATER", "-50.00", "Utilities", "LO2"],
        ["2026-03-13", "MUNICIPAL POWER & WATER", "-45.00", "Utilities", "LO3"],
        ["2026-04-05", "MUNICIPAL POWER & WATER", "-55.00", "Utilities", "LO4"],
        ["2026-05-05", "MUNICIPAL POWER & WATER", "-48.00", "Utilities", "LO5"],
      ]),
    });
    expect(listSubscriptions(lateOpening.db)).toEqual([]);

    const earlyStep = freshCtx();
    importStatement(earlyStep, {
      accountId: idOf(earlyStep.db, "accounts", "vellumfield-card"),
      sourceName: "early-step.csv",
      csv: csv([
        ["2026-01-05", "SLUICEWEIR NOTES", "-10.00", "Software", "ES1"],
        ["2026-02-05", "SLUICEWEIR NOTES", "-12.00", "Software", "ES2"],
        ["2026-03-05", "SLUICEWEIR NOTES", "-12.00", "Software", "ES3"],
        ["2026-04-05", "SLUICEWEIR NOTES", "-12.00", "Software", "ES4"],
      ]),
    });
    const [sub] = listSubscriptions(earlyStep.db);
    expect(sub?.pricing).toBe("variable");
    expect(sub?.currentAmountCents).toBe(1200);
    expect(listAlerts(earlyStep.db, "all").some((a) => a.kind === "price_increase")).toBe(false);

    const bigOpeningStep = freshCtx();
    importStatement(bigOpeningStep, {
      accountId: idOf(bigOpeningStep.db, "accounts", "vellumfield-card"),
      sourceName: "big-open.csv",
      csv: csv([
        ["2026-01-05", "SLUICEWEIR NOTES", "-10.00", "Software", "BO1"],
        ["2026-02-05", "SLUICEWEIR NOTES", "-50.00", "Software", "BO2"],
        ["2026-03-05", "SLUICEWEIR NOTES", "-50.00", "Software", "BO3"],
        ["2026-04-05", "SLUICEWEIR NOTES", "-50.00", "Software", "BO4"],
      ]),
    });
    const [bigSub] = listSubscriptions(bigOpeningStep.db);
    expect(bigSub?.pricing).toBe("fixed");
    expect(bigSub?.firstChargedOn).toBe("2026-02-05");
    expect(bigSub?.currentAmountCents).toBe(5000);
    expect(listAlerts(bigOpeningStep.db, "all").some((a) => a.kind === "price_increase")).toBe(
      false,
    );
  });
});

import { describe, expect, test } from "bun:test";
import { importStatement } from "../src/server/domain/ingest.ts";
import {
  detectSubscriptions,
  listAlerts,
  listSubscriptions,
  setSubscriptionStatus,
} from "../src/server/domain/subscriptions.ts";
import { count, csv, freshCtx, idOf } from "./helpers.ts";

type Row = [string, string, string, string?, string?];

function load(rows: Row[], account = "vellumfield-card") {
  const ctx = freshCtx();
  const accountId = idOf(ctx.db, "accounts", account);
  const result = importStatement(ctx, { accountId, sourceName: "s.csv", csv: csv(rows) });
  return { ctx, accountId, result };
}

const monthly = (desc: string, amounts: string[], day = "06"): Row[] =>
  amounts.map((a, i) => [
    `2026-${String(i + 1).padStart(2, "0")}-${day}`,
    desc,
    a,
    "Entertainment",
  ]);

describe("recurring detection", () => {
  test("a fixed monthly price is a subscription after the second charge, with one new-subscription alert", () => {
    const { ctx } = load(monthly("CRANKREEL*MEMBERSHIP", ["-15.49", "-15.49"]));
    const subs = listSubscriptions(ctx.db);
    expect(subs.map((s) => [s.displayName, s.cadence, s.pricing, s.currentAmountCents])).toEqual([
      ["Crankreel", "monthly", "fixed", 1549],
    ]);
    const alerts = listAlerts(ctx.db, "all");
    expect(alerts.map((a) => a.kind)).toEqual(["new_subscription"]);
    expect(alerts[0]?.occurredOn).toBe("2026-02-06");
  });

  test("a price increase is recorded in history and alerts once", () => {
    const { ctx } = load(monthly("CRANKREEL*MEMBERSHIP", ["-15.49", "-15.49", "-17.99", "-17.99"]));
    const [sub] = listSubscriptions(ctx.db);
    expect(sub?.prices.map((p) => [p.effectiveOn, p.amountCents, p.previousAmountCents])).toEqual([
      ["2026-01-06", 1549, null],
      ["2026-03-06", 1799, 1549],
    ]);
    const kinds = listAlerts(ctx.db, "all")
      .map((a) => a.kind)
      .sort();
    expect(kinds).toEqual(["new_subscription", "price_increase"]);
    expect(sub?.monthlyEquivalentCents).toBe(1799);
  });

  test("usage-based bills need three on-cadence charges and raise no price alerts", () => {
    const two = load(monthly("KILNRACK COMPUTE*INV", ["-300.00", "-330.00"], "01"));
    expect(listSubscriptions(two.ctx.db)).toEqual([]);
    const three = load(monthly("KILNRACK COMPUTE*INV", ["-300.00", "-330.00", "-360.00"], "01"));
    const [sub] = listSubscriptions(three.ctx.db);
    expect(sub?.pricing).toBe("variable");
    expect(listAlerts(three.ctx.db, "all").map((a) => a.kind)).toEqual(["new_subscription"]);
  });

  test("a café visited about monthly is not a subscription", () => {
    const { ctx } = load([
      ["2026-01-05", "CINDERKETTLE COFFEE", "-4.50", "Restaurants"],
      ["2026-01-19", "CINDERKETTLE COFFEE", "-6.00", "Restaurants"],
      ["2026-02-05", "CINDERKETTLE COFFEE", "-4.75", "Restaurants"],
      ["2026-02-11", "CINDERKETTLE COFFEE", "-12.00", "Restaurants"],
      ["2026-03-05", "CINDERKETTLE COFFEE", "-5.10", "Restaurants"],
      ["2026-03-20", "CINDERKETTLE COFFEE", "-3.00", "Restaurants"],
    ]);
    expect(listSubscriptions(ctx.db)).toEqual([]);
  });

  test("transfers and income are never subscriptions", () => {
    const { ctx } = load(
      [
        ["2026-01-20", "VELLUMFIELD CARD AUTOPAY", "-200.00", "Credit Card Payment"],
        ["2026-02-20", "VELLUMFIELD CARD AUTOPAY", "-200.00", "Credit Card Payment"],
        ["2026-03-20", "VELLUMFIELD CARD AUTOPAY", "-200.00", "Credit Card Payment"],
      ],
      "reedsluice-checking",
    );
    expect(listSubscriptions(ctx.db)).toEqual([]);
  });

  test("an annual renewal raises an unexpected-renewal alert", () => {
    const { ctx } = load([
      ["2025-11-20", "SHUTTERTIN PHOTOS ANNUAL", "-99.99", "Software"],
      ["2026-11-20", "SHUTTERTIN PHOTOS ANNUAL", "-99.99", "Software"],
    ]);
    expect(listSubscriptions(ctx.db)[0]?.cadence).toBe("annual");
    expect(listAlerts(ctx.db, "all").map((a) => a.title)).toEqual([
      "Annual renewal: Shuttertin Photos Annual",
    ]);
  });

  test("a charge after you mark a subscription cancelled raises an alert", () => {
    const { ctx, accountId } = load(
      monthly("PLINTHLIFT FITNESS", ["-39.00", "-39.00", "-39.00"], "28"),
    );
    const sub = listSubscriptions(ctx.db)[0];
    if (!sub) throw new Error("no subscription");
    expect(
      setSubscriptionStatus(ctx, sub.id, { status: "cancelled", cancelledOn: "2026-03-01" })
        .alertsCreated,
    ).toBe(1);
    importStatement(ctx, {
      accountId,
      sourceName: "apr.csv",
      csv: csv([["2026-04-28", "PLINTHLIFT FITNESS", "-39.00", "Health"]]),
    });
    const renewals = listAlerts(ctx.db, "all").filter((a) => a.kind === "unexpected_renewal");
    expect(renewals.map((a) => a.occurredOn).sort()).toEqual(["2026-03-28", "2026-04-28"]);
    expect(listSubscriptions(ctx.db)[0]?.status).toBe("cancelled");
  });
});

describe("alert idempotency", () => {
  test("re-running detection and re-importing add no alerts, and dismissals stick", () => {
    const rows = monthly("CRANKREEL*MEMBERSHIP", ["-15.49", "-15.49", "-17.99"]);
    const { ctx, accountId } = load(rows);
    const n = count(ctx.db, "SELECT COUNT(*) AS n FROM alerts");
    expect(n).toBe(2);
    ctx.db.run("UPDATE alerts SET dismissed_at = 'x'");
    expect(detectSubscriptions(ctx)).toBe(0);
    expect(detectSubscriptions(ctx)).toBe(0);
    importStatement(ctx, { accountId, sourceName: "again.csv", csv: csv(rows) });
    expect(count(ctx.db, "SELECT COUNT(*) AS n FROM alerts")).toBe(n);
    expect(listAlerts(ctx.db, "open")).toEqual([]);
    expect(count(ctx.db, "SELECT COUNT(*) AS n FROM subscription_prices")).toBe(2);
    expect(count(ctx.db, "SELECT COUNT(*) AS n FROM subscription_charges")).toBe(3);
  });
});

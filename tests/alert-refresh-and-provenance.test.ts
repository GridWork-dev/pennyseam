import { describe, expect, test } from "bun:test";
import { type Ctx, fixedClock } from "../src/server/domain/context.ts";
import { importStatement } from "../src/server/domain/ingest.ts";
import { dashboard, listTransactions } from "../src/server/domain/reports.ts";
import {
  dismissAlert,
  listAlerts,
  listSubscriptions,
  setSubscriptionStatus,
} from "../src/server/domain/subscriptions.ts";
import type { Rule, Subscription } from "../src/shared/types.ts";
import { showAverage } from "../src/web/view-helpers.ts";
import { csv, freshCtx, idOf, login, mutation, seededCtx, testApp } from "./helpers.ts";

const T1 = "2026-12-01T10:00:00.000Z";
const T2 = "2026-12-05T10:00:00.000Z";

function gymCtx(): Ctx {
  const ctx = { ...freshCtx(), now: fixedClock(T1) };
  importStatement(ctx, {
    accountId: idOf(ctx.db, "accounts", "vellumfield-card"),
    sourceName: "g.csv",
    csv: csv(
      ["01", "02", "03", "04"].map((m, i) => [
        `2026-${m}-28`,
        "PLINTHLIFT FITNESS",
        "-39.00",
        "Health",
        `G${i}`,
      ]),
    ),
  });
  return ctx;
}

const rows = (ctx: Ctx) =>
  ctx.db
    .query<
      {
        dedupe_key: string;
        detail: string;
        created_at: string;
        dismissed_at: string | null;
        previous_amount_cents: number | null;
        title: string;
      },
      []
    >(
      "SELECT dedupe_key, detail, created_at, dismissed_at, previous_amount_cents, title FROM alerts WHERE active = 1 ORDER BY dedupe_key",
    )
    .all();

describe("retained alerts are refreshed on recomputation", () => {
  test("changing the cancellation date rewrites the alert text but keeps dismissal, created time and count", () => {
    const ctx = gymCtx();
    const sub = listSubscriptions(ctx.db)[0];
    if (!sub) throw new Error("no subscription");
    expect(
      setSubscriptionStatus(ctx, sub.id, { status: "cancelled", cancelledOn: "2026-03-15" })
        .alertsCreated,
    ).toBe(2);
    const mar = listAlerts(ctx.db, "open").find((a) => a.occurredOn === "2026-03-28");
    if (!mar) throw new Error("no March alert");
    dismissAlert(ctx, mar.id, true);

    const later: Ctx = { db: ctx.db, now: fixedClock(T2) };
    expect(
      setSubscriptionStatus(later, sub.id, { status: "cancelled", cancelledOn: "2026-03-20" })
        .alertsCreated,
    ).toBe(0);
    const after = rows(ctx).filter((r) => r.dedupe_key.startsWith("after_cancel:"));
    expect(after.length).toBe(2);
    for (const r of after) {
      expect(r.detail).toContain("2026-03-20");
      expect(r.detail).not.toContain("2026-03-15");
      expect(r.created_at).toBe(T1);
    }
    expect(listAlerts(ctx.db, "all").find((a) => a.id === mar.id)?.dismissedAt).toBe(T1);

    // Moving the date earlier adds exactly one genuinely new alert.
    expect(
      setSubscriptionStatus(later, sub.id, { status: "cancelled", cancelledOn: "2026-02-15" })
        .alertsCreated,
    ).toBe(1);
    const feb = rows(ctx).find(
      (r) => r.dedupe_key.startsWith("after_cancel:") && r.detail.includes("on 2026-02-28"),
    );
    expect(feb?.created_at).toBe(T2);
  });

  test("a stale previous amount and text are recomputed without touching dismissal or created time", () => {
    const ctx = { ...freshCtx(), now: fixedClock(T1) };
    const card = idOf(ctx.db, "accounts", "vellumfield-card");
    importStatement(ctx, {
      accountId: card,
      sourceName: "s.csv",
      csv: csv([
        ["2026-01-06", "CRANKREEL*MEMBERSHIP", "-15.49", "Entertainment", "S1"],
        ["2026-02-06", "CRANKREEL*MEMBERSHIP", "-15.49", "Entertainment", "S2"],
        ["2026-03-06", "CRANKREEL*MEMBERSHIP", "-17.99", "Entertainment", "S3"],
      ]),
    });
    const fresh = rows(ctx).find((r) => r.dedupe_key.startsWith("price_increase:"));
    // What an older computation (or a since-corrected previous charge) left behind.
    ctx.db.run(
      "UPDATE alerts SET previous_amount_cents = 1, title = 'stale', detail = 'stale', dismissed_at = 'kept' WHERE dedupe_key LIKE 'price_increase:%'",
    );
    importStatement(
      { db: ctx.db, now: fixedClock(T2) },
      {
        accountId: idOf(ctx.db, "accounts", "reedsluice-checking"),
        sourceName: "x.csv",
        csv: csv([["2026-03-10", "UNRELATED", "-1.00"]]),
      },
    );
    const refreshed = rows(ctx).find((r) => r.dedupe_key.startsWith("price_increase:"));
    expect(refreshed).toEqual({ ...(fresh ?? {}), dismissed_at: "kept" } as typeof refreshed);
    expect(refreshed?.previous_amount_cents).toBe(1549);
  });
});

describe("rule provenance", () => {
  test("editing a seeded rule's targets makes it yours; pausing it does not", async () => {
    const ctx = seededCtx();
    const { call } = testApp(ctx);
    const auth = await login(call);
    const id = (merchant: string) =>
      ctx.db
        .query<{ id: number }, [string]>("SELECT id FROM rules WHERE merchant_key = ?1")
        .get(merchant)?.id ?? 0;
    expect(
      (
        await call(
          `/api/rules/${id("LETTERCHUTE MAIL")}`,
          mutation(auth, "PATCH", { projectId: idOf(ctx.db, "projects", "pippinkiln-cms") }),
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await call(
          `/api/rules/${id("TURNTABLEWEIR EDGE")}`,
          mutation(auth, "PATCH", { enabled: false }),
        )
      ).status,
    ).toBe(200);
    const rules = (
      (await (await call("/api/rules", { headers: { cookie: auth.cookie } })).json()) as {
        rules: Rule[];
      }
    ).rules;
    expect(rules.find((r) => r.merchantKey === "LETTERCHUTE MAIL")?.origin).toBe("user");
    expect(rules.find((r) => r.merchantKey === "TURNTABLEWEIR EDGE")?.origin).toBe("demo-seed");
  });
});

describe("overview manual-edit count matches the link it opens", () => {
  test("each scope's count equals the scoped manual-transaction list", () => {
    const { db } = seededCtx();
    const counts: number[] = [];
    for (const scope of ["personal", "business", "combined"] as const) {
      const dash = dashboard(db, { scope, from: "2026-01", to: "2026-12" });
      const list = listTransactions(db, { scope, source: "manual", limit: 1, offset: 0 });
      expect({ scope, n: dash.manualCount }).toEqual({ scope, n: list.total });
      counts.push(dash.manualCount);
    }
    expect(counts[0]).toBeLessThan(counts[2] ?? 0);
  });
});

describe("usage-based averages respect scope", () => {
  const sub = (pricing: "fixed" | "variable", scope: "personal" | "business" | "mixed") =>
    ({ pricing, scope }) as Subscription;
  test("a combined average is hidden for a mixed subscription in a single-scope view", () => {
    expect(showAverage(sub("variable", "mixed"), "personal")).toBe(false);
    expect(showAverage(sub("variable", "mixed"), "business")).toBe(false);
    expect(showAverage(sub("variable", "mixed"), "combined")).toBe(true);
    expect(showAverage(sub("variable", "business"), "business")).toBe(true);
    expect(showAverage(sub("fixed", "personal"), "personal")).toBe(false);
  });
});

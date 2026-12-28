import { describe, expect, test } from "bun:test";
import {
  createRule,
  setManualClassification,
  updateRule,
} from "../src/server/domain/classification.ts";
import { importStatement } from "../src/server/domain/ingest.ts";
import {
  createProject,
  MAX_SLUG,
  slugify,
  suffixedSlug,
  updateProject,
} from "../src/server/domain/projects.ts";
import { dashboard, devSpendSummary, listTransactions } from "../src/server/domain/reports.ts";
import {
  listAlerts,
  listSubscriptions,
  setSubscriptionStatus,
} from "../src/server/domain/subscriptions.ts";
import { SEED_RULES } from "../src/server/seed/reference-data.ts";
import { APP } from "../src/shared/brand.ts";
import type { DevSpendSummary, Rule, TransactionDetail } from "../src/shared/types.ts";
import { count, csv, freshCtx, idOf, login, mutation, seededCtx, testApp } from "./helpers.ts";

const NOV = { from: "2026-11-01", to: "2026-11-30", limit: 50, offset: 0 } as const;

describe("transaction list sums only matching lines", () => {
  const { db } = seededCtx();
  const q = "MARROWTIN BISTRO";

  test("the split Marrowtin Bistro dinner in Nov 2026: personal −9.22, business −9.21, combined −18.43", () => {
    const personal = listTransactions(db, { ...NOV, q, scope: "personal" });
    const business = listTransactions(db, { ...NOV, q, scope: "business" });
    const combined = listTransactions(db, { ...NOV, q, scope: "combined" });
    expect([personal.sumCents, business.sumCents, combined.sumCents]).toEqual([-922, -921, -1843]);
    expect([personal.total, business.total, combined.total]).toEqual([1, 1, 1]);
    expect(personal.lineFiltered && business.lineFiltered && !combined.lineFiltered).toBe(true);
    expect(business.items[0]?.matchedCents).toBe(-921);
    expect(business.items[0]?.amountCents).toBe(-1843);
    expect(combined.items[0]?.matchedCents).toBe(-1843);
  });

  test("project, category and service filters count only their own lines", () => {
    const overhead = idOf(db, "projects", "shared-overhead");
    const dining = idOf(db, "categories", "dining");
    expect(
      listTransactions(db, { ...NOV, q, scope: "combined", projectId: overhead }).sumCents,
    ).toBe(-921);
    expect(
      listTransactions(db, { ...NOV, q, scope: "business", categoryId: dining }).sumCents,
    ).toBe(-921);
    // Filters must hold on the same line: no line is personal *and* on a project.
    const none = listTransactions(db, { ...NOV, q, scope: "personal", projectId: overhead });
    expect([none.total, none.sumCents]).toEqual([0, 0]);

    const finchpin = idOf(db, "projects", "finchpin-api");
    const kilnrack = idOf(db, "services", "kilnrack-compute");
    const byService = listTransactions(db, { ...NOV, scope: "combined", serviceId: kilnrack });
    const byBoth = listTransactions(db, {
      ...NOV,
      scope: "combined",
      serviceId: kilnrack,
      projectId: finchpin,
    });
    const kilnrackTxn = byService.items[0];
    expect(byService.total).toBe(1);
    expect(byService.sumCents).toBe(kilnrackTxn?.amountCents ?? 0);
    const finchpinLine = kilnrackTxn?.lines.find((l) => l.projectId === finchpin)?.amountCents ?? 0;
    expect(byBoth.sumCents).toBe(finchpinLine);
    expect(byBoth.items[0]?.matchedCents).toBe(finchpinLine);
    expect(Math.abs(finchpinLine)).toBeLessThan(Math.abs(byService.sumCents));
  });

  test("filtered sums across many charges equal an independent line sum", () => {
    const software = idOf(db, "categories", "software");
    const list = listTransactions(db, {
      scope: "business",
      categoryId: software,
      limit: 200,
      offset: 0,
    });
    const raw = db
      .query<{ s: number; n: number }, [number]>(
        "SELECT SUM(amount_cents) AS s, COUNT(DISTINCT transaction_id) AS n FROM allocations WHERE scope = 'business' AND category_id = ?1",
      )
      .get(software);
    expect(list.sumCents).toBe(raw?.s ?? -1);
    expect(list.total).toBe(raw?.n ?? -1);
  });
});

describe("project slugs fit the monthly summary schema", () => {
  test("suffixes never push a slug past the limit", () => {
    const base = slugify("x".repeat(48));
    expect(base.length).toBe(MAX_SLUG);
    expect(suffixedSlug(base, 2).length).toBe(MAX_SLUG);
    expect(suffixedSlug(base, 123).length).toBe(MAX_SLUG);
    expect(slugify(`${"a".repeat(39)} b`)).toBe("a".repeat(39));
  });

  test("colliding long names still export through the summary endpoint", async () => {
    const ctx = seededCtx();
    const { call } = testApp(ctx);
    const auth = await login(call);
    const name = "Extremely Long Synthetic Project Name For Testing";
    const slugs: string[] = [];
    for (let i = 0; i < 3; i += 1) {
      const res = await call(
        "/api/projects",
        mutation(auth, "POST", { name: name.slice(0, 48), color: "#123456" }),
      );
      expect(res.status).toBe(200);
      slugs.push(((await res.json()) as { project: { id: number; slug: string } }).project.slug);
    }
    expect(new Set(slugs).size).toBe(3);
    for (const s of slugs) expect(s.length).toBeLessThanOrEqual(MAX_SLUG);
    const projectId = idOf(ctx.db, "projects", slugs[2] ?? "");
    const txn = ctx.db
      .query<{ id: number; amount_cents: number }, []>(
        "SELECT t.id, t.amount_cents FROM transactions t WHERE t.description = 'LETTERCHUTE MAIL' AND t.posted_on LIKE '2026-11-%'",
      )
      .get();
    if (!txn) throw new Error("no txn");
    const put = await call(
      `/api/transactions/${txn.id}/classification`,
      mutation(auth, "PUT", {
        expectedVersion:
          ctx.db
            .query<{ version: number }, [number]>(
              "SELECT version FROM classifications WHERE transaction_id = ?1",
            )
            .get(txn.id)?.version ?? 1,
        lines: [
          {
            amountCents: txn.amount_cents,
            scope: "business",
            categoryId: idOf(ctx.db, "categories", "software"),
            projectId,
            serviceId: idOf(ctx.db, "services", "letterchute-mail"),
          },
        ],
      }),
    );
    expect(put.status).toBe(200);
    const summary = await call("/api/dev-spend/summary?month=2026-11", {
      headers: { cookie: auth.cookie },
    });
    expect(summary.status).toBe(200);
    expect(((await summary.json()) as DevSpendSummary).byProject.map((p) => p.project)).toContain(
      slugs[2] ?? "?",
    );
  });
});

describe("rule patches validate targets even when disabled", () => {
  test("bad targets are 400s; a disabled rule may keep its archived project but not be re-enabled", async () => {
    const ctx = seededCtx();
    const { call } = testApp(ctx);
    const auth = await login(call);
    const ruleId =
      ctx.db
        .query<{ id: number }, []>("SELECT id FROM rules WHERE merchant_key = 'LETTERCHUTE MAIL'")
        .get()?.id ?? 0;
    const patch = (body: object) => call(`/api/rules/${ruleId}`, mutation(auth, "PATCH", body));
    expect((await patch({ enabled: false, projectId: 999999 })).status).toBe(400);
    expect((await patch({ enabled: false, categoryId: 999999 })).status).toBe(400);
    expect((await patch({ enabled: false, serviceId: 999999 })).status).toBe(400);
    expect((await patch({ enabled: false, scope: "personal", projectId: 1 })).status).toBe(200);
    expect((await patch({ scope: "business" })).status).toBe(400);
    const taperpin = idOf(ctx.db, "projects", "taperpin-web");
    expect((await patch({ scope: "business", projectId: taperpin, enabled: false })).status).toBe(
      200,
    );
    updateProject(ctx, taperpin, { active: false });
    expect((await patch({ enabled: false })).status).toBe(200);
    const enable = await patch({ enabled: true });
    expect(enable.status).toBe(400);
    expect(JSON.stringify(await enable.json())).toContain("archived");
  });
});

describe("seed coverage", () => {
  test("every seeded rule matches seeded charges, including Chalksign DNS", () => {
    const { db } = seededCtx();
    for (const r of SEED_RULES) {
      expect({
        merchant: r.merchant,
        n:
          count(db, "SELECT COUNT(*) AS n FROM transactions WHERE merchant_key = ?1", r.merchant) >
          0,
      }).toEqual({ merchant: r.merchant, n: true });
    }
    expect(
      count(
        db,
        "SELECT COUNT(*) AS n FROM classifications c JOIN rules r ON r.id = c.rule_id WHERE r.merchant_key = 'CHALKSIGN DNS'",
      ),
    ).toBe(2);
    expect(devSpendSummary(db, "2026-12").byService.map((s) => s.service)).toContain(
      "chalksign-dns",
    );
  });
});

describe("rule overwrite provenance", () => {
  test("remembering over a demo-seed rule records you and the source charge", async () => {
    const ctx = seededCtx();
    const { call } = testApp(ctx);
    const auth = await login(call);
    const txn = ctx.db
      .query<{ id: number; amount_cents: number }, []>(
        "SELECT id, amount_cents FROM transactions WHERE merchant_key = 'LETTERCHUTE MAIL' ORDER BY posted_on DESC LIMIT 1",
      )
      .get();
    if (!txn) throw new Error("no txn");
    const version =
      ctx.db
        .query<{ version: number }, [number]>(
          "SELECT version FROM classifications WHERE transaction_id = ?1",
        )
        .get(txn.id)?.version ?? 1;
    const res = await call(
      `/api/transactions/${txn.id}/classification`,
      mutation(auth, "PUT", {
        expectedVersion: version,
        lines: [
          {
            amountCents: txn.amount_cents,
            scope: "business",
            categoryId: idOf(ctx.db, "categories", "software"),
            projectId: idOf(ctx.db, "projects", "pippinkiln-cms"),
            serviceId: idOf(ctx.db, "services", "letterchute-mail"),
          },
        ],
        rememberRule: { accountOnly: false },
      }),
    );
    expect(res.status).toBe(200);
    const rules = (
      (await (await call("/api/rules", { headers: { cookie: auth.cookie } })).json()) as {
        rules: Rule[];
      }
    ).rules;
    const rule = rules.filter((r) => r.merchantKey === "LETTERCHUTE MAIL");
    expect(rule.length).toBe(1);
    expect(rule[0]?.origin).toBe("user");
    expect(rule[0]?.createdFromTransactionId).toBe(txn.id);
  });
});

describe("session minting", () => {
  test("HEAD and cross-site subresource loads never create sessions; page loads do", async () => {
    const { call } = testApp();
    expect((await call("/", { method: "HEAD" })).headers.get("set-cookie")).toBeNull();
    for (const dest of ["image", "script", "iframe", "empty", "style"]) {
      const res = await call("/", {
        headers: { "sec-fetch-dest": dest, "sec-fetch-site": "cross-site" },
      });
      expect({ dest, cookie: res.headers.get("set-cookie") }).toEqual({ dest, cookie: null });
    }
    expect(
      (
        await call("/", { headers: { "sec-fetch-dest": "document", "sec-fetch-site": "none" } })
      ).headers.get("set-cookie"),
    ).toContain(`${APP.cookieName}=`);
    expect((await call("/")).headers.get("set-cookie")).toContain(`${APP.cookieName}=`);
  });
});

function crankreelCtx() {
  const ctx = freshCtx();
  const accountId = idOf(ctx.db, "accounts", "vellumfield-card");
  importStatement(ctx, {
    accountId,
    sourceName: "s.csv",
    csv: csv([
      ["2026-01-06", "CRANKREEL*MEMBERSHIP", "-15.49", "Entertainment", "S1"],
      ["2026-02-06", "CRANKREEL*MEMBERSHIP", "-15.49", "Entertainment", "S2"],
      ["2026-03-06", "CRANKREEL*MEMBERSHIP", "-17.99", "Entertainment", "S3"],
    ]),
  });
  const ids = ctx.db
    .query<{ id: number; amount_cents: number }, []>(
      "SELECT id, amount_cents FROM transactions ORDER BY posted_on",
    )
    .all();
  const version = (id: number): number =>
    ctx.db
      .query<{ version: number }, [number]>(
        "SELECT version FROM classifications WHERE transaction_id = ?1",
      )
      .get(id)?.version ?? 0;
  return { ctx, accountId, ids, version };
}

describe("subscriptions follow reclassification", () => {
  test("reclassifying the charges as transfers removes the subscription and its alerts; reverting restores them", () => {
    const { ctx, ids, version } = crankreelCtx();
    expect(listSubscriptions(ctx.db).length).toBe(1);
    expect(listAlerts(ctx.db, "all").length).toBe(2);
    const transfer = idOf(ctx.db, "categories", "internal-transfer");
    for (const t of ids) {
      setManualClassification(ctx, t.id, {
        expectedVersion: version(t.id),
        lines: [
          {
            amountCents: t.amount_cents,
            scope: "personal",
            categoryId: transfer,
            projectId: null,
            serviceId: null,
          },
        ],
      });
    }
    expect(listSubscriptions(ctx.db)).toEqual([]);
    expect(listAlerts(ctx.db, "all")).toEqual([]);
    expect(count(ctx.db, "SELECT COUNT(*) AS n FROM subscription_charges")).toBe(0);
    expect(
      dashboard(ctx.db, { scope: "combined", from: "2026-01", to: "2026-03" })
        .subscriptionMonthlyCents,
    ).toBe(0);
    // History and originals are untouched by the derived-data rebuild.
    expect(count(ctx.db, "SELECT COUNT(*) AS n FROM classification_events")).toBe(6);
    expect(count(ctx.db, "SELECT COUNT(*) AS n FROM transactions")).toBe(3);
  });

  test("a rule that turns the merchant into income also drops it, and dismissals survive unrelated reruns", () => {
    const { ctx } = crankreelCtx();
    ctx.db.run("UPDATE alerts SET dismissed_at = 'kept' WHERE kind = 'price_increase'");
    importStatement(ctx, {
      accountId: idOf(ctx.db, "accounts", "reedsluice-checking"),
      sourceName: "x.csv",
      csv: csv([["2026-03-10", "UNRELATED", "-1.00"]]),
    });
    expect(listAlerts(ctx.db, "dismissed").map((a) => a.kind)).toEqual(["price_increase"]);
    const { ruleId } = createRule(ctx, {
      merchantKey: "CRANKREEL",
      accountId: null,
      scope: "personal",
      categoryId: idOf(ctx.db, "categories", "interest"),
      projectId: null,
      serviceId: null,
    });
    expect(listSubscriptions(ctx.db)).toEqual([]);
    updateRule(ctx, ruleId, { enabled: false });
    expect(listSubscriptions(ctx.db).length).toBe(1);
  });
});

describe("renewal and cancellation alerts do not collide", () => {
  test("an annual renewal charged after a backdated cancellation raises the cancellation alert", () => {
    const ctx = freshCtx();
    importStatement(ctx, {
      accountId: idOf(ctx.db, "accounts", "vellumfield-card"),
      sourceName: "a.csv",
      csv: csv([
        ["2025-11-20", "SHUTTERTIN PHOTOS ANNUAL", "-99.99", "Software", "C1"],
        ["2026-11-20", "SHUTTERTIN PHOTOS ANNUAL", "-99.99", "Software", "C2"],
      ]),
    });
    expect(listAlerts(ctx.db, "all").map((a) => a.title)).toEqual([
      "Annual renewal: Shuttertin Photos Annual",
    ]);
    ctx.db.run("UPDATE alerts SET dismissed_at = 'seen'");
    const sub = listSubscriptions(ctx.db)[0];
    if (!sub) throw new Error("no subscription");
    expect(
      setSubscriptionStatus(ctx, sub.id, { status: "cancelled", cancelledOn: "2026-06-01" })
        .alertsCreated,
    ).toBe(1);
    const open = listAlerts(ctx.db, "open");
    expect(open.map((a) => [a.kind, a.title])).toEqual([
      ["unexpected_renewal", "Charged after cancelling: Shuttertin Photos Annual"],
    ]);
    // Dismissing it sticks across later detection runs (no key churn).
    ctx.db.run("UPDATE alerts SET dismissed_at = 'handled'");
    importStatement(ctx, {
      accountId: idOf(ctx.db, "accounts", "reedsluice-checking"),
      sourceName: "x.csv",
      csv: csv([["2026-12-01", "UNRELATED", "-1.00"]]),
    });
    expect(listAlerts(ctx.db, "all").map((a) => [a.title, a.dismissedAt])).toEqual([
      ["Charged after cancelling: Shuttertin Photos Annual", "handled"],
    ]);
    setSubscriptionStatus(ctx, sub.id, { status: "active" });
    expect(listAlerts(ctx.db, "all").map((a) => a.title)).toEqual([
      "Annual renewal: Shuttertin Photos Annual",
    ]);
  });
});

describe("mixed subscriptions are split by their latest charge, to the cent", () => {
  test("shares add up and the dashboard matches the subscriptions list", () => {
    const { ctx, ids, version } = crankreelCtx();
    const last = ids[2];
    if (!last) throw new Error("no charge");
    const ent = idOf(ctx.db, "categories", "entertainment");
    setManualClassification(ctx, last.id, {
      expectedVersion: version(last.id),
      lines: [
        {
          amountCents: -1000,
          scope: "personal",
          categoryId: ent,
          projectId: null,
          serviceId: null,
        },
        {
          amountCents: -799,
          scope: "business",
          categoryId: ent,
          projectId: idOf(ctx.db, "projects", "shared-overhead"),
          serviceId: null,
        },
      ],
    });
    const [sub] = listSubscriptions(ctx.db);
    expect(sub?.scope).toBe("mixed");
    expect(sub?.shares).toEqual({
      personal: { amountCents: 1000, monthlyCents: 1000 },
      business: { amountCents: 799, monthlyCents: 799 },
    });
    const range = { from: "2026-01", to: "2026-03" };
    const p = dashboard(ctx.db, { scope: "personal", ...range }).subscriptionMonthlyCents;
    const b = dashboard(ctx.db, { scope: "business", ...range }).subscriptionMonthlyCents;
    const c = dashboard(ctx.db, { scope: "combined", ...range }).subscriptionMonthlyCents;
    expect([p, b, c]).toEqual([1000, 799, 1799]);
  });

  test("annual monthly equivalents split with largest remainder", () => {
    const ctx = freshCtx();
    importStatement(ctx, {
      accountId: idOf(ctx.db, "accounts", "vellumfield-card"),
      sourceName: "a.csv",
      csv: csv([
        ["2025-11-20", "SHUTTERTIN PHOTOS ANNUAL", "-100.01", "Software", "C1"],
        ["2026-11-20", "SHUTTERTIN PHOTOS ANNUAL", "-100.01", "Software", "C2"],
      ]),
    });
    const t =
      ctx.db
        .query<{ id: number }, []>("SELECT id FROM transactions WHERE external_ref = 'C2'")
        .get()?.id ?? 0;
    const sw = idOf(ctx.db, "categories", "software");
    setManualClassification(ctx, t, {
      expectedVersion: 1,
      lines: [
        { amountCents: -5001, scope: "personal", categoryId: sw, projectId: null, serviceId: null },
        {
          amountCents: -5000,
          scope: "business",
          categoryId: sw,
          projectId: idOf(ctx.db, "projects", "shared-overhead"),
          serviceId: null,
        },
      ],
    });
    const [sub] = listSubscriptions(ctx.db);
    expect(sub?.monthlyEquivalentCents).toBe(833);
    expect(
      (sub?.shares.personal.monthlyCents ?? 0) + (sub?.shares.business.monthlyCents ?? 0),
    ).toBe(833);
  });
});

describe("archived projects on existing charges", () => {
  test("an edit may keep a charge's archived project; new assignments are refused", async () => {
    const ctx = seededCtx();
    const { call } = testApp(ctx);
    const auth = await login(call);
    const pippinkiln = idOf(ctx.db, "projects", "pippinkiln-cms");
    const kilnrack =
      ctx.db
        .query<{ id: number }, [number]>(
          "SELECT DISTINCT transaction_id AS id FROM allocations WHERE project_id = ?1 ORDER BY transaction_id DESC LIMIT 1",
        )
        .get(pippinkiln)?.id ?? 0;
    updateProject(ctx, pippinkiln, { active: false });
    const detail = (await (
      await call(`/api/transactions/${kilnrack}`, { headers: { cookie: auth.cookie } })
    ).json()) as TransactionDetail;
    const lines = detail.lines.map(({ lineNo: _n, ...l }) => ({
      ...l,
      note: l.projectId === pippinkiln ? "still pippinkiln" : l.note,
    }));
    const keep = await call(
      `/api/transactions/${kilnrack}/classification`,
      mutation(auth, "PUT", { expectedVersion: detail.version, lines }),
    );
    expect(keep.status).toBe(200);
    const other = ctx.db
      .query<{ id: number; amount_cents: number; version: number }, []>(
        "SELECT t.id, t.amount_cents, c.version FROM transactions t JOIN classifications c ON c.transaction_id = t.id WHERE t.description = 'TURNTABLEWEIR EDGE' LIMIT 1",
      )
      .get();
    if (!other) throw new Error("no txn");
    const assign = await call(
      `/api/transactions/${other.id}/classification`,
      mutation(auth, "PUT", {
        expectedVersion: other.version,
        lines: [
          {
            amountCents: other.amount_cents,
            scope: "business",
            categoryId: idOf(ctx.db, "categories", "cloud"),
            projectId: pippinkiln,
            serviceId: null,
          },
        ],
      }),
    );
    expect(assign.status).toBe(400);
  });

  test("a rule can be created to the same targets after its project is restored", () => {
    const ctx = freshCtx();
    const p = createProject(ctx, { name: "Temp", color: "#000000" });
    updateProject(ctx, p.id, { active: false });
    expect(() =>
      createRule(ctx, {
        merchantKey: "X",
        accountId: null,
        scope: "business",
        categoryId: idOf(ctx.db, "categories", "software"),
        projectId: p.id,
        serviceId: null,
      }),
    ).toThrow();
    updateProject(ctx, p.id, { active: true });
    expect(
      createRule(ctx, {
        merchantKey: "X",
        accountId: null,
        scope: "business",
        categoryId: idOf(ctx.db, "categories", "software"),
        projectId: p.id,
        serviceId: null,
      }).ruleId,
    ).toBeGreaterThan(0);
  });
});

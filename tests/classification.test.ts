import { describe, expect, test } from "bun:test";
import {
  createRule,
  currentSnapshot,
  getHistory,
  revertToAutomatic,
  setManualClassification,
  updateAccountDefaults,
  updateRule,
} from "../src/server/domain/classification.ts";
import { AppError } from "../src/server/domain/errors.ts";
import { importStatement } from "../src/server/domain/ingest.ts";
import { updateProject } from "../src/server/domain/projects.ts";
import { count, csv, freshCtx, idOf } from "./helpers.ts";

function setup() {
  const ctx = freshCtx();
  const { db } = ctx;
  const ids = {
    card: idOf(db, "accounts", "vellumfield-card"),
    checking: idOf(db, "accounts", "reedsluice-checking"),
    software: idOf(db, "categories", "software"),
    cloud: idOf(db, "categories", "cloud"),
    dining: idOf(db, "categories", "dining"),
    overhead: idOf(db, "projects", "shared-overhead"),
    finchpin: idOf(db, "projects", "finchpin-api"),
    kilnrack: idOf(db, "services", "kilnrack-compute"),
  };
  importStatement(ctx, {
    accountId: ids.card,
    sourceName: "card.csv",
    csv: csv([
      ["2026-10-01", "KILNRACK COMPUTE*INV-1", "-300.00", "Cloud Services", "A1"],
      ["2026-11-01", "KILNRACK COMPUTE*INV-2", "-310.00", "Cloud Services", "A2"],
      ["2026-11-05", "MARROWTIN BISTRO", "-80.00", "Restaurants", "A3"],
    ]),
  });
  importStatement(ctx, {
    accountId: ids.checking,
    sourceName: "checking.csv",
    csv: csv([["2026-11-03", "KILNRACK COMPUTE*INV-3", "-5.00", "Cloud Services"]]),
  });
  const txn = (desc: string, accountId = ids.card): number =>
    db
      .query<{ id: number }, [string, number]>(
        "SELECT id FROM transactions WHERE description = ?1 AND account_id = ?2",
      )
      .get(desc, accountId)?.id ?? 0;
  const version = (id: number): number =>
    db
      .query<{ version: number }, [number]>(
        "SELECT version FROM classifications WHERE transaction_id = ?1",
      )
      .get(id)?.version ?? 0;
  return { ctx, db, ids, txn, version };
}

const sumMatches = (db: ReturnType<typeof freshCtx>["db"]): number =>
  count(
    db,
    `SELECT COUNT(*) AS n FROM transactions t
     WHERE t.amount_cents <> (SELECT COALESCE(SUM(a.amount_cents), 0) FROM allocations a WHERE a.transaction_id = t.id)`,
  );

describe("precedence: split > override > rule > account default", () => {
  test("imports start on the account default with the bank category hint", () => {
    const { db, ids, txn } = setup();
    const snap = currentSnapshot(db, txn("MARROWTIN BISTRO"));
    expect(snap?.source).toBe("default");
    expect(snap?.lines).toEqual([
      {
        amountCents: -8000,
        scope: "personal",
        categoryId: ids.dining,
        projectId: null,
        serviceId: null,
        note: null,
      },
    ]);
  });

  test("an explicit rule beats the default; an account-specific rule beats a global one", () => {
    const { ctx, db, ids, txn } = setup();
    createRule(ctx, {
      merchantKey: "KILNRACK COMPUTE",
      accountId: null,
      scope: "business",
      categoryId: ids.cloud,
      projectId: ids.overhead,
      serviceId: ids.kilnrack,
    });
    expect(currentSnapshot(db, txn("KILNRACK COMPUTE*INV-3", ids.checking))?.source).toBe("rule");
    createRule(ctx, {
      merchantKey: "KILNRACK COMPUTE",
      accountId: ids.card,
      scope: "business",
      categoryId: ids.cloud,
      projectId: ids.finchpin,
      serviceId: ids.kilnrack,
    });
    expect(currentSnapshot(db, txn("KILNRACK COMPUTE*INV-1"))?.lines[0]?.projectId).toBe(
      ids.finchpin,
    );
    expect(
      currentSnapshot(db, txn("KILNRACK COMPUTE*INV-3", ids.checking))?.lines[0]?.projectId,
    ).toBe(ids.overhead);
  });

  test("a manual edit beats rules, and later rule changes never touch it", () => {
    const { ctx, db, ids, txn, version } = setup();
    const id = txn("KILNRACK COMPUTE*INV-1");
    setManualClassification(ctx, id, {
      expectedVersion: version(id),
      lines: [
        {
          amountCents: -30000,
          scope: "personal",
          categoryId: ids.software,
          projectId: null,
          serviceId: null,
        },
      ],
    });
    const { ruleId } = createRule(ctx, {
      merchantKey: "KILNRACK COMPUTE",
      accountId: null,
      scope: "business",
      categoryId: ids.cloud,
      projectId: ids.overhead,
      serviceId: ids.kilnrack,
    });
    updateRule(ctx, ruleId, { projectId: ids.finchpin });
    updateRule(ctx, ruleId, { enabled: false });
    updateAccountDefaults(ctx, ids.card, {
      defaultScope: "business",
      defaultProjectId: ids.overhead,
    });
    const snap = currentSnapshot(db, id);
    expect(snap?.source).toBe("override");
    expect(snap?.lines[0]?.scope).toBe("personal");
  });

  test("revert returns a manual charge to the rule, else the default", () => {
    const { ctx, db, ids, txn, version } = setup();
    const id = txn("KILNRACK COMPUTE*INV-2");
    createRule(ctx, {
      merchantKey: "KILNRACK COMPUTE",
      accountId: null,
      scope: "business",
      categoryId: ids.cloud,
      projectId: ids.overhead,
      serviceId: ids.kilnrack,
    });
    setManualClassification(ctx, id, {
      expectedVersion: version(id),
      lines: [
        {
          amountCents: -10000,
          scope: "personal",
          categoryId: ids.software,
          projectId: null,
          serviceId: null,
        },
        {
          amountCents: -21000,
          scope: "business",
          categoryId: ids.cloud,
          projectId: ids.finchpin,
          serviceId: ids.kilnrack,
        },
      ],
    });
    expect(currentSnapshot(db, id)?.source).toBe("split");
    revertToAutomatic(ctx, id, version(id), "back to rule");
    expect(currentSnapshot(db, id)?.source).toBe("rule");
    expect(() => revertToAutomatic(ctx, id, version(id))).toThrow(AppError);
  });

  test("account default changes reclassify only default-sourced charges", () => {
    const { ctx, db, ids, txn } = setup();
    const res = updateAccountDefaults(ctx, ids.card, {
      defaultScope: "business",
      defaultProjectId: ids.overhead,
    });
    expect(res.reclassified).toBe(3);
    expect(currentSnapshot(db, txn("MARROWTIN BISTRO"))?.lines[0]).toMatchObject({
      scope: "business",
      projectId: ids.overhead,
    });
  });
});

describe("splits", () => {
  test("lines must add up to the charge exactly; a bad split changes nothing", () => {
    const { ctx, db, ids, txn, version } = setup();
    const id = txn("MARROWTIN BISTRO");
    const before = currentSnapshot(db, id);
    expect(() =>
      setManualClassification(ctx, id, {
        expectedVersion: version(id),
        lines: [
          {
            amountCents: -4000,
            scope: "personal",
            categoryId: ids.dining,
            projectId: null,
            serviceId: null,
          },
          {
            amountCents: -3999,
            scope: "business",
            categoryId: ids.dining,
            projectId: ids.overhead,
            serviceId: null,
          },
        ],
      }),
    ).toThrow(AppError);
    expect(currentSnapshot(db, id)).toEqual(before);
    expect(sumMatches(db)).toBe(0);
  });

  test("valid splits keep every charge balanced", () => {
    const { ctx, db, ids, txn, version } = setup();
    const id = txn("MARROWTIN BISTRO");
    setManualClassification(ctx, id, {
      expectedVersion: version(id),
      lines: [
        {
          amountCents: -4000,
          scope: "personal",
          categoryId: ids.dining,
          projectId: null,
          serviceId: null,
        },
        {
          amountCents: -4000,
          scope: "business",
          categoryId: ids.dining,
          projectId: ids.overhead,
          serviceId: null,
          note: "client",
        },
      ],
    });
    expect(count(db, "SELECT COUNT(*) AS n FROM allocations WHERE transaction_id = ?1", id)).toBe(
      2,
    );
    expect(sumMatches(db)).toBe(0);
  });

  test("rejects wrong signs, zero lines, projects on personal lines and archived projects", () => {
    const { ctx, ids, txn, version } = setup();
    const id = txn("MARROWTIN BISTRO");
    const attempt = (lines: Parameters<typeof setManualClassification>[2]["lines"]) => () =>
      setManualClassification(ctx, id, { expectedVersion: version(id), lines });
    expect(
      attempt([
        {
          amountCents: 8000,
          scope: "personal",
          categoryId: ids.dining,
          projectId: null,
          serviceId: null,
        },
      ]),
    ).toThrow(AppError);
    expect(
      attempt([
        {
          amountCents: -8000,
          scope: "personal",
          categoryId: ids.dining,
          projectId: null,
          serviceId: null,
        },
        {
          amountCents: 0,
          scope: "personal",
          categoryId: ids.dining,
          projectId: null,
          serviceId: null,
        },
      ]),
    ).toThrow(AppError);
    expect(
      attempt([
        {
          amountCents: -8000,
          scope: "personal",
          categoryId: ids.dining,
          projectId: ids.finchpin,
          serviceId: null,
        },
      ]),
    ).toThrow(AppError);
    updateProject(ctx, ids.finchpin, { active: false });
    let details: readonly string[] = [];
    try {
      attempt([
        {
          amountCents: -8000,
          scope: "business",
          categoryId: ids.dining,
          projectId: ids.finchpin,
          serviceId: null,
        },
      ])();
    } catch (e) {
      details = e instanceof AppError ? (e.details ?? []) : [];
    }
    expect(details.join(" ")).toContain("archived");
  });

  test("stale versions are refused", () => {
    const { ctx, ids, txn, version } = setup();
    const id = txn("MARROWTIN BISTRO");
    const v = version(id);
    const lines = [
      {
        amountCents: -8000,
        scope: "personal" as const,
        categoryId: ids.software,
        projectId: null,
        serviceId: null,
      },
    ];
    setManualClassification(ctx, id, { expectedVersion: v, lines });
    let status = 0;
    try {
      setManualClassification(ctx, id, { expectedVersion: v, lines });
    } catch (e) {
      status = e instanceof AppError ? e.status : -1;
    }
    expect(status).toBe(409);
  });
});

describe("remembered rules are explicit", () => {
  test("editing a charge creates no rule unless asked", () => {
    const { ctx, db, ids, txn, version } = setup();
    const id = txn("KILNRACK COMPUTE*INV-1");
    setManualClassification(ctx, id, {
      expectedVersion: version(id),
      lines: [
        {
          amountCents: -30000,
          scope: "business",
          categoryId: ids.cloud,
          projectId: ids.finchpin,
          serviceId: ids.kilnrack,
        },
      ],
    });
    expect(count(db, "SELECT COUNT(*) AS n FROM rules")).toBe(0);
    expect(currentSnapshot(db, txn("KILNRACK COMPUTE*INV-2"))?.source).toBe("default");
  });

  test("remember-for-this-account applies to the merchant's other automatic charges on that account only", () => {
    const { ctx, db, ids, txn, version } = setup();
    const id = txn("KILNRACK COMPUTE*INV-1");
    const res = setManualClassification(ctx, id, {
      expectedVersion: version(id),
      lines: [
        {
          amountCents: -30000,
          scope: "business",
          categoryId: ids.cloud,
          projectId: ids.finchpin,
          serviceId: ids.kilnrack,
        },
      ],
      rememberRule: { accountOnly: true },
    });
    expect(res.ruleId).not.toBeNull();
    expect(res.reclassified).toBe(1);
    expect(currentSnapshot(db, txn("KILNRACK COMPUTE*INV-2"))?.source).toBe("rule");
    expect(currentSnapshot(db, txn("KILNRACK COMPUTE*INV-3", ids.checking))?.source).toBe(
      "default",
    );
    expect(currentSnapshot(db, id)?.source).toBe("override");
  });

  test("a split cannot be remembered as a rule", () => {
    const { ctx, ids, txn, version } = setup();
    const id = txn("MARROWTIN BISTRO");
    expect(() =>
      setManualClassification(ctx, id, {
        expectedVersion: version(id),
        lines: [
          {
            amountCents: -4000,
            scope: "personal",
            categoryId: ids.dining,
            projectId: null,
            serviceId: null,
          },
          {
            amountCents: -4000,
            scope: "business",
            categoryId: ids.dining,
            projectId: ids.overhead,
            serviceId: null,
          },
        ],
        rememberRule: { accountOnly: false },
      }),
    ).toThrow(/split/);
  });
});

describe("correction history", () => {
  test("every change appends an event with before and after; the original never changes", () => {
    const { ctx, db, ids, txn, version } = setup();
    const id = txn("MARROWTIN BISTRO");
    const original = db
      .query<{ original_json: string; amount_cents: number }, [number]>(
        "SELECT original_json, amount_cents FROM transactions WHERE id = ?1",
      )
      .get(id);
    setManualClassification(ctx, id, {
      expectedVersion: version(id),
      lines: [
        {
          amountCents: -8000,
          scope: "business",
          categoryId: ids.dining,
          projectId: ids.overhead,
          serviceId: null,
        },
      ],
      reason: "client lunch",
    });
    revertToAutomatic(ctx, id, version(id), "oops");
    const history = getHistory(db, id);
    expect(history.map((h) => [h.actor, h.action])).toEqual([
      ["import", "initial"],
      ["user", "override"],
      ["user", "revert"],
    ]);
    expect(history[1]?.reason).toBe("client lunch");
    expect(history[1]?.before?.source).toBe("default");
    expect(history[1]?.after.lines[0]?.scope).toBe("business");
    expect(history[2]?.after.source).toBe("default");
    expect(
      db
        .query<{ original_json: string; amount_cents: number }, [number]>(
          "SELECT original_json, amount_cents FROM transactions WHERE id = ?1",
        )
        .get(id),
    ).toEqual(original);
  });

  test("a no-op rule re-application writes no history", () => {
    const { ctx, db, ids } = setup();
    const { ruleId } = createRule(ctx, {
      merchantKey: "MARROWTIN BISTRO",
      accountId: null,
      scope: "personal",
      categoryId: ids.dining,
      projectId: null,
      serviceId: null,
    });
    const events = count(db, "SELECT COUNT(*) AS n FROM classification_events");
    updateRule(ctx, ruleId, { categoryId: ids.dining });
    expect(count(db, "SELECT COUNT(*) AS n FROM classification_events")).toBe(events);
  });
});

import type { Db } from "../../shared/db.ts";
import { allocateLargestRemainder } from "../../shared/money.ts";
import { resetSchema } from "../db/ddl.ts";
import { setManualClassification, upsertRule } from "../domain/classification.ts";
import { type Ctx, fixedClock } from "../domain/context.ts";
import { monthEnd, monthsInRange } from "../domain/dates.ts";
import { importStatement } from "../domain/ingest.ts";
import { setSubscriptionStatus } from "../domain/subscriptions.ts";
import { generateStatements, statementCsv } from "./generate.ts";
import {
  ACCOUNTS,
  CATEGORIES,
  DEMO_END_DATE,
  DEMO_START_MONTH,
  OVERHEAD,
  PROJECTS,
  SEED_RULES,
  SERVICES,
} from "./reference-data.ts";

function idOf(
  db: Db,
  table: "projects" | "services" | "categories" | "accounts",
  slug: string,
): number {
  const row = db
    .query<{ id: number }, [string]>(`SELECT id FROM ${table} WHERE slug = ?1`)
    .get(slug);
  if (!row) throw new Error(`${table}.${slug} missing`);
  return row.id;
}

export function seedReferenceData(db: Db): void {
  db.transaction(() => {
    const cat = db.query("INSERT INTO categories (slug, name, kind) VALUES (?1, ?2, ?3)");
    for (const c of CATEGORIES) cat.run(c.slug, c.name, c.kind);
    const proj = db.query(
      "INSERT INTO projects (slug, name, color, is_overhead, active, sort_order) VALUES (?1, ?2, ?3, ?4, 1, ?5)",
    );
    proj.run(OVERHEAD.slug, OVERHEAD.name, OVERHEAD.color, 1, 0);
    PROJECTS.forEach((p, i) => {
      proj.run(p.slug, p.name, p.color, 0, i + 1);
    });
    const svc = db.query("INSERT INTO services (slug, name, kind) VALUES (?1, ?2, ?3)");
    for (const s of SERVICES) svc.run(s.slug, s.name, s.kind);
    const overheadId = idOf(db, "projects", OVERHEAD.slug);
    const acct = db.query(
      "INSERT INTO accounts (slug, name, institution, kind, last4, default_scope, default_project_id) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
    );
    for (const a of ACCOUNTS) {
      acct.run(
        a.slug,
        a.name,
        a.institution,
        a.kind,
        a.last4,
        a.defaultScope,
        a.defaultScope === "business" ? overheadId : null,
      );
    }
  }).immediate();
}

function txnId(db: Db, account: string, descriptionLike: string, month: string): number[] {
  return db
    .query<{ id: number }, [number, string, string, string]>(
      `SELECT id FROM transactions WHERE account_id = ?1 AND description LIKE ?2
         AND posted_on BETWEEN ?3 AND ?4 ORDER BY posted_on, id`,
    )
    .all(idOf(db, "accounts", account), descriptionLike, `${month}-01`, monthEnd(month))
    .map((r) => r.id);
}

function version(db: Db, id: number): number {
  return (
    db
      .query<{ version: number }, [number]>(
        "SELECT version FROM classifications WHERE transaction_id = ?1",
      )
      .get(id)?.version ?? 1
  );
}

function amount(db: Db, id: number): number {
  return (
    db
      .query<{ amount_cents: number }, [number]>(
        "SELECT amount_cents FROM transactions WHERE id = ?1",
      )
      .get(id)?.amount_cents ?? 0
  );
}

/**
 * Seeds the full synthetic demo through the same code paths the app uses:
 * monthly statement imports (with overlapping exports), remembered rules,
 * manual overrides and splits, and a cancelled subscription.
 */
export function seedDemo(db: Db): { transactions: number; alerts: number } {
  return db.transaction(() => seedSynthetic(db)).immediate();
}

export function resetDemo(db: Db): { transactions: number; alerts: number } {
  return db
    .transaction(() => {
      resetSchema(db);
      return seedSynthetic(db);
    })
    .immediate();
}

function seedSynthetic(db: Db): { transactions: number; alerts: number } {
  seedReferenceData(db);
  const setup: Ctx = { db, now: fixedClock("2025-10-31T09:00:00.000Z") };
  for (const r of SEED_RULES) {
    upsertRule(setup, {
      merchantKey: r.merchant,
      accountId: r.account ? idOf(db, "accounts", r.account) : null,
      scope: r.scope,
      categoryId: idOf(db, "categories", r.category),
      projectId: r.project ? idOf(db, "projects", r.project) : null,
      serviceId: r.service ? idOf(db, "services", r.service) : null,
      origin: "demo-seed",
      createdFromTransactionId: null,
    });
  }

  const statements = generateStatements();
  const months = monthsInRange(DEMO_START_MONTH, DEMO_END_DATE.slice(0, 7));
  for (const m of months) {
    const closing = m === DEMO_END_DATE.slice(0, 7) ? DEMO_END_DATE : monthEnd(m);
    const ctx: Ctx = { db, now: fixedClock(`${closing}T09:00:00.000Z`) };
    for (const a of ACCOUNTS) {
      const withRef = a.kind !== "checking";
      importStatement(ctx, {
        accountId: idOf(db, "accounts", a.slug),
        sourceName: `${a.slug}-${m}.csv`,
        csv: statementCsv(statements, a.slug, m, withRef),
      });
    }
  }

  const user: Ctx = { db, now: fixedClock(`${DEMO_END_DATE}T15:30:00.000Z`) };
  const project = (slug: string): number => idOf(db, "projects", slug);
  const category = (slug: string): number => idOf(db, "categories", slug);
  const service = (slug: string): number => idOf(db, "services", slug);

  // Personal-card Joinerbench Git charges are really business: override one and remember it.
  const git = txnId(db, "vellumfield-card", "JOINERBENCH GIT%", "2026-12")[0];
  if (git !== undefined) {
    setManualClassification(user, git, {
      expectedVersion: version(db, git),
      lines: [
        {
          amountCents: amount(db, git),
          scope: "business",
          categoryId: category("software"),
          projectId: project("shared-overhead"),
          serviceId: service("joinerbench-git"),
        },
      ],
      reason: "Paid for the workshop's repos on the personal card",
      rememberRule: { accountOnly: true },
    });
  }

  // Split the last six Kilnrack Compute invoices across the projects running on it.
  const computeWeights: [string, number][] = [
    ["finchpin-api", 34],
    ["burdockpin-mobile", 22],
    ["sluiceweir-pipeline", 18],
    ["quireleaf-docs", 8],
    ["pippinkiln-cms", 12],
    ["shared-overhead", 6],
  ];
  for (const m of months.slice(-6)) {
    for (const id of txnId(db, "workshop-card", "KILNRACK COMPUTE%", m)) {
      const parts = allocateLargestRemainder(
        amount(db, id),
        computeWeights.map(([, w]) => w),
      );
      setManualClassification(user, id, {
        expectedVersion: version(db, id),
        lines: computeWeights.map(([slug], i) => ({
          amountCents: parts[i] ?? 0,
          scope: "business" as const,
          categoryId: category("cloud"),
          projectId: project(slug),
          serviceId: service("kilnrack-compute"),
        })),
        reason: "Monthly compute split by instance hours",
      });
    }
  }

  // Contractor invoices split between two client projects.
  for (const m of ["2026-09", "2026-11"]) {
    for (const id of txnId(db, "workshop-checking", "BURINPRESS%", m)) {
      const parts = allocateLargestRemainder(amount(db, id), [60, 40]);
      setManualClassification(user, id, {
        expectedVersion: version(db, id),
        lines: [
          {
            amountCents: parts[0] ?? 0,
            scope: "business",
            categoryId: category("contractors"),
            projectId: project("taperpin-web"),
            serviceId: null,
          },
          {
            amountCents: parts[1] ?? 0,
            scope: "business",
            categoryId: category("contractors"),
            projectId: project("pippinkiln-cms"),
            serviceId: null,
          },
        ],
        reason: "Design work for two projects",
      });
    }
  }

  // A conference flight on the personal card is a business expense.
  const flight = txnId(db, "vellumfield-card", "GALEWEIR AIRWAYS%", "2026-08")[0];
  if (flight !== undefined) {
    setManualClassification(user, flight, {
      expectedVersion: version(db, flight),
      lines: [
        {
          amountCents: amount(db, flight),
          scope: "business",
          categoryId: category("travel"),
          projectId: project("shared-overhead"),
          serviceId: null,
          note: "Conference travel",
        },
      ],
      reason: "Conference trip",
    });
  }

  // A dinner that was half a client meeting.
  const dinner = txnId(db, "vellumfield-card", "MARROWTIN BISTRO%", "2026-11")[0];
  if (dinner !== undefined) {
    const parts = allocateLargestRemainder(amount(db, dinner), [1, 1]);
    setManualClassification(user, dinner, {
      expectedVersion: version(db, dinner),
      lines: [
        {
          amountCents: parts[0] ?? 0,
          scope: "personal",
          categoryId: category("dining"),
          projectId: null,
          serviceId: null,
        },
        {
          amountCents: parts[1] ?? 0,
          scope: "business",
          categoryId: category("dining"),
          projectId: project("shared-overhead"),
          serviceId: null,
          note: "Client meeting",
        },
      ],
      reason: "Half was a client meeting",
    });
  }

  // The demo user cancelled the gym in September, but it kept charging.
  const gym = db
    .query<{ id: number }, [string]>("SELECT id FROM subscriptions WHERE merchant_key = ?1")
    .get("PLINTHLIFT FITNESS");
  if (gym) setSubscriptionStatus(user, gym.id, { status: "cancelled", cancelledOn: "2026-09-15" });

  // Alerts older than mid-October count as already reviewed.
  db.query(
    "UPDATE alerts SET dismissed_at = ?1 WHERE occurred_on < '2026-10-15' AND dismissed_at IS NULL",
  ).run(`${DEMO_END_DATE}T15:31:00.000Z`);

  const transactions =
    db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM transactions").get()?.n ?? 0;
  const alerts =
    db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM alerts WHERE active = 1").get()?.n ?? 0;
  return { transactions, alerts };
}

export function isEmpty(db: Db): boolean {
  return (db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM accounts").get()?.n ?? 0) === 0;
}

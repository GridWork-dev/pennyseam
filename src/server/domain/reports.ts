import { APP } from "../../shared/brand.ts";
import type { Db } from "../../shared/db.ts";
import { allocateLargestRemainder } from "../../shared/money.ts";
import type {
  ClassificationSource,
  DashboardResponse,
  DevSpendResponse,
  DevSpendSummary,
  MonthPoint,
  ScopeFilter,
  TransactionDetail,
  TransactionList,
  TransactionSummary,
} from "../../shared/types.ts";
import {
  findMatchingRule,
  getClassification,
  getHistory,
  getLines,
  getTxn,
} from "./classification.ts";
import { monthEnd, monthStart, monthsInRange } from "./dates.ts";
import { notFound } from "./errors.ts";
import { merchantLabel } from "./merchant.ts";
import { listProjects, mapRule } from "./reference.ts";
import { listSubscriptions } from "./subscriptions.ts";

/**
 * Reporting rules:
 * - Every figure sums allocation lines, and each charge's lines sum to the
 *   charge, so a charge is counted exactly once and combined = personal + business.
 * - Transfer categories (card payments, moves between own accounts, owner
 *   draws) are excluded from spend and income.
 * - Spend = −(expense lines); a refund (positive expense line) reduces spend.
 */

export function dataRange(db: Db): { from: string; to: string } | null {
  const row = db
    .query<{ lo: string | null; hi: string | null }, []>(
      "SELECT MIN(posted_on) AS lo, MAX(posted_on) AS hi FROM transactions",
    )
    .get();
  return row?.lo && row.hi ? { from: row.lo, to: row.hi } : null;
}

function scopeClause(scope: ScopeFilter, alias = "a"): string {
  return scope === "combined"
    ? "1 = 1"
    : `${alias}.scope = '${scope === "personal" ? "personal" : "business"}'`;
}

export function dashboard(
  db: Db,
  input: { scope: ScopeFilter; from: string; to: string },
): DashboardResponse {
  const { scope } = input;
  const fromDate = monthStart(input.from);
  const toDate = monthEnd(input.to);
  const sc = scopeClause(scope);

  const totals = db
    .query<
      {
        spend: number | null;
        income: number | null;
        transfer_in: number | null;
        transfer_out: number | null;
        n: number;
      },
      [string, string]
    >(
      `SELECT
         -SUM(CASE WHEN c.kind = 'expense' THEN a.amount_cents ELSE 0 END) AS spend,
         SUM(CASE WHEN c.kind = 'income' THEN a.amount_cents ELSE 0 END) AS income,
         SUM(CASE WHEN c.kind = 'transfer' AND a.amount_cents > 0 THEN a.amount_cents ELSE 0 END) AS transfer_in,
         SUM(CASE WHEN c.kind = 'transfer' AND a.amount_cents < 0 THEN -a.amount_cents ELSE 0 END) AS transfer_out,
         COUNT(DISTINCT t.id) AS n
       FROM allocations a
       JOIN transactions t ON t.id = a.transaction_id
       JOIN categories c ON c.id = a.category_id
       WHERE t.posted_on BETWEEN ?1 AND ?2 AND ${sc}`,
    )
    .get(fromDate, toDate);

  const monthRows = db
    .query<{ month: string; scope: string; spend: number; income: number }, [string, string]>(
      `SELECT substr(t.posted_on, 1, 7) AS month, a.scope AS scope,
         -SUM(CASE WHEN c.kind = 'expense' THEN a.amount_cents ELSE 0 END) AS spend,
         SUM(CASE WHEN c.kind = 'income' THEN a.amount_cents ELSE 0 END) AS income
       FROM allocations a
       JOIN transactions t ON t.id = a.transaction_id
       JOIN categories c ON c.id = a.category_id
       WHERE t.posted_on BETWEEN ?1 AND ?2 AND ${sc}
       GROUP BY month, a.scope`,
    )
    .all(fromDate, toDate);
  const months: MonthPoint[] = monthsInRange(input.from, input.to).map((m) => {
    const rows = monthRows.filter((r) => r.month === m);
    return {
      month: m,
      personalSpendCents: rows.find((r) => r.scope === "personal")?.spend ?? 0,
      businessSpendCents: rows.find((r) => r.scope === "business")?.spend ?? 0,
      incomeCents: rows.reduce((acc, r) => acc + r.income, 0),
    };
  });

  const byCategory = db
    .query<{ categoryId: number; name: string; spendCents: number }, [string, string]>(
      `SELECT c.id AS categoryId, c.name AS name, -SUM(a.amount_cents) AS spendCents
       FROM allocations a
       JOIN transactions t ON t.id = a.transaction_id
       JOIN categories c ON c.id = a.category_id
       WHERE t.posted_on BETWEEN ?1 AND ?2 AND c.kind = 'expense' AND ${sc}
       GROUP BY c.id HAVING spendCents <> 0 ORDER BY spendCents DESC`,
    )
    .all(fromDate, toDate);

  const topMerchants = db
    .query<{ merchantKey: string; spendCents: number; count: number }, [string, string]>(
      `SELECT t.merchant_key AS merchantKey, -SUM(a.amount_cents) AS spendCents,
         COUNT(DISTINCT t.id) AS count
       FROM allocations a
       JOIN transactions t ON t.id = a.transaction_id
       JOIN categories c ON c.id = a.category_id
       WHERE t.posted_on BETWEEN ?1 AND ?2 AND c.kind = 'expense' AND ${sc}
       GROUP BY t.merchant_key HAVING spendCents > 0 ORDER BY spendCents DESC LIMIT 8`,
    )
    .all(fromDate, toDate)
    .map((m) => ({ ...m, label: merchantLabel(m.merchantKey) }));

  // Same figures as the Subscriptions page: each active (non-lapsed)
  // subscription's cost is split by its latest charge's lines, so
  // combined = personal + business.
  const activeSubs = listSubscriptions(db).filter((s) => s.status === "active" && !s.lapsed);
  const subCost = (s: (typeof activeSubs)[number]): number =>
    scope === "combined" ? s.monthlyEquivalentCents : s.shares[scope].monthlyCents;
  const scopedSubs = activeSubs.filter(
    (s) => scope === "combined" || s.shares[scope].amountCents > 0,
  );

  const openAlerts =
    db
      .query<{ n: number }, []>(
        "SELECT COUNT(*) AS n FROM alerts WHERE active = 1 AND dismissed_at IS NULL",
      )
      .get()?.n ?? 0;
  // Same set the "charges you corrected or split" link opens: manual charges
  // with a line in the selected scope, over all dates.
  const manualCount = listTransactions(db, { scope, source: "manual", limit: 1, offset: 0 }).total;

  const spend = totals?.spend ?? 0;
  const income = totals?.income ?? 0;
  const transfer = Math.max(totals?.transfer_in ?? 0, totals?.transfer_out ?? 0);
  return {
    scope,
    from: input.from,
    to: input.to,
    spendCents: spend,
    incomeCents: income,
    netCents: income - spend,
    transferCents: transfer,
    transactionCount: totals?.n ?? 0,
    months,
    byCategory,
    topMerchants,
    subscriptionMonthlyCents: scopedSubs.reduce((acc, s) => acc + subCost(s), 0),
    activeSubscriptions: scopedSubs.length,
    openAlerts,
    manualCount,
  };
}

export interface TransactionQuery {
  scope: ScopeFilter;
  accountId?: number | undefined;
  categoryId?: number | undefined;
  projectId?: number | undefined;
  serviceId?: number | undefined;
  source?: ClassificationSource | "manual" | undefined;
  merchantKey?: string | undefined;
  q?: string | undefined;
  from?: string | undefined;
  to?: string | undefined;
  limit: number;
  offset: number;
}

export function listTransactions(db: Db, query: TransactionQuery): TransactionList {
  const where: string[] = [];
  const params: (string | number)[] = [];
  const p = (v: string | number): string => {
    params.push(v);
    return `?${params.length}`;
  };
  // Line-level filters apply to one allocation line at a time: a charge matches
  // if one of its lines matches all of them, and amounts count only the
  // matching lines, so a split charge contributes just its matching share.
  const lineWhere: string[] = [];
  if (query.scope !== "combined") lineWhere.push(`a.scope = ${p(query.scope)}`);
  if (query.categoryId !== undefined) lineWhere.push(`a.category_id = ${p(query.categoryId)}`);
  if (query.projectId !== undefined) lineWhere.push(`a.project_id = ${p(query.projectId)}`);
  if (query.serviceId !== undefined) lineWhere.push(`a.service_id = ${p(query.serviceId)}`);
  const lineCond = lineWhere.length > 0 ? lineWhere.join(" AND ") : "1 = 1";
  if (lineWhere.length > 0) {
    where.push(
      `EXISTS (SELECT 1 FROM allocations a WHERE a.transaction_id = t.id AND ${lineCond})`,
    );
  }
  if (query.accountId !== undefined) where.push(`t.account_id = ${p(query.accountId)}`);
  if (query.source === "manual") where.push("c.source IN ('override', 'split')");
  else if (query.source !== undefined) where.push(`c.source = ${p(query.source)}`);
  if (query.from) where.push(`t.posted_on >= ${p(query.from)}`);
  if (query.to) where.push(`t.posted_on <= ${p(query.to)}`);
  if (query.merchantKey) where.push(`t.merchant_key = ${p(query.merchantKey)}`);
  if (query.q) {
    const like = `%${query.q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
    where.push(
      `(t.description LIKE ${p(like)} ESCAPE '\\' OR t.merchant_key LIKE ${p(like)} ESCAPE '\\')`,
    );
  }
  const whereSql = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
  const base = `FROM transactions t JOIN classifications c ON c.transaction_id = t.id ${whereSql}`;
  const matched = `(SELECT SUM(a.amount_cents) FROM allocations a WHERE a.transaction_id = t.id AND ${lineCond})`;
  const agg = db
    .query<{ n: number; s: number | null }, (string | number)[]>(
      `SELECT COUNT(*) AS n, SUM(m) AS s FROM (SELECT t.id, ${matched} AS m ${base})`,
    )
    .all(...params)[0];
  const rows = db
    .query<
      {
        id: number;
        account_id: number;
        posted_on: string;
        amount_cents: number;
        description: string;
        merchant_key: string;
        source: ClassificationSource;
        rule_id: number | null;
        version: number;
        edits: number;
        matched: number;
      },
      (string | number)[]
    >(
      `SELECT t.id, t.account_id, t.posted_on, t.amount_cents, t.description, t.merchant_key,
         c.source, c.rule_id, c.version, ${matched} AS matched,
         (SELECT COUNT(*) FROM classification_events e WHERE e.transaction_id = t.id AND e.actor = 'user') AS edits
       ${base} ORDER BY t.posted_on DESC, t.id DESC LIMIT ${p(query.limit)} OFFSET ${p(query.offset)}`,
    )
    .all(...params);
  const items: TransactionSummary[] = rows.map((r) => ({
    id: r.id,
    accountId: r.account_id,
    postedOn: r.posted_on,
    amountCents: r.amount_cents,
    description: r.description,
    merchantKey: r.merchant_key,
    source: r.source,
    ruleId: r.rule_id,
    version: r.version,
    lines: getLines(db, r.id),
    editCount: r.edits,
    matchedCents: r.matched,
  }));
  return {
    items,
    lineFiltered: lineWhere.length > 0,
    total: agg?.n ?? 0,
    limit: query.limit,
    offset: query.offset,
    sumCents: agg?.s ?? 0,
  };
}

export function transactionDetail(db: Db, id: number): TransactionDetail {
  const txn = getTxn(db, id);
  if (!txn) throw notFound("transaction");
  const cls = getClassification(db, id);
  if (!cls) throw new Error(`transaction ${id} has no classification`);
  const batch = db
    .query<{ id: number; source_name: string; imported_at: string }, [number]>(
      "SELECT id, source_name, imported_at FROM import_batches WHERE id = ?1",
    )
    .get(txn.import_batch_id);
  const rule = findMatchingRule(db, txn);
  const sub = db
    .query<{ subscription_id: number }, [number]>(
      "SELECT subscription_id FROM subscription_charges WHERE transaction_id = ?1",
    )
    .get(id);
  const history = getHistory(db, id);
  return {
    id: txn.id,
    accountId: txn.account_id,
    postedOn: txn.posted_on,
    amountCents: txn.amount_cents,
    description: txn.description,
    merchantKey: txn.merchant_key,
    source: cls.source,
    ruleId: cls.rule_id,
    version: cls.version,
    lines: getLines(db, id),
    editCount: history.filter((h) => h.actor === "user").length,
    matchedCents: txn.amount_cents,
    original: JSON.parse(txn.original_json) as Record<string, string>,
    bankCategory: txn.bank_category,
    externalRef: txn.external_ref,
    importBatch: {
      id: batch?.id ?? txn.import_batch_id,
      sourceName: batch?.source_name ?? "unknown",
      importedAt: batch?.imported_at ?? txn.created_at,
    },
    history,
    matchingRule: rule ? mapRule(rule) : null,
    subscriptionId: sub?.subscription_id ?? null,
  };
}

interface DevLine {
  month: string;
  service_id: number;
  project_id: number;
  cents: number;
}

/**
 * Business dev spend: business-scope expense lines tagged with a service.
 * Personal lines are excluded even when tagged with a dev service.
 */
function devLines(db: Db, fromDate: string, toDate: string): DevLine[] {
  return db
    .query<DevLine, [string, string]>(
      `SELECT substr(t.posted_on, 1, 7) AS month, a.service_id AS service_id,
         a.project_id AS project_id, -SUM(a.amount_cents) AS cents
       FROM allocations a
       JOIN transactions t ON t.id = a.transaction_id
       JOIN categories c ON c.id = a.category_id
       WHERE t.posted_on BETWEEN ?1 AND ?2
         AND a.scope = 'business' AND c.kind = 'expense' AND a.service_id IS NOT NULL
       GROUP BY month, a.service_id, a.project_id`,
    )
    .all(fromDate, toDate);
}

/**
 * Optionally spreads shared-overhead cents across active projects with the
 * largest-remainder method, per (month, service), so totals reconcile exactly.
 */
function spreadOverhead(db: Db, lines: DevLine[]): DevLine[] {
  const projects = listProjects(db);
  const overhead = projects.find((p) => p.isOverhead);
  const targets = projects.filter((p) => p.active && !p.isOverhead);
  if (!overhead || targets.length === 0) return lines;
  const out: DevLine[] = [];
  for (const l of lines) {
    if (l.project_id !== overhead.id) {
      out.push(l);
      continue;
    }
    const parts = allocateLargestRemainder(
      l.cents,
      targets.map(() => 1),
    );
    targets.forEach((t, i) => {
      const cents = parts[i] ?? 0;
      if (cents !== 0) out.push({ ...l, project_id: t.id, cents });
    });
  }
  return out;
}

function sumBy<K>(lines: DevLine[], key: (l: DevLine) => K): Map<K, number> {
  const m = new Map<K, number>();
  for (const l of lines) m.set(key(l), (m.get(key(l)) ?? 0) + l.cents);
  return m;
}

export function devSpend(
  db: Db,
  input: { from: string; to: string; allocateOverhead: boolean },
): DevSpendResponse {
  const fromDate = monthStart(input.from);
  const toDate = monthEnd(input.to);
  const raw = devLines(db, fromDate, toDate);
  const lines = input.allocateOverhead ? spreadOverhead(db, raw) : raw;
  const services = new Map(
    db
      .query<{ id: number; name: string; kind: string }, []>("SELECT id, name, kind FROM services")
      .all()
      .map((s) => [s.id, s]),
  );
  const projects = new Map(listProjects(db).map((p) => [p.id, p]));
  const byServiceMap = sumBy(lines, (l) => l.service_id);
  const byProjectMap = sumBy(lines, (l) => l.project_id);
  const byMonthMap = sumBy(lines, (l) => l.month);
  const matrixMap = sumBy(lines, (l) => `${l.service_id}:${l.project_id}`);
  const excluded = db
    .query<{ cents: number | null }, [string, string]>(
      `SELECT -SUM(a.amount_cents) AS cents FROM allocations a
       JOIN transactions t ON t.id = a.transaction_id
       JOIN categories c ON c.id = a.category_id
       WHERE t.posted_on BETWEEN ?1 AND ?2
         AND a.scope = 'personal' AND c.kind = 'expense' AND a.service_id IS NOT NULL`,
    )
    .get(fromDate, toDate);
  return {
    from: input.from,
    to: input.to,
    allocateOverhead: input.allocateOverhead,
    totalCents: lines.reduce((acc, l) => acc + l.cents, 0),
    byService: [...byServiceMap.entries()]
      .map(([id, cents]) => ({
        serviceId: id,
        name: services.get(id)?.name ?? "Unknown",
        kind: services.get(id)?.kind ?? "other",
        cents,
      }))
      .sort((a, b) => b.cents - a.cents),
    byProject: [...byProjectMap.entries()]
      .map(([id, cents]) => {
        const p = projects.get(id);
        return {
          projectId: id,
          name: p?.name ?? "Unknown",
          color: p?.color ?? "#888888",
          isOverhead: p?.isOverhead ?? false,
          cents,
        };
      })
      .sort((a, b) => b.cents - a.cents),
    byMonth: monthsInRange(input.from, input.to).map((m) => ({
      month: m,
      cents: byMonthMap.get(m) ?? 0,
    })),
    matrix: [...matrixMap.entries()].map(([k, cents]) => {
      const [s, p] = k.split(":").map(Number);
      return { serviceId: s ?? 0, projectId: p ?? 0, cents };
    }),
    excludedPersonalCents: excluded?.cents ?? 0,
  };
}

/**
 * Shareable monthly summary: one month of business dev spend as aggregate cents
 * by service slug and project slug. No transaction ids, merchants, descriptions,
 * notes, accounts or personal lines — the API validates it with a strict
 * schema before it leaves the process.
 */
export function devSpendSummary(db: Db, month: string): DevSpendSummary {
  const lines = devLines(db, monthStart(month), monthEnd(month));
  const services = new Map(
    db
      .query<{ id: number; slug: string }, []>("SELECT id, slug FROM services")
      .all()
      .map((s) => [s.id, s.slug]),
  );
  const projects = new Map(listProjects(db).map((p) => [p.id, p.slug]));
  const byService = sumBy(lines, (l) => l.service_id);
  const byProject = sumBy(lines, (l) => l.project_id);
  return {
    schema: APP.summarySchema,
    demo: true,
    month,
    currency: "USD",
    totalCents: lines.reduce((acc, l) => acc + l.cents, 0),
    byService: [...byService.entries()]
      .map(([id, cents]) => ({ service: services.get(id) ?? "unknown", cents }))
      .sort((a, b) => a.service.localeCompare(b.service)),
    byProject: [...byProject.entries()]
      .map(([id, cents]) => ({ project: projects.get(id) ?? "unknown", cents }))
      .sort((a, b) => a.project.localeCompare(b.project)),
  };
}

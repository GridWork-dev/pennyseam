import type { Db } from "../../shared/db.ts";
import type {
  AllocationLine,
  AllocationSnapshot,
  ClassificationEvent,
  ClassificationSource,
  Scope,
} from "../../shared/types.ts";
import type { Ctx } from "./context.ts";
import { AppError, invalid, notFound } from "./errors.ts";
import {
  getAccount,
  getCategory,
  getCategoryBySlug,
  getProject,
  getRule,
  getService,
  type RuleRow,
} from "./reference.ts";
import { detectSubscriptions } from "./subscriptions.ts";

/**
 * Classification precedence, highest first:
 *   1. split    — a manual per-charge split into several lines
 *   2. override — a manual per-charge single-line edit
 *   3. rule     — an explicit remembered rule (merchant, optionally account-specific)
 *   4. default  — the account's default scope/project plus the bank category hint
 *
 * Manual classifications (1, 2) are never touched by rules or defaults; only an
 * explicit "revert to automatic" returns a charge to 3/4. Every change appends
 * a classification event; the imported original is never modified.
 */

export interface TxnRow {
  id: number;
  account_id: number;
  source_key: string;
  posted_on: string;
  amount_cents: number;
  description: string;
  merchant_key: string;
  bank_category: string | null;
  external_ref: string | null;
  original_json: string;
  import_batch_id: number;
  created_at: string;
}

export interface LineInput {
  amountCents: number;
  scope: Scope;
  categoryId: number;
  projectId: number | null;
  serviceId: number | null;
  note?: string | null | undefined;
}

type SnapshotLine = Omit<AllocationLine, "lineNo">;

/** Statement category hints from the (synthetic) bank export → our category slugs. */
const BANK_CATEGORY_MAP: Record<string, string> = {
  groceries: "groceries",
  restaurants: "dining",
  dining: "dining",
  rent: "housing",
  housing: "housing",
  utilities: "utilities",
  transportation: "transport",
  gas: "transport",
  health: "health",
  shopping: "shopping",
  entertainment: "entertainment",
  travel: "travel",
  software: "software",
  "cloud services": "cloud",
  "professional services": "contractors",
  "office supplies": "office",
  fees: "fees",
  insurance: "insurance",
  payroll: "salary",
  "client payment": "client-income",
  interest: "interest",
  "credit card payment": "card-payment",
  transfer: "internal-transfer",
  "owner draw": "owner-draw",
};

export function getTxn(db: Db, id: number): TxnRow | null {
  return db.query<TxnRow, [number]>("SELECT * FROM transactions WHERE id = ?1").get(id);
}

export function findMatchingRule(db: Db, txn: TxnRow): RuleRow | null {
  return db
    .query<RuleRow, [string, number]>(
      `SELECT * FROM rules
       WHERE enabled = 1 AND merchant_key = ?1 AND (account_id = ?2 OR account_id IS NULL)
       ORDER BY account_id IS NULL, id LIMIT 1`,
    )
    .get(txn.merchant_key, txn.account_id);
}

/** The automatic (non-manual) classification for a charge: rule, else account default. */
export function automaticSnapshot(db: Db, txn: TxnRow): AllocationSnapshot {
  const rule = findMatchingRule(db, txn);
  if (rule) {
    return {
      source: "rule",
      ruleId: rule.id,
      lines: [
        {
          amountCents: txn.amount_cents,
          scope: rule.scope,
          categoryId: rule.category_id,
          projectId: rule.scope === "business" ? rule.project_id : null,
          serviceId: rule.service_id,
          note: null,
        },
      ],
    };
  }
  const account = getAccount(db, txn.account_id);
  if (!account) throw new Error(`account ${txn.account_id} missing`);
  const mapped = BANK_CATEGORY_MAP[(txn.bank_category ?? "").trim().toLowerCase()];
  const slug = mapped ?? (txn.amount_cents > 0 ? "other-income" : "uncategorized");
  const category = getCategoryBySlug(db, slug) ?? getCategoryBySlug(db, "uncategorized");
  if (!category) throw new Error("uncategorized category missing");
  return {
    source: "default",
    ruleId: null,
    lines: [
      {
        amountCents: txn.amount_cents,
        scope: account.defaultScope,
        categoryId: category.id,
        projectId: account.defaultScope === "business" ? account.defaultProjectId : null,
        serviceId: null,
        note: null,
      },
    ],
  };
}

interface AllocationRow {
  line_no: number;
  amount_cents: number;
  scope: Scope;
  category_id: number;
  project_id: number | null;
  service_id: number | null;
  note: string | null;
}

export function getLines(db: Db, txnId: number): AllocationLine[] {
  return db
    .query<AllocationRow, [number]>(
      "SELECT line_no, amount_cents, scope, category_id, project_id, service_id, note FROM allocations WHERE transaction_id = ?1 ORDER BY line_no",
    )
    .all(txnId)
    .map((r) => ({
      lineNo: r.line_no,
      amountCents: r.amount_cents,
      scope: r.scope,
      categoryId: r.category_id,
      projectId: r.project_id,
      serviceId: r.service_id,
      note: r.note,
    }));
}

interface ClassificationRow {
  source: ClassificationSource;
  rule_id: number | null;
  version: number;
}

export function getClassification(db: Db, txnId: number): ClassificationRow | null {
  return db
    .query<ClassificationRow, [number]>(
      "SELECT source, rule_id, version FROM classifications WHERE transaction_id = ?1",
    )
    .get(txnId);
}

export function currentSnapshot(db: Db, txnId: number): AllocationSnapshot | null {
  const c = getClassification(db, txnId);
  if (!c) return null;
  return {
    source: c.source,
    ruleId: c.rule_id,
    lines: getLines(db, txnId).map(({ lineNo: _lineNo, ...rest }) => rest),
  };
}

function sameSnapshot(a: AllocationSnapshot | null, b: AllocationSnapshot): boolean {
  return a !== null && JSON.stringify(a) === JSON.stringify(b);
}

function assertBalanced(txn: TxnRow, lines: readonly SnapshotLine[]): void {
  const sum = lines.reduce((acc, l) => acc + l.amountCents, 0);
  if (sum !== txn.amount_cents) {
    throw invalid("split lines must add up to the charge amount", [
      `lines total ${sum} cents, charge is ${txn.amount_cents} cents`,
    ]);
  }
}

/**
 * Replaces a transaction's effective allocation and appends one history event.
 * Returns false (and writes nothing) when the snapshot is unchanged.
 */
export function writeSnapshot(
  ctx: Ctx,
  txn: TxnRow,
  next: AllocationSnapshot,
  event: {
    actor: ClassificationEvent["actor"];
    action: ClassificationEvent["action"];
    reason?: string | null | undefined;
  },
): boolean {
  const { db } = ctx;
  assertBalanced(txn, next.lines);
  const before = currentSnapshot(db, txn.id);
  if (event.action !== "initial" && sameSnapshot(before, next)) return false;
  const at = ctx.now();
  db.query("DELETE FROM allocations WHERE transaction_id = ?1").run(txn.id);
  const insert = db.query(
    `INSERT INTO allocations (transaction_id, line_no, amount_cents, scope, category_id, project_id, service_id, note)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)`,
  );
  next.lines.forEach((l, i) => {
    insert.run(
      txn.id,
      i + 1,
      l.amountCents,
      l.scope,
      l.categoryId,
      l.projectId,
      l.serviceId,
      l.note,
    );
  });
  db.query(
    `INSERT INTO classifications (transaction_id, source, rule_id, version, updated_at)
     VALUES (?1, ?2, ?3, 1, ?4)
     ON CONFLICT (transaction_id) DO UPDATE SET
       source = excluded.source, rule_id = excluded.rule_id,
       version = classifications.version + 1, updated_at = excluded.updated_at`,
  ).run(txn.id, next.source, next.ruleId, at);
  db.query(
    `INSERT INTO classification_events (transaction_id, at, actor, action, rule_id, before_json, after_json, reason)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)`,
  ).run(
    txn.id,
    at,
    event.actor,
    event.action,
    next.ruleId,
    before ? JSON.stringify(before) : null,
    JSON.stringify(next),
    event.reason ?? null,
  );
  return true;
}

/** Validates manual lines against the charge and reference data; returns normalized lines. */
export function validateLines(db: Db, txn: TxnRow, lines: readonly LineInput[]): SnapshotLine[] {
  const errors: string[] = [];
  // A charge may keep an archived project it already uses (editing a note on an
  // old split must not fail); new assignments need an active project.
  const kept = new Set(getLines(db, txn.id).map((l) => l.projectId));
  if (lines.length < 1 || lines.length > 20) errors.push("between 1 and 20 lines are required");
  const out: SnapshotLine[] = [];
  lines.forEach((l, i) => {
    const n = i + 1;
    if (l.amountCents === 0) errors.push(`line ${n}: amount must not be zero`);
    if (Math.sign(l.amountCents) !== Math.sign(txn.amount_cents)) {
      errors.push(`line ${n}: amount must have the same sign as the charge`);
    }
    const category = getCategory(db, l.categoryId);
    if (!category) errors.push(`line ${n}: unknown category`);
    if (l.scope === "personal" && l.projectId !== null) {
      errors.push(`line ${n}: personal lines cannot carry a project`);
    }
    if (l.scope === "business") {
      if (l.projectId === null) errors.push(`line ${n}: business lines need a project`);
      else {
        const project = getProject(db, l.projectId);
        if (!project) errors.push(`line ${n}: unknown project`);
        else if (!project.active && !kept.has(project.id)) {
          errors.push(`line ${n}: project "${project.name}" is archived`);
        }
      }
    }
    if (l.serviceId !== null && !getService(db, l.serviceId)) {
      errors.push(`line ${n}: unknown service`);
    }
    const note = l.note?.trim() ?? "";
    out.push({
      amountCents: l.amountCents,
      scope: l.scope,
      categoryId: l.categoryId,
      projectId: l.scope === "business" ? l.projectId : null,
      serviceId: l.serviceId,
      note: note.length > 0 ? note : null,
    });
  });
  const sum = lines.reduce((acc, l) => acc + l.amountCents, 0);
  if (lines.length > 0 && sum !== txn.amount_cents) {
    errors.push(`lines total ${sum} cents, charge is ${txn.amount_cents} cents`);
  }
  if (errors.length > 0) throw invalid("classification is invalid", errors);
  return out;
}

/** Classifies a freshly imported charge (rule or default) and records the initial event. */
export function classifyNew(ctx: Ctx, txn: TxnRow): void {
  writeSnapshot(ctx, txn, automaticSnapshot(ctx.db, txn), { actor: "import", action: "initial" });
}

export interface ManualInput {
  expectedVersion: number;
  lines: LineInput[];
  reason?: string | undefined;
  rememberRule?: { accountOnly: boolean } | undefined;
}

export function setManualClassification(
  ctx: Ctx,
  txnId: number,
  input: ManualInput,
): { ruleId: number | null; reclassified: number } {
  const { db } = ctx;
  return db.transaction(() => {
    const txn = getTxn(db, txnId);
    if (!txn) throw notFound("transaction");
    const cls = getClassification(db, txnId);
    if (!cls) throw new Error(`transaction ${txnId} has no classification`);
    if (cls.version !== input.expectedVersion) {
      throw new AppError(
        409,
        "conflict",
        "this charge changed since you opened it; reload and try again",
      );
    }
    const lines = validateLines(db, txn, input.lines);
    if (input.rememberRule && lines.length !== 1) {
      throw invalid("a remembered rule needs a single-line classification, not a split");
    }
    writeSnapshot(
      ctx,
      txn,
      { source: lines.length > 1 ? "split" : "override", ruleId: null, lines },
      { actor: "user", action: lines.length > 1 ? "split" : "override", reason: input.reason },
    );
    let ruleId: number | null = null;
    let reclassified = 0;
    const first = lines[0];
    if (input.rememberRule && first) {
      ruleId = upsertRule(ctx, {
        merchantKey: txn.merchant_key,
        accountId: input.rememberRule.accountOnly ? txn.account_id : null,
        scope: first.scope,
        categoryId: first.categoryId,
        projectId: first.projectId,
        serviceId: first.serviceId,
        origin: "user",
        createdFromTransactionId: txn.id,
      });
      reclassified = reapplyAutomatic(ctx, { merchantKey: txn.merchant_key });
    }
    // A category change (say to a transfer) can make or break a subscription.
    detectSubscriptions(ctx);
    return { ruleId, reclassified };
  })();
}

export function revertToAutomatic(
  ctx: Ctx,
  txnId: number,
  expectedVersion: number,
  reason?: string,
): void {
  const { db } = ctx;
  db.transaction(() => {
    const txn = getTxn(db, txnId);
    if (!txn) throw notFound("transaction");
    const cls = getClassification(db, txnId);
    if (!cls) throw new Error(`transaction ${txnId} has no classification`);
    if (cls.version !== expectedVersion) {
      throw new AppError(409, "conflict", "this charge changed since you opened it; reload");
    }
    if (cls.source !== "override" && cls.source !== "split") {
      throw new AppError(409, "conflict", "this charge is already classified automatically");
    }
    writeSnapshot(ctx, txn, automaticSnapshot(db, txn), {
      actor: "user",
      action: "revert",
      reason: reason ?? null,
    });
    detectSubscriptions(ctx);
  })();
}

/**
 * Re-derives the automatic classification for charges that are not manually
 * classified. Manual overrides and splits are never touched. Returns how many
 * charges changed.
 */
export function reapplyAutomatic(
  ctx: Ctx,
  filter: { merchantKey?: string; accountId?: number },
): number {
  const { db } = ctx;
  const where: string[] = ["c.source IN ('default', 'rule')"];
  const params: (string | number)[] = [];
  if (filter.merchantKey !== undefined) {
    params.push(filter.merchantKey);
    where.push(`t.merchant_key = ?${params.length}`);
  }
  if (filter.accountId !== undefined) {
    params.push(filter.accountId);
    where.push(`t.account_id = ?${params.length}`);
  }
  const rows = db
    .query<TxnRow, (string | number)[]>(
      `SELECT t.* FROM transactions t JOIN classifications c ON c.transaction_id = t.id
       WHERE ${where.join(" AND ")} ORDER BY t.id`,
    )
    .all(...params);
  let changed = 0;
  for (const txn of rows) {
    const next = automaticSnapshot(db, txn);
    if (
      writeSnapshot(ctx, txn, next, {
        actor: "rule-engine",
        action: "reclassified",
        reason: next.source === "rule" ? `rule #${next.ruleId} applied` : "account default applied",
      })
    ) {
      changed += 1;
    }
  }
  return changed;
}

export interface RuleInput {
  merchantKey: string;
  accountId: number | null;
  scope: Scope;
  categoryId: number;
  projectId: number | null;
  serviceId: number | null;
  origin: "user" | "demo-seed";
  createdFromTransactionId: number | null;
}

/**
 * Rejects (400) any rule whose targets are unknown or inconsistent. An archived
 * project is accepted only when `allowArchivedProjectId` names it: a disabled
 * rule may keep pointing at the project it already had.
 */
function validateRuleTargets(
  db: Db,
  input: Omit<RuleInput, "origin">,
  allowArchivedProjectId: number | null = null,
): void {
  const errors: string[] = [];
  if (!getCategory(db, input.categoryId)) errors.push("unknown category");
  if (input.scope === "personal" && input.projectId !== null) {
    errors.push("personal rules cannot carry a project");
  }
  if (input.scope === "business") {
    const p = input.projectId === null ? null : getProject(db, input.projectId);
    if (!p) errors.push("business rules need a valid project");
    else if (!p.active && p.id !== allowArchivedProjectId) {
      errors.push(`project "${p.name}" is archived`);
    }
  }
  if (input.serviceId !== null && !getService(db, input.serviceId)) {
    errors.push("unknown service");
  }
  if (input.accountId !== null && !getAccount(db, input.accountId)) errors.push("unknown account");
  if (errors.length > 0) throw invalid("rule is invalid", errors);
}

/** Creates or replaces the rule for (merchant, account). Callers reapply afterwards. */
export function upsertRule(ctx: Ctx, input: RuleInput): number {
  const { db } = ctx;
  validateRuleTargets(db, input);
  const at = ctx.now();
  const row = db
    .query<
      { id: number },
      [
        string,
        number | null,
        string,
        number,
        number | null,
        number | null,
        string,
        number | null,
        string,
      ]
    >(
      `INSERT INTO rules (merchant_key, account_id, scope, category_id, project_id, service_id, enabled, origin, created_from_transaction_id, created_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, 1, ?7, ?8, ?9, ?9)
       ON CONFLICT (merchant_key, COALESCE(account_id, 0)) DO UPDATE SET
         scope = excluded.scope, category_id = excluded.category_id, project_id = excluded.project_id,
         service_id = excluded.service_id, enabled = 1, updated_at = excluded.updated_at,
         origin = excluded.origin, created_from_transaction_id = excluded.created_from_transaction_id
       RETURNING id`,
    )
    .get(
      input.merchantKey,
      input.accountId,
      input.scope,
      input.categoryId,
      input.scope === "business" ? input.projectId : null,
      input.serviceId,
      input.origin,
      input.createdFromTransactionId,
      at,
    );
  if (!row) throw new Error("rule upsert returned no row");
  return row.id;
}

export function createRule(
  ctx: Ctx,
  input: Omit<RuleInput, "origin" | "createdFromTransactionId">,
): { ruleId: number; reclassified: number } {
  return ctx.db.transaction(() => {
    const ruleId = upsertRule(ctx, { ...input, origin: "user", createdFromTransactionId: null });
    const reclassified = reapplyAutomatic(ctx, { merchantKey: input.merchantKey });
    if (reclassified > 0) detectSubscriptions(ctx);
    return { ruleId, reclassified };
  })();
}

export interface RulePatch {
  enabled?: boolean | undefined;
  scope?: Scope | undefined;
  categoryId?: number | undefined;
  projectId?: number | null | undefined;
  serviceId?: number | null | undefined;
}

export function updateRule(ctx: Ctx, id: number, patch: RulePatch): { reclassified: number } {
  const { db } = ctx;
  return db.transaction(() => {
    const rule = getRule(db, id);
    if (!rule) throw notFound("rule");
    const scope = patch.scope ?? rule.scope;
    const next = {
      merchantKey: rule.merchant_key,
      accountId: rule.account_id,
      scope,
      categoryId: patch.categoryId ?? rule.category_id,
      projectId:
        scope === "personal"
          ? null
          : patch.projectId !== undefined
            ? patch.projectId
            : rule.project_id,
      serviceId: patch.serviceId !== undefined ? patch.serviceId : rule.service_id,
      createdFromTransactionId: rule.created_from_transaction_id,
    };
    const enabled = patch.enabled ?? rule.enabled === 1;
    // Always validate (a bad target must be a 400, never a constraint error),
    // but let a disabled rule keep the archived project it already points at.
    const keepsArchived = !enabled && next.projectId === rule.project_id ? rule.project_id : null;
    validateRuleTargets(db, next, keepsArchived);
    // Changing what a rule does makes it the user's rule; pausing or enabling
    // it does not change who set it.
    const targetsChanged =
      next.scope !== rule.scope ||
      next.categoryId !== rule.category_id ||
      next.projectId !== rule.project_id ||
      next.serviceId !== rule.service_id;
    db.query(
      `UPDATE rules SET scope = ?2, category_id = ?3, project_id = ?4, service_id = ?5, enabled = ?6,
         updated_at = ?7, origin = CASE WHEN ?8 THEN 'user' ELSE origin END WHERE id = ?1`,
    ).run(
      id,
      next.scope,
      next.categoryId,
      next.projectId,
      next.serviceId,
      enabled ? 1 : 0,
      ctx.now(),
      targetsChanged ? 1 : 0,
    );
    const reclassified = reapplyAutomatic(ctx, { merchantKey: rule.merchant_key });
    if (reclassified > 0) detectSubscriptions(ctx);
    return { reclassified };
  })();
}

export function updateAccountDefaults(
  ctx: Ctx,
  accountId: number,
  patch: { defaultScope: Scope; defaultProjectId: number | null },
): { reclassified: number } {
  const { db } = ctx;
  return db.transaction(() => {
    if (!getAccount(db, accountId)) throw notFound("account");
    const projectId = patch.defaultScope === "business" ? patch.defaultProjectId : null;
    if (patch.defaultScope === "business") {
      const p = projectId === null ? null : getProject(db, projectId);
      if (!p) throw invalid("business accounts need a default project");
      if (!p.active) throw invalid(`project "${p.name}" is archived`);
    }
    db.query("UPDATE accounts SET default_scope = ?2, default_project_id = ?3 WHERE id = ?1").run(
      accountId,
      patch.defaultScope,
      projectId,
    );
    const reclassified = reapplyAutomatic(ctx, { accountId });
    if (reclassified > 0) detectSubscriptions(ctx);
    return { reclassified };
  })();
}

export function getHistory(db: Db, txnId: number): ClassificationEvent[] {
  return db
    .query<
      {
        id: number;
        at: string;
        actor: ClassificationEvent["actor"];
        action: ClassificationEvent["action"];
        rule_id: number | null;
        before_json: string | null;
        after_json: string;
        reason: string | null;
      },
      [number]
    >("SELECT * FROM classification_events WHERE transaction_id = ?1 ORDER BY id")
    .all(txnId)
    .map((r) => ({
      id: r.id,
      at: r.at,
      actor: r.actor,
      action: r.action,
      ruleId: r.rule_id,
      before: r.before_json ? (JSON.parse(r.before_json) as AllocationSnapshot) : null,
      after: JSON.parse(r.after_json) as AllocationSnapshot,
      reason: r.reason,
    }));
}

import type { Db } from "../../shared/db.ts";
import type { Account, Category, Project, Rule, Scope, Service } from "../../shared/types.ts";

interface AccountRow {
  id: number;
  slug: string;
  name: string;
  institution: string;
  kind: "checking" | "credit" | "wallet";
  last4: string;
  default_scope: Scope;
  default_project_id: number | null;
}

export function listAccounts(db: Db): Account[] {
  return db.query<AccountRow, []>("SELECT * FROM accounts ORDER BY id").all().map(mapAccount);
}

export function getAccount(db: Db, id: number): Account | null {
  const row = db.query<AccountRow, [number]>("SELECT * FROM accounts WHERE id = ?1").get(id);
  return row ? mapAccount(row) : null;
}

function mapAccount(r: AccountRow): Account {
  return {
    id: r.id,
    slug: r.slug,
    name: r.name,
    institution: r.institution,
    kind: r.kind,
    last4: r.last4,
    defaultScope: r.default_scope,
    defaultProjectId: r.default_project_id,
  };
}

export function listCategories(db: Db): Category[] {
  return db
    .query<Category, []>("SELECT id, slug, name, kind FROM categories ORDER BY kind, name")
    .all();
}

export function getCategory(db: Db, id: number): Category | null {
  return db
    .query<Category, [number]>("SELECT id, slug, name, kind FROM categories WHERE id = ?1")
    .get(id);
}

export function getCategoryBySlug(db: Db, slug: string): Category | null {
  return db
    .query<Category, [string]>("SELECT id, slug, name, kind FROM categories WHERE slug = ?1")
    .get(slug);
}

interface ProjectRow {
  id: number;
  slug: string;
  name: string;
  color: string;
  is_overhead: number;
  active: number;
  sort_order: number;
}

function mapProject(r: ProjectRow): Project {
  return {
    id: r.id,
    slug: r.slug,
    name: r.name,
    color: r.color,
    isOverhead: r.is_overhead === 1,
    active: r.active === 1,
    sortOrder: r.sort_order,
  };
}

export function listProjects(db: Db): Project[] {
  return db
    .query<ProjectRow, []>("SELECT * FROM projects ORDER BY is_overhead DESC, sort_order, id")
    .all()
    .map(mapProject);
}

export function getProject(db: Db, id: number): Project | null {
  const row = db.query<ProjectRow, [number]>("SELECT * FROM projects WHERE id = ?1").get(id);
  return row ? mapProject(row) : null;
}

export function listServices(db: Db): Service[] {
  return db.query<Service, []>("SELECT id, slug, name, kind FROM services ORDER BY name").all();
}

export function getService(db: Db, id: number): Service | null {
  return db
    .query<Service, [number]>("SELECT id, slug, name, kind FROM services WHERE id = ?1")
    .get(id);
}

export interface RuleRow {
  id: number;
  merchant_key: string;
  account_id: number | null;
  scope: Scope;
  category_id: number;
  project_id: number | null;
  service_id: number | null;
  enabled: number;
  origin: "user" | "demo-seed";
  created_from_transaction_id: number | null;
  created_at: string;
  updated_at: string;
}

export function mapRule(r: RuleRow, matchCount = 0): Rule {
  return {
    id: r.id,
    merchantKey: r.merchant_key,
    accountId: r.account_id,
    scope: r.scope,
    categoryId: r.category_id,
    projectId: r.project_id,
    serviceId: r.service_id,
    enabled: r.enabled === 1,
    origin: r.origin,
    createdFromTransactionId: r.created_from_transaction_id,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    matchCount,
  };
}

export function listRules(db: Db): Rule[] {
  const counts = new Map<number, number>(
    db
      .query<{ rule_id: number; n: number }, []>(
        "SELECT rule_id, COUNT(*) AS n FROM classifications WHERE rule_id IS NOT NULL GROUP BY rule_id",
      )
      .all()
      .map((r) => [r.rule_id, r.n]),
  );
  return db
    .query<RuleRow, []>("SELECT * FROM rules ORDER BY merchant_key, COALESCE(account_id, 0)")
    .all()
    .map((r) => mapRule(r, counts.get(r.id) ?? 0));
}

export function getRule(db: Db, id: number): RuleRow | null {
  return db.query<RuleRow, [number]>("SELECT * FROM rules WHERE id = ?1").get(id);
}

import type { Db } from "../../shared/db.ts";

export const SCHEMA_VERSION = 1;

/**
 * Complete v1 schema. Invariants enforced in SQL, not just in code:
 * - money columns are INTEGER cents in STRICT tables, never REAL;
 * - imported transactions are immutable (no UPDATE, no DELETE);
 * - classification history is append-only;
 * - a transaction counts once per account (UNIQUE source_key);
 * - personal lines carry no project, business lines always do.
 */
export const DDL = `
CREATE TABLE meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
) STRICT;

CREATE TABLE projects (
  id INTEGER PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  color TEXT NOT NULL,
  is_overhead INTEGER NOT NULL DEFAULT 0 CHECK (is_overhead IN (0, 1)),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  sort_order INTEGER NOT NULL
) STRICT;
CREATE UNIQUE INDEX projects_single_overhead ON projects(is_overhead) WHERE is_overhead = 1;

CREATE TABLE services (
  id INTEGER PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  kind TEXT NOT NULL
) STRICT;

CREATE TABLE categories (
  id INTEGER PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('expense', 'income', 'transfer'))
) STRICT;

CREATE TABLE accounts (
  id INTEGER PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  institution TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('checking', 'credit', 'wallet')),
  last4 TEXT NOT NULL,
  default_scope TEXT NOT NULL CHECK (default_scope IN ('personal', 'business')),
  default_project_id INTEGER REFERENCES projects(id),
  CHECK ((default_scope = 'personal' AND default_project_id IS NULL)
      OR (default_scope = 'business' AND default_project_id IS NOT NULL))
) STRICT;

CREATE TABLE import_batches (
  id INTEGER PRIMARY KEY,
  account_id INTEGER NOT NULL REFERENCES accounts(id),
  source_name TEXT NOT NULL,
  content_sha256 TEXT NOT NULL,
  imported_at TEXT NOT NULL,
  row_count INTEGER NOT NULL,
  inserted_count INTEGER NOT NULL,
  duplicate_count INTEGER NOT NULL
) STRICT;

CREATE TABLE transactions (
  id INTEGER PRIMARY KEY,
  account_id INTEGER NOT NULL REFERENCES accounts(id),
  source_key TEXT NOT NULL,
  posted_on TEXT NOT NULL CHECK (posted_on GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]'),
  amount_cents INTEGER NOT NULL CHECK (amount_cents <> 0),
  description TEXT NOT NULL,
  merchant_key TEXT NOT NULL,
  bank_category TEXT,
  external_ref TEXT,
  original_json TEXT NOT NULL,
  import_batch_id INTEGER NOT NULL REFERENCES import_batches(id),
  created_at TEXT NOT NULL,
  UNIQUE (account_id, source_key)
) STRICT;
CREATE INDEX transactions_posted_on ON transactions(posted_on);
CREATE INDEX transactions_merchant ON transactions(account_id, merchant_key, posted_on);

CREATE TRIGGER transactions_no_update BEFORE UPDATE ON transactions
BEGIN SELECT RAISE(ABORT, 'imported transactions are immutable'); END;
CREATE TRIGGER transactions_no_delete BEFORE DELETE ON transactions
BEGIN SELECT RAISE(ABORT, 'imported transactions are immutable'); END;

CREATE TABLE rules (
  id INTEGER PRIMARY KEY,
  merchant_key TEXT NOT NULL,
  account_id INTEGER REFERENCES accounts(id),
  scope TEXT NOT NULL CHECK (scope IN ('personal', 'business')),
  category_id INTEGER NOT NULL REFERENCES categories(id),
  project_id INTEGER REFERENCES projects(id),
  service_id INTEGER REFERENCES services(id),
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  origin TEXT NOT NULL CHECK (origin IN ('user', 'demo-seed')),
  created_from_transaction_id INTEGER REFERENCES transactions(id),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK ((scope = 'personal' AND project_id IS NULL) OR (scope = 'business' AND project_id IS NOT NULL))
) STRICT;
CREATE UNIQUE INDEX rules_unique_match ON rules(merchant_key, COALESCE(account_id, 0));

CREATE TABLE classifications (
  transaction_id INTEGER PRIMARY KEY REFERENCES transactions(id),
  source TEXT NOT NULL CHECK (source IN ('default', 'rule', 'override', 'split')),
  rule_id INTEGER REFERENCES rules(id),
  version INTEGER NOT NULL CHECK (version >= 1),
  updated_at TEXT NOT NULL,
  CHECK ((source = 'rule') = (rule_id IS NOT NULL))
) STRICT;

CREATE TABLE allocations (
  id INTEGER PRIMARY KEY,
  transaction_id INTEGER NOT NULL REFERENCES transactions(id),
  line_no INTEGER NOT NULL CHECK (line_no >= 1),
  amount_cents INTEGER NOT NULL CHECK (amount_cents <> 0),
  scope TEXT NOT NULL CHECK (scope IN ('personal', 'business')),
  category_id INTEGER NOT NULL REFERENCES categories(id),
  project_id INTEGER REFERENCES projects(id),
  service_id INTEGER REFERENCES services(id),
  note TEXT,
  UNIQUE (transaction_id, line_no),
  CHECK ((scope = 'personal' AND project_id IS NULL) OR (scope = 'business' AND project_id IS NOT NULL))
) STRICT;
CREATE INDEX allocations_txn ON allocations(transaction_id);

CREATE TABLE classification_events (
  id INTEGER PRIMARY KEY,
  transaction_id INTEGER NOT NULL REFERENCES transactions(id),
  at TEXT NOT NULL,
  actor TEXT NOT NULL CHECK (actor IN ('import', 'user', 'rule-engine')),
  action TEXT NOT NULL CHECK (action IN ('initial', 'override', 'split', 'revert', 'reclassified')),
  rule_id INTEGER REFERENCES rules(id),
  before_json TEXT,
  after_json TEXT NOT NULL,
  reason TEXT
) STRICT;
CREATE INDEX classification_events_txn ON classification_events(transaction_id, id);

CREATE TRIGGER classification_events_no_update BEFORE UPDATE ON classification_events
BEGIN SELECT RAISE(ABORT, 'classification history is append-only'); END;
CREATE TRIGGER classification_events_no_delete BEFORE DELETE ON classification_events
BEGIN SELECT RAISE(ABORT, 'classification history is append-only'); END;

CREATE TABLE subscriptions (
  id INTEGER PRIMARY KEY,
  account_id INTEGER NOT NULL REFERENCES accounts(id),
  merchant_key TEXT NOT NULL,
  display_name TEXT NOT NULL,
  cadence TEXT NOT NULL CHECK (cadence IN ('monthly', 'annual')),
  pricing TEXT NOT NULL CHECK (pricing IN ('fixed', 'variable')),
  status TEXT NOT NULL CHECK (status IN ('active', 'cancelled')),
  cancelled_on TEXT,
  first_charged_on TEXT NOT NULL,
  last_charged_on TEXT NOT NULL,
  current_amount_cents INTEGER NOT NULL,
  charge_count INTEGER NOT NULL,
  detected INTEGER NOT NULL DEFAULT 1 CHECK (detected IN (0, 1)),
  UNIQUE (account_id, merchant_key),
  CHECK ((status = 'cancelled') = (cancelled_on IS NOT NULL))
) STRICT;

CREATE TABLE subscription_charges (
  transaction_id INTEGER PRIMARY KEY REFERENCES transactions(id),
  subscription_id INTEGER NOT NULL REFERENCES subscriptions(id)
) STRICT;

CREATE TABLE subscription_prices (
  id INTEGER PRIMARY KEY,
  subscription_id INTEGER NOT NULL REFERENCES subscriptions(id),
  transaction_id INTEGER NOT NULL UNIQUE REFERENCES transactions(id),
  effective_on TEXT NOT NULL,
  amount_cents INTEGER NOT NULL,
  previous_amount_cents INTEGER
) STRICT;

CREATE TABLE alerts (
  id INTEGER PRIMARY KEY,
  dedupe_key TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL CHECK (kind IN ('new_subscription', 'price_increase', 'unexpected_renewal')),
  subscription_id INTEGER NOT NULL REFERENCES subscriptions(id),
  transaction_id INTEGER NOT NULL REFERENCES transactions(id),
  occurred_on TEXT NOT NULL,
  amount_cents INTEGER NOT NULL,
  previous_amount_cents INTEGER,
  title TEXT NOT NULL,
  detail TEXT NOT NULL,
  created_at TEXT NOT NULL,
  dismissed_at TEXT,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1))
) STRICT;
`;

export const TABLES = [
  "alerts",
  "subscription_prices",
  "subscription_charges",
  "subscriptions",
  "classification_events",
  "allocations",
  "classifications",
  "rules",
  "transactions",
  "import_batches",
  "accounts",
  "categories",
  "services",
  "projects",
  "meta",
];

function schemaVersionOf(db: Db): number | null {
  const tables = db
    .query<{ name: string }, []>(
      "SELECT name FROM main.sqlite_schema WHERE type='table' AND name NOT GLOB 'sqlite_*'",
    )
    .all();
  if (tables.some(({ name }) => !TABLES.includes(name))) {
    throw new Error("database contains unrecognised tables");
  }
  if (!tables.length) return null;
  if (!tables.some(({ name }) => name === "meta")) {
    throw new Error("missing database metadata");
  }
  const meta = db.query<{ value: string }, [string]>("SELECT value FROM main.meta WHERE key = ?1");
  const raw = meta.get("schema_version")?.value ?? "";
  const version = Number(raw);
  if (!/^[1-9]\d*$/.test(raw) || !Number.isSafeInteger(version)) {
    throw new Error("unrecognised database schema version");
  }
  if (meta.get("demo")?.value !== "1") {
    throw new Error("unrecognised database metadata");
  }
  if (version > SCHEMA_VERSION) {
    throw new Error(
      `database schema version ${version} is newer than this build (${SCHEMA_VERSION}); see docs/schema.md`,
    );
  }
  return version;
}

/** Initialises an empty database at SCHEMA_VERSION. Returns the version found (null = new). */
export function migrate(db: Db): number | null {
  return db
    .transaction(() => {
      const found = schemaVersionOf(db);
      if (found === null) {
        db.run(DDL);
        db.query("INSERT INTO meta (key, value) VALUES ('schema_version', ?1)").run(
          String(SCHEMA_VERSION),
        );
        db.query("INSERT INTO meta (key, value) VALUES ('demo', '1')").run();
      }
      return found;
    })
    .immediate();
}

/**
 * Drops every table (DROP TABLE does not fire row triggers) and recreates the
 * schema. Used only by the demo reset, which then re-seeds synthetic data.
 */
export function resetSchema(db: Db): void {
  db.transaction(() => {
    if (schemaVersionOf(db) !== SCHEMA_VERSION) {
      throw new Error("expected current demo database");
    }
    db.run("PRAGMA defer_foreign_keys = ON");
    for (const table of TABLES) db.run(`DROP TABLE IF EXISTS ${table}`);
    migrate(db);
  }).immediate();
}

/** Types shared by the API and the web client. All money is integer cents. */
import type { APP } from "./brand.ts";

export type Scope = "personal" | "business";
export type ScopeFilter = Scope | "combined";
export type CategoryKind = "expense" | "income" | "transfer";
export type ClassificationSource = "default" | "rule" | "override" | "split";
export type AlertKind = "new_subscription" | "price_increase" | "unexpected_renewal";

export interface Account {
  id: number;
  slug: string;
  name: string;
  institution: string;
  kind: "checking" | "credit" | "wallet";
  last4: string;
  defaultScope: Scope;
  defaultProjectId: number | null;
}

export interface Category {
  id: number;
  slug: string;
  name: string;
  kind: CategoryKind;
}

export interface Project {
  id: number;
  slug: string;
  name: string;
  color: string;
  isOverhead: boolean;
  active: boolean;
  sortOrder: number;
}

export interface Service {
  id: number;
  slug: string;
  name: string;
  kind: string;
}

export interface MetaResponse {
  demo: true;
  accounts: Account[];
  categories: Category[];
  projects: Project[];
  services: Service[];
  dataRange: { from: string; to: string } | null;
}

export interface SessionResponse {
  csrfToken: string;
  demo: true;
}

export interface AllocationLine {
  lineNo: number;
  amountCents: number;
  scope: Scope;
  categoryId: number;
  projectId: number | null;
  serviceId: number | null;
  note: string | null;
}

export interface TransactionSummary {
  id: number;
  accountId: number;
  postedOn: string;
  amountCents: number;
  description: string;
  merchantKey: string;
  source: ClassificationSource;
  ruleId: number | null;
  version: number;
  lines: AllocationLine[];
  editCount: number;
  /** Sum of the lines matching the list's line filters (= amountCents when unfiltered). */
  matchedCents: number;
}

export interface TransactionList {
  items: TransactionSummary[];
  /** True when scope/category/project/service filters apply per line. */
  lineFiltered: boolean;
  /** Distinct matching transactions. */
  total: number;
  limit: number;
  offset: number;
  /** Sum of matching lines only, so a split charge counts just its matching share. */
  sumCents: number;
}

export interface ClassificationEvent {
  id: number;
  at: string;
  actor: "import" | "user" | "rule-engine";
  action: "initial" | "override" | "split" | "revert" | "reclassified";
  ruleId: number | null;
  before: AllocationSnapshot | null;
  after: AllocationSnapshot;
  reason: string | null;
}

export interface AllocationSnapshot {
  source: ClassificationSource;
  ruleId: number | null;
  lines: Omit<AllocationLine, "lineNo">[];
}

export interface TransactionDetail extends TransactionSummary {
  original: Record<string, string>;
  bankCategory: string | null;
  externalRef: string | null;
  importBatch: { id: number; sourceName: string; importedAt: string };
  history: ClassificationEvent[];
  matchingRule: Rule | null;
  subscriptionId: number | null;
}

export interface Rule {
  id: number;
  merchantKey: string;
  accountId: number | null;
  scope: Scope;
  categoryId: number;
  projectId: number | null;
  serviceId: number | null;
  enabled: boolean;
  origin: "user" | "demo-seed";
  createdFromTransactionId: number | null;
  createdAt: string;
  updatedAt: string;
  matchCount: number;
}

export interface MonthPoint {
  month: string;
  personalSpendCents: number;
  businessSpendCents: number;
  incomeCents: number;
}

export interface DashboardResponse {
  scope: ScopeFilter;
  from: string;
  to: string;
  spendCents: number;
  incomeCents: number;
  netCents: number;
  transferCents: number;
  transactionCount: number;
  months: MonthPoint[];
  byCategory: { categoryId: number; name: string; spendCents: number }[];
  topMerchants: { merchantKey: string; label: string; spendCents: number; count: number }[];
  subscriptionMonthlyCents: number;
  activeSubscriptions: number;
  openAlerts: number;
  manualCount: number;
}

export interface Subscription {
  id: number;
  accountId: number;
  merchantKey: string;
  displayName: string;
  cadence: "monthly" | "annual";
  pricing: "fixed" | "variable";
  status: "active" | "cancelled";
  /** True when the account has newer transactions but this series is overdue. */
  lapsed: boolean;
  cancelledOn: string | null;
  firstChargedOn: string;
  lastChargedOn: string;
  nextExpectedOn: string;
  currentAmountCents: number;
  monthlyEquivalentCents: number;
  averageAmountCents: number;
  chargeCount: number;
  scope: Scope | "mixed";
  /** Personal/business split of the current price and monthly cost (latest charge's lines). */
  shares: Record<Scope, { amountCents: number; monthlyCents: number }>;
  prices: { effectiveOn: string; amountCents: number; previousAmountCents: number | null }[];
}

export interface Alert {
  id: number;
  kind: AlertKind;
  subscriptionId: number;
  transactionId: number;
  occurredOn: string;
  amountCents: number;
  previousAmountCents: number | null;
  title: string;
  detail: string;
  createdAt: string;
  dismissedAt: string | null;
}

export interface DevSpendResponse {
  from: string;
  to: string;
  allocateOverhead: boolean;
  totalCents: number;
  byService: { serviceId: number; name: string; kind: string; cents: number }[];
  byProject: {
    projectId: number;
    name: string;
    color: string;
    isOverhead: boolean;
    cents: number;
  }[];
  byMonth: { month: string; cents: number }[];
  matrix: { serviceId: number; projectId: number; cents: number }[];
  excludedPersonalCents: number;
}

export interface DevSpendSummary {
  schema: typeof APP.summarySchema;
  demo: true;
  month: string;
  currency: "USD";
  totalCents: number;
  byService: { service: string; cents: number }[];
  byProject: { project: string; cents: number }[];
}

export interface ImportResult {
  batchId: number;
  rowCount: number;
  insertedCount: number;
  duplicateCount: number;
  skippedZeroCount: number;
  alertsCreated: number;
  warnings?: string[];
}

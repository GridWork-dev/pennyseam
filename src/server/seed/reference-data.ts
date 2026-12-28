/**
 * Synthetic reference data. Every account, project, service and merchant name
 * here is fictional; none refers to a real bank, vendor, client or person.
 */

export const DEMO_START_MONTH = "2025-11";
export const DEMO_END_DATE = "2026-12-15";

export const CATEGORIES: { slug: string; name: string; kind: "expense" | "income" | "transfer" }[] =
  [
    { slug: "groceries", name: "Groceries", kind: "expense" },
    { slug: "dining", name: "Dining", kind: "expense" },
    { slug: "housing", name: "Housing", kind: "expense" },
    { slug: "utilities", name: "Utilities", kind: "expense" },
    { slug: "transport", name: "Transport", kind: "expense" },
    { slug: "health", name: "Health & fitness", kind: "expense" },
    { slug: "shopping", name: "Shopping", kind: "expense" },
    { slug: "entertainment", name: "Entertainment", kind: "expense" },
    { slug: "travel", name: "Travel", kind: "expense" },
    { slug: "software", name: "Software & SaaS", kind: "expense" },
    { slug: "cloud", name: "Cloud & infrastructure", kind: "expense" },
    { slug: "ai", name: "AI & APIs", kind: "expense" },
    { slug: "contractors", name: "Contractors", kind: "expense" },
    { slug: "office", name: "Office", kind: "expense" },
    { slug: "fees", name: "Bank fees", kind: "expense" },
    { slug: "insurance", name: "Insurance", kind: "expense" },
    { slug: "uncategorized", name: "Uncategorized", kind: "expense" },
    { slug: "salary", name: "Salary", kind: "income" },
    { slug: "client-income", name: "Client income", kind: "income" },
    { slug: "interest", name: "Interest", kind: "income" },
    { slug: "other-income", name: "Other income", kind: "income" },
    { slug: "card-payment", name: "Card payment", kind: "transfer" },
    { slug: "internal-transfer", name: "Internal transfer", kind: "transfer" },
    { slug: "owner-draw", name: "Owner draw", kind: "transfer" },
  ];

export const OVERHEAD = { slug: "shared-overhead", name: "Shared overhead", color: "#8a8f98" };

export const PROJECTS: { slug: string; name: string; color: string }[] = [
  { slug: "finchpin-api", name: "Finchpin API", color: "#3a7bd5" },
  { slug: "taperpin-web", name: "Taperpin Web", color: "#e07b39" },
  { slug: "burdockpin-mobile", name: "Burdockpin Mobile", color: "#c2410c" },
  { slug: "sluiceweir-pipeline", name: "Sluiceweir Pipeline", color: "#0f9d8a" },
  { slug: "quireleaf-docs", name: "Quireleaf Docs", color: "#b45309" },
  { slug: "bobweight-metrics", name: "Bobweight Metrics", color: "#7c4dcc" },
  { slug: "pippinkiln-cms", name: "Pippinkiln CMS", color: "#3f8f3f" },
  { slug: "bollardhook-billing", name: "Bollardhook Billing", color: "#1e6091" },
  { slug: "jackdawpin-search", name: "Jackdawpin Search", color: "#c0397a" },
  { slug: "wrenhook-bot", name: "Wrenhook Bot", color: "#5b7f1f" },
];

export const SERVICES: { slug: string; name: string; kind: string }[] = [
  { slug: "kilnrack-compute", name: "Kilnrack Compute", kind: "Compute" },
  { slug: "louverhook-fn", name: "Louverhook Functions", kind: "Serverless" },
  { slug: "paverkiln-db", name: "Paverkiln DB", kind: "Database" },
  { slug: "turntableweir-edge", name: "Turntableweir Edge", kind: "CDN & DNS" },
  { slug: "heddlepin-ai", name: "Heddlepin AI API", kind: "AI" },
  { slug: "scaffoldpin-ci", name: "Scaffoldpin CI", kind: "CI" },
  { slug: "clochepane-logs", name: "Clochepane Logs", kind: "Observability" },
  { slug: "letterchute-mail", name: "Letterchute Mail", kind: "Email" },
  { slug: "joinerbench-git", name: "Joinerbench Git", kind: "Source hosting" },
  { slug: "chalksign-dns", name: "Chalksign DNS", kind: "Domains" },
  { slug: "rulerbench-ui", name: "Rulerbench UI", kind: "Design" },
];

/**
 * Fictional example accounts. The app has no connection to any bank, card
 * issuer or payment provider; every row is generated locally or imported from
 * a CSV in this app's generic format.
 */
export const ACCOUNTS: {
  slug: string;
  name: string;
  institution: string;
  kind: "checking" | "credit" | "wallet";
  last4: string;
  defaultScope: "personal" | "business";
}[] = [
  {
    slug: "reedsluice-checking",
    name: "Reedsluice Checking",
    institution: "Reedsluice Credit Union · fictional",
    kind: "checking",
    last4: "0101",
    defaultScope: "personal",
  },
  {
    slug: "vellumfield-card",
    name: "Vellumfield Card",
    institution: "Vellumfield Card Co. · fictional",
    kind: "credit",
    last4: "0202",
    defaultScope: "personal",
  },
  {
    slug: "pebbleknot-wallet",
    name: "Pebbleknot Wallet",
    institution: "Pebbleknot Pay · fictional",
    kind: "wallet",
    last4: "0505",
    defaultScope: "personal",
  },
  {
    slug: "workshop-checking",
    name: "Workshop Operating",
    institution: "Lintelhook Commercial Bank · fictional",
    kind: "checking",
    last4: "0303",
    defaultScope: "business",
  },
  {
    slug: "workshop-card",
    name: "Workshop Card",
    institution: "Lintelhook Commercial Bank · fictional",
    kind: "credit",
    last4: "0404",
    defaultScope: "business",
  },
];

/** Rules the demo user "remembered" before the data window. */
export const SEED_RULES: {
  merchant: string;
  account: string | null;
  scope: "personal" | "business";
  category: string;
  project: string | null;
  service: string | null;
}[] = [
  {
    merchant: "KILNRACK COMPUTE",
    account: "workshop-card",
    scope: "business",
    category: "cloud",
    project: "shared-overhead",
    service: "kilnrack-compute",
  },
  {
    merchant: "LOUVERHOOK FUNCTIONS",
    account: null,
    scope: "business",
    category: "cloud",
    project: "jackdawpin-search",
    service: "louverhook-fn",
  },
  {
    merchant: "PAVERKILN DB",
    account: null,
    scope: "business",
    category: "cloud",
    project: "bollardhook-billing",
    service: "paverkiln-db",
  },
  {
    merchant: "TURNTABLEWEIR EDGE",
    account: null,
    scope: "business",
    category: "cloud",
    project: "shared-overhead",
    service: "turntableweir-edge",
  },
  {
    merchant: "HEDDLEPIN AI",
    account: null,
    scope: "business",
    category: "ai",
    project: "wrenhook-bot",
    service: "heddlepin-ai",
  },
  {
    merchant: "SCAFFOLDPIN CI",
    account: null,
    scope: "business",
    category: "software",
    project: "shared-overhead",
    service: "scaffoldpin-ci",
  },
  {
    merchant: "CLOCHEPANE LOGS",
    account: null,
    scope: "business",
    category: "software",
    project: "bobweight-metrics",
    service: "clochepane-logs",
  },
  {
    merchant: "LETTERCHUTE MAIL",
    account: null,
    scope: "business",
    category: "software",
    project: "taperpin-web",
    service: "letterchute-mail",
  },
  {
    merchant: "JOINERBENCH GIT",
    account: "workshop-card",
    scope: "business",
    category: "software",
    project: "shared-overhead",
    service: "joinerbench-git",
  },
  {
    merchant: "CHALKSIGN DNS",
    account: null,
    scope: "business",
    category: "software",
    project: "shared-overhead",
    service: "chalksign-dns",
  },
  {
    merchant: "RULERBENCH UI",
    account: "vellumfield-card",
    scope: "personal",
    category: "software",
    project: null,
    service: "rulerbench-ui",
  },
];

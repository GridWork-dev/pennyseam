/** Pure view logic, kept out of components so it can be unit-tested. */
import type { Project, Rule, Scope, ScopeFilter, Subscription } from "../shared/types.ts";
import { monthRangeDates } from "./format.ts";

/**
 * Overview category and merchant drill-downs carry the same YYYY-MM window
 * shown on the dashboard so the Transactions net figure matches to the cent.
 */
export function overviewDrilldown(
  filter: Record<string, string | number>,
  fromMonth: string,
  toMonth: string,
): Record<string, string | number> {
  return { ...filter, ...monthRangeDates(fromMonth, toMonth) };
}

/**
 * Dev spend is business-only, so a drill-down into transactions must switch the
 * global scope to business; otherwise a persisted "personal" scope hides every row.
 * Carries the active month window so the list sum matches the clicked bar.
 */
export function devSpendDrilldown(
  key: "serviceId" | "projectId",
  id: number | string,
  range?: { from: string; to: string },
): { scope: ScopeFilter; path: string; params: Record<string, string> } {
  const dates = range ? monthRangeDates(range.from, range.to) : {};
  return { scope: "business", path: "/transactions", params: { [key]: String(id), ...dates } };
}

/** Transaction-list params to keep when the scope changes: everything but paging. */
export function paramsWithoutPaging(params: URLSearchParams): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of params) if (k !== "offset" && v !== "") out[k] = v;
  return out;
}

/**
 * Project choices for a line: active projects, plus the line's current project
 * if it has since been archived, so an old charge shows its real project.
 */
export function projectOptions(
  projects: readonly Project[],
  currentProjectId: number | null,
): { id: number; label: string; archived: boolean }[] {
  const options = projects
    .filter((p) => p.active)
    .map((p) => ({ id: p.id, label: p.name, archived: false }));
  const current = projects.find((p) => p.id === currentProjectId);
  if (current && !current.active) {
    options.push({ id: current.id, label: `${current.name} (archived)`, archived: true });
  }
  return options;
}

/** A subscription's cost in the selected scope (its share of a mixed charge). */
export function subscriptionCost(
  sub: Subscription,
  scope: ScopeFilter,
): { amountCents: number; monthlyCents: number } {
  if (scope === "combined") {
    return { amountCents: sub.currentAmountCents, monthlyCents: sub.monthlyEquivalentCents };
  }
  return sub.shares[scope as Scope];
}

export function subscriptionInScope(sub: Subscription, scope: ScopeFilter): boolean {
  return scope === "combined" || subscriptionCost(sub, scope).amountCents > 0;
}

/** Exact annual cost in the selected scope (annual plans keep their exact price, not monthly × 12). */
export function subscriptionAnnualCents(sub: Subscription, scope: ScopeFilter): number {
  const { amountCents } = subscriptionCost(sub, scope);
  return sub.cadence === "annual" ? amountCents : amountCents * 12;
}

/** "demo seed", or who last set the rule and when ("you · updated 2026-12-16"). */
export function ruleProvenance(rule: Rule): string {
  if (rule.origin === "demo-seed") return "demo seed";
  const day = rule.updatedAt.slice(0, 10);
  return rule.updatedAt !== rule.createdAt ? `you · updated ${day}` : `you · created ${day}`;
}

/**
 * The usage-based average is computed over whole charges, so it is only shown
 * where it means what it says: in the combined view, or for a subscription
 * that sits entirely in the selected scope.
 */
export function showAverage(sub: Subscription, scope: ScopeFilter): boolean {
  return sub.pricing === "variable" && (scope === "combined" || sub.scope !== "mixed");
}

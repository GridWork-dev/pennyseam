import { describe, expect, test } from "bun:test";
import type { Project, Rule, Subscription } from "../src/shared/types.ts";
import {
  centsToInput,
  lastMonths,
  localToday,
  monthLabel,
  monthRangeDates,
  parseDollars,
} from "../src/web/format.ts";
import { href } from "../src/web/state.tsx";
import {
  devSpendDrilldown,
  overviewDrilldown,
  paramsWithoutPaging,
  projectOptions,
  ruleProvenance,
  subscriptionCost,
  subscriptionInScope,
} from "../src/web/view-helpers.ts";

describe("format helpers", () => {
  test("parseDollars accepts what people type, including .50", () => {
    expect(parseDollars(".50")).toBe(50);
    expect(parseDollars("$1,234.5")).toBe(123450);
    expect(parseDollars("$1,234,567.89")).toBe(123456789);
    expect(parseDollars("-0.07")).toBe(-7);
    expect(parseDollars("12.")).toBe(1200);
    expect(Object.is(parseDollars("-0.00"), 0)).toBe(true);
    for (const bad of [".", "", "1.234", "abc", "1e3", "12,34", "1,23", ",50", "(12.34)"]) {
      expect(parseDollars(bad)).toBeNull();
    }
  });
  test("centsToInput round-trips through parseDollars", () => {
    for (const c of [0, 5, 50, 1999, 123456, -4450]) expect(parseDollars(centsToInput(c))).toBe(c);
  });
  test("month helpers", () => {
    expect(lastMonths("2026-02", 3)).toEqual(["2025-12", "2026-01", "2026-02"]);
    expect(monthLabel("2026-03")).toBe("Mar 2026");
    expect(monthRangeDates("2024-02", "2024-02")).toEqual({
      from: "2024-02-01",
      to: "2024-02-29",
    });
    expect(localToday(new Date(2026, 11, 31, 20, 30))).toBe("2026-12-31");
    expect(href("/transactions", { q: "a b", offset: undefined })).toBe("#/transactions?q=a+b");
  });
});

const project = (id: number, active: boolean): Project => ({
  id,
  slug: `p${id}`,
  name: `P${id}`,
  color: "#000000",
  isOverhead: false,
  active,
  sortOrder: id,
});

describe("view helpers", () => {
  test("dev spend and overview drill-downs carry the shown date window", () => {
    expect(devSpendDrilldown("serviceId", 7, { from: "2026-01", to: "2026-12" })).toEqual({
      scope: "business",
      path: "/transactions",
      params: { serviceId: "7", from: "2026-01-01", to: "2026-12-31" },
    });
    expect(overviewDrilldown({ categoryId: 3 }, "2026-01", "2026-02")).toEqual({
      categoryId: 3,
      from: "2026-01-01",
      to: "2026-02-28",
    });
  });

  test("a scope change drops paging but keeps filters and the open charge", () => {
    expect(paramsWithoutPaging(new URLSearchParams("q=x&offset=100&open=4&projectId="))).toEqual({
      q: "x",
      open: "4",
    });
  });

  test("an archived project stays visible on the charge that uses it", () => {
    const projects = [project(1, true), project(2, false), project(3, false)];
    expect(projectOptions(projects, 2).map((o) => o.label)).toEqual(["P1", "P2 (archived)"]);
    expect(projectOptions(projects, 1).map((o) => o.label)).toEqual(["P1"]);
    expect(projectOptions(projects, null).map((o) => o.label)).toEqual(["P1"]);
  });

  test("scoped subscription cost uses the share and adds up", () => {
    const sub = {
      currentAmountCents: 1799,
      monthlyEquivalentCents: 1799,
      shares: {
        personal: { amountCents: 1000, monthlyCents: 1000 },
        business: { amountCents: 799, monthlyCents: 799 },
      },
    } as Subscription;
    expect(
      subscriptionCost(sub, "personal").monthlyCents +
        subscriptionCost(sub, "business").monthlyCents,
    ).toBe(subscriptionCost(sub, "combined").monthlyCents);
    const personalOnly = {
      ...sub,
      shares: { personal: sub.shares.personal, business: { amountCents: 0, monthlyCents: 0 } },
    } as Subscription;
    expect(subscriptionInScope(personalOnly, "business")).toBe(false);
    expect(subscriptionInScope(personalOnly, "personal")).toBe(true);
  });

  test("rule provenance names who last set the rule", () => {
    const base = {
      origin: "user",
      createdAt: "2026-12-01T00:00:00Z",
      updatedAt: "2026-12-01T00:00:00Z",
    } as Rule;
    expect(ruleProvenance(base)).toBe("you · created 2026-12-01");
    expect(ruleProvenance({ ...base, updatedAt: "2026-12-16T10:00:00Z" })).toBe(
      "you · updated 2026-12-16",
    );
    expect(ruleProvenance({ ...base, origin: "demo-seed" })).toBe("demo seed");
  });
});

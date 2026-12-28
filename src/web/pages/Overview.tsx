import type { ReactNode } from "react";
import type { DashboardResponse } from "../../shared/types.ts";
import { get } from "../api.ts";
import { type BarSeries, MonthlyBars, RankedBars } from "../components/charts.tsx";
import { Card, ErrorNote, Money, Skeleton, Stat } from "../components/ui.tsx";
import { formatCents, monthLabel } from "../format.ts";
import { href, navigate, useApp, useFetch } from "../state.tsx";
import { overviewDrilldown } from "../view-helpers.ts";

export function Overview(): ReactNode {
  const { scope, revision } = useApp();
  const { data, error } = useFetch(`dash:${scope}:${revision}`, () =>
    get<DashboardResponse>("/api/dashboard", { scope }),
  );
  if (error) return <ErrorNote message={error.message} />;
  if (!data) return <Skeleton rows={6} />;

  const series: BarSeries[] =
    scope === "combined"
      ? [
          { key: "personal", label: "Personal", colorVar: "--gt-series-1" },
          { key: "business", label: "Business", colorVar: "--gt-series-2" },
        ]
      : scope === "personal"
        ? [{ key: "personal", label: "Personal", colorVar: "--gt-series-1" }]
        : [{ key: "business", label: "Business", colorVar: "--gt-series-2" }];
  const months = data.months.map((m) => m.month);
  const values = {
    personal: data.months.map((m) => m.personalSpendCents),
    business: data.months.map((m) => m.businessSpendCents),
  };
  const monthsCount = Math.max(data.months.length, 1);
  const scopeName = scope === "combined" ? "personal + business" : scope;

  return (
    <div className="page">
      <div className="stats">
        <Stat
          label="Spending"
          value={<Money cents={data.spendCents} />}
          hint={`${formatCents(Math.round(data.spendCents / monthsCount))} / mo avg · ${monthsCount} ${monthsCount === 1 ? "month" : "months"}`}
        />
        <Stat label="Income" value={<Money cents={data.incomeCents} />} hint={scopeName} />
        <Stat
          label="Net"
          value={<Money cents={data.netCents} signed />}
          tone={data.netCents >= 0 ? "good" : "bad"}
          hint={`${monthLabel(data.from)} – ${monthLabel(data.to)}`}
        />
        <Stat
          label="Recurring"
          value={<Money cents={data.subscriptionMonthlyCents} />}
          hint={`${data.activeSubscriptions} active · per month`}
        />
      </div>

      <Card
        title="Monthly spending"
        action={
          <span className="muted small">
            Transfers between your own accounts ({formatCents(data.transferCents)}) are not counted
          </span>
        }
      >
        <MonthlyBars
          months={months}
          series={series}
          values={values}
          ariaLabel={`Monthly spending, ${scopeName}`}
        />
      </Card>

      <div className="grid-2">
        <Card
          title="Where it went"
          action={
            <a className="link-btn" href={href("/transactions")}>
              All transactions →
            </a>
          }
        >
          <RankedBars
            rows={data.byCategory.slice(0, 9).map((c) => ({
              key: c.categoryId,
              label: c.name,
              cents: c.spendCents,
            }))}
            onSelect={(k) =>
              navigate("/transactions", overviewDrilldown({ categoryId: k }, data.from, data.to))
            }
            emptyText="No spending in this range."
          />
        </Card>
        <Card title="Top merchants">
          <RankedBars
            rows={data.topMerchants.map((m) => ({
              key: m.merchantKey,
              label: (
                <>
                  {m.label} <span className="muted small">· {m.count}</span>
                </>
              ),
              cents: m.spendCents,
            }))}
            onSelect={(k) =>
              navigate(
                "/transactions",
                overviewDrilldown({ merchantKey: String(k) }, data.from, data.to),
              )
            }
          />
        </Card>
      </div>

      <div className="grid-2">
        <Card title="Needs a look">
          <ul className="checklist">
            <li>
              <a href={href("/alerts")}>
                <strong>{data.openAlerts}</strong> open subscription alert
                {data.openAlerts === 1 ? "" : "s"}
              </a>
            </li>
            <li>
              <a href={href("/transactions", { source: "manual" })}>
                <strong>{data.manualCount}</strong> charges you corrected or split
              </a>
            </li>
            <li>
              <a href={href("/dev-spend")}>Dev spend by service and project →</a>
            </li>
          </ul>
        </Card>
        <Card title="How totals are counted">
          <ul className="notes">
            <li>Each imported charge is stored once, as integer cents, and never edited.</li>
            <li>
              Your corrections and splits sit on top; their lines always add up to the charge.
            </li>
            <li>
              Combined spending, income, net and recurring totals equal personal plus business
              (transfers are the exception and show the larger side). Card payments and owner draws
              are transfers, not spending.
            </li>
            <li>
              Refunds in an expense category reduce spending; money in without a known category
              counts as Other income, never as negative spending.
            </li>
          </ul>
        </Card>
      </div>
    </div>
  );
}

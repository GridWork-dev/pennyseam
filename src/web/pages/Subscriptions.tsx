import { type ReactNode, useState } from "react";
import type { Alert, AlertKind, Subscription } from "../../shared/types.ts";
import { ApiError, get, send } from "../api.ts";
import { PriceSteps } from "../components/charts.tsx";
import {
  Card,
  Empty,
  ErrorNote,
  Money,
  ScopeBadge,
  Segmented,
  Skeleton,
  Stat,
} from "../components/ui.tsx";
import { dateLabel, formatCents, localToday } from "../format.ts";
import { href, useApp, useFetch, useLookups } from "../state.tsx";
import {
  showAverage,
  subscriptionAnnualCents,
  subscriptionCost,
  subscriptionInScope,
} from "../view-helpers.ts";

export function Subscriptions(): ReactNode {
  const { scope, revision, refresh, toast, meta } = useApp();
  const look = useLookups();
  const [busy, setBusy] = useState<number | null>(null);
  const { data, error } = useFetch(`subs:${revision}`, () =>
    get<{ subscriptions: Subscription[] }>("/api/subscriptions"),
  );
  if (error) return <ErrorNote message={error.message} />;
  if (!data) return <Skeleton rows={8} />;
  const end = meta.dataRange?.to ?? new Date().toISOString().slice(0, 10);
  // Mixed subscriptions count only their personal or business share, so the
  // scoped totals here match the Overview and add up to the combined figure.
  const subs = data.subscriptions.filter((s) => subscriptionInScope(s, scope));
  const active = subs.filter((s) => s.status === "active" && !s.lapsed);
  const cancelled = subs.filter((s) => s.status === "cancelled").length;
  const lapsed = subs.filter((s) => s.status === "active" && s.lapsed).length;
  const monthly = active.reduce((acc, s) => acc + subscriptionCost(s, scope).monthlyCents, 0);
  const annual = active.reduce((acc, s) => acc + subscriptionAnnualCents(s, scope), 0);
  const raised = subs.filter((s) => s.prices.length > 1).length;

  const setStatus = async (s: Subscription, status: "active" | "cancelled"): Promise<void> => {
    setBusy(s.id);
    try {
      const payload = status === "cancelled" ? { status, cancelledOn: localToday() } : { status };
      const res = await send<{ alertsCreated: number }>(
        "PATCH",
        `/api/subscriptions/${s.id}`,
        payload,
      );
      toast(
        status === "cancelled"
          ? `Marked ${s.displayName} cancelled. Any later charge will raise an alert.${res.alertsCreated ? ` ${res.alertsCreated} new alert(s).` : ""}`
          : `${s.displayName} is active again.`,
      );
      refresh();
    } catch (e) {
      toast(e instanceof ApiError ? e.message : String(e), "error");
    } finally {
      setBusy(null);
    }
  };

  const activeHint =
    lapsed > 0 ? `${cancelled} cancelled · ${lapsed} no longer seen` : `${cancelled} cancelled`;

  return (
    <div className="page">
      <div className="stats">
        <Stat
          label="Recurring per month"
          value={<Money cents={monthly} />}
          hint="annual plans ÷ 12"
        />
        <Stat label="Per year" value={<Money cents={annual} />} hint="at current prices" />
        <Stat label="Active" value={active.length} hint={activeHint} />
        <Stat label="Price changes" value={raised} hint="fixed-price plans with a new price" />
      </div>
      <Card title="Recurring charges">
        {subs.length === 0 ? (
          <Empty title="No recurring charges detected">
            They appear after the second on-cadence charge.
          </Empty>
        ) : (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th scope="col">Service</th>
                  <th scope="col" className="hide-sm">
                    Cadence
                  </th>
                  <th scope="col" className="num">
                    Price
                  </th>
                  <th scope="col" className="hide-md">
                    Price history
                  </th>
                  <th scope="col" className="hide-sm">
                    Next expected
                  </th>
                  <th scope="col">
                    <span className="sr-only">Status</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {subs.map((s) => (
                  <tr key={s.id} className={s.status === "cancelled" || s.lapsed ? "dim" : ""}>
                    <td>
                      <a
                        href={href("/transactions", {
                          merchantKey: s.merchantKey,
                          accountId: s.accountId,
                        })}
                      >
                        <strong>{s.displayName}</strong>
                      </a>
                      <div className="small muted">
                        <ScopeBadge scope={s.scope} /> {look.account(s.accountId)} · since{" "}
                        {dateLabel(s.firstChargedOn)}
                      </div>
                    </td>
                    <td className="hide-sm">
                      {s.cadence === "monthly" ? "Monthly" : "Yearly"}
                      {s.pricing === "variable" && <div className="small muted">usage-based</div>}
                    </td>
                    <td className="num">
                      <Money cents={subscriptionCost(s, scope).amountCents} />
                      {scope !== "combined" && s.scope === "mixed" && (
                        <div className="small muted">
                          {scope} share of {formatCents(s.currentAmountCents)}
                        </div>
                      )}
                      {s.pricing === "variable"
                        ? showAverage(s, scope) && (
                            <div className="small muted">
                              avg {formatCents(s.averageAmountCents)}
                            </div>
                          )
                        : s.cadence === "annual" && (
                            <div className="small muted">
                              {formatCents(subscriptionCost(s, scope).monthlyCents)}/mo
                            </div>
                          )}
                    </td>
                    <td className="hide-md">
                      {s.pricing === "fixed" ? (
                        <div className="price-cell">
                          <PriceSteps points={s.prices} endDate={end} />
                          {s.prices.length > 1 && (
                            <span className="small">
                              {s.prices
                                .slice(1)
                                .map(
                                  (p) =>
                                    `${formatCents(p.previousAmountCents ?? 0)} → ${formatCents(p.amountCents)} (${dateLabel(p.effectiveOn)})`,
                                )
                                .join("; ")}
                            </span>
                          )}
                        </div>
                      ) : (
                        <span className="muted small">varies with usage</span>
                      )}
                    </td>
                    <td className="hide-sm nowrap">
                      {s.status === "cancelled" ? (
                        <span className="muted">
                          cancelled {s.cancelledOn ? dateLabel(s.cancelledOn) : ""}
                        </span>
                      ) : s.lapsed ? (
                        <span className="muted">No longer seen</span>
                      ) : (
                        dateLabel(s.nextExpectedOn)
                      )}
                    </td>
                    <td className="right">
                      {s.status === "active" ? (
                        <button
                          type="button"
                          className="btn ghost small"
                          disabled={busy === s.id}
                          onClick={() => setStatus(s, "cancelled")}
                        >
                          Mark cancelled
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="btn ghost small"
                          disabled={busy === s.id}
                          onClick={() => setStatus(s, "active")}
                        >
                          Reactivate
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}

const KIND_LABEL: Record<AlertKind, string> = {
  new_subscription: "New subscription",
  price_increase: "Price increase",
  unexpected_renewal: "Unexpected renewal",
};

function alertKindLabel(a: Alert): string {
  if (a.kind === "unexpected_renewal" && a.title.startsWith("Annual renewal:")) {
    return "Annual renewal";
  }
  return KIND_LABEL[a.kind];
}

export function Alerts(): ReactNode {
  const { revision, refresh, toast } = useApp();
  const [state, setState] = useState<"open" | "dismissed" | "all">("open");
  const { data, error } = useFetch(`alerts:${state}:${revision}`, () =>
    get<{ alerts: Alert[] }>("/api/alerts", { state }),
  );

  const dismiss = async (a: Alert, dismissed: boolean): Promise<void> => {
    try {
      await send("POST", `/api/alerts/${a.id}/dismiss`, { dismissed });
      refresh();
    } catch (e) {
      toast(e instanceof ApiError ? e.message : String(e), "error");
    }
  };
  const dismissAll = async (): Promise<void> => {
    try {
      const res = await send<{ dismissed: number }>("POST", "/api/alerts/dismiss-all", {
        dismissed: true,
      });
      toast(`Dismissed ${res.dismissed} alert${res.dismissed === 1 ? "" : "s"}.`);
      refresh();
    } catch (e) {
      toast(e instanceof ApiError ? e.message : String(e), "error");
    }
  };

  return (
    <div className="page">
      <Card
        title="Subscription alerts"
        action={
          <div className="row-gap">
            <Segmented
              label="Alert state"
              value={state}
              onChange={setState}
              options={[
                { value: "open", label: "Open" },
                { value: "dismissed", label: "Dismissed" },
                { value: "all", label: "All" },
              ]}
            />
            {state === "open" && data && data.alerts.length > 0 && (
              <button type="button" className="btn ghost small" onClick={dismissAll}>
                Dismiss all
              </button>
            )}
          </div>
        }
      >
        <p className="muted small">
          Raised in the app when an import shows a new recurring charge, a higher price on a
          fixed-price plan, an annual renewal, or a charge after you marked a subscription
          cancelled. Nothing is sent anywhere.
        </p>
        {error && <ErrorNote message={error.message} />}
        {!data && !error && <Skeleton rows={4} />}
        {data && data.alerts.length === 0 && (
          <Empty title={state === "open" ? "All clear" : "No alerts"}>
            {state === "open" ? "No open alerts." : "Nothing to show."}
          </Empty>
        )}
        {data && data.alerts.length > 0 && (
          <ul className="alerts">
            {data.alerts.map((a) => (
              <li key={a.id} className={`alert kind-${a.kind} ${a.dismissedAt ? "dim" : ""}`}>
                <span className="alert-icon" aria-hidden="true">
                  {a.kind === "price_increase" ? "↑" : a.kind === "new_subscription" ? "+" : "↻"}
                </span>
                <div className="alert-body">
                  <div className="alert-kind">{alertKindLabel(a)}</div>
                  <strong>{a.title}</strong>
                  <div className="small">{a.detail}</div>
                  <div className="small muted">
                    {dateLabel(a.occurredOn)} ·{" "}
                    <a href={href("/transactions", { open: a.transactionId })}>View charge</a>
                  </div>
                </div>
                <div className="alert-side">
                  <Money cents={a.amountCents} />
                  <button
                    type="button"
                    className="btn ghost small"
                    onClick={() => dismiss(a, !a.dismissedAt)}
                  >
                    {a.dismissedAt ? "Reopen" : "Dismiss"}
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}

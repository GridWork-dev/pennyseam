import { type ReactNode, useEffect, useRef, useState } from "react";
import type { TransactionList, TransactionSummary } from "../../shared/types.ts";
import { get } from "../api.ts";
import {
  Card,
  Empty,
  ErrorNote,
  Money,
  ScopeBadge,
  Skeleton,
  SourceBadge,
  Swatch,
} from "../components/ui.tsx";
import { dateLabel } from "../format.ts";
import { navigate, type Route, useApp, useFetch, useLookups } from "../state.tsx";
import { paramsWithoutPaging } from "../view-helpers.ts";
import { TransactionDrawer } from "./TransactionDrawer.tsx";

const PAGE = 50;
const FILTER_KEYS = [
  "q",
  "merchantKey",
  "accountId",
  "categoryId",
  "projectId",
  "serviceId",
  "source",
  "from",
  "to",
] as const;

export function Transactions(props: { route: Route }): ReactNode {
  const { scope, revision, meta } = useApp();
  const look = useLookups();
  const p = props.route.params;
  const filters = Object.fromEntries(FILTER_KEYS.map((k) => [k, p.get(k) ?? ""])) as Record<
    (typeof FILTER_KEYS)[number],
    string
  >;
  const offset = Number(p.get("offset") ?? "0") || 0;
  const open = Number(p.get("open") ?? "0") || null;
  const [q, setQ] = useState(filters.q);
  useEffect(() => setQ(filters.q), [filters.q]);
  // A new scope changes the result set; stay on page one.
  const lastScope = useRef(scope);
  useEffect(() => {
    if (lastScope.current === scope) return;
    lastScope.current = scope;
    if (offset > 0) navigate("/transactions", paramsWithoutPaging(props.route.params));
  }, [scope, offset, props.route.params]);

  const key = `txns:${scope}:${props.route.params.toString()}:${revision}`;
  const { data, error, loading } = useFetch(key, () =>
    get<TransactionList>("/api/transactions", { scope, ...filters, limit: PAGE, offset }),
  );

  const setFilter = (k: string, v: string): void => {
    const next: Record<string, string> = { ...filters, [k]: v };
    navigate("/transactions", next);
  };
  const openTxn = (id: number | null): void => {
    const next: Record<string, string | number | undefined> = {
      ...filters,
      offset: offset || undefined,
    };
    if (id !== null) next.open = id;
    navigate("/transactions", next);
  };
  const activeFilters = FILTER_KEYS.filter((k) => filters[k] !== "").length;

  return (
    <div className="page">
      <Card>
        <form
          className="filters"
          onSubmit={(e) => {
            e.preventDefault();
            setFilter("q", q.trim());
          }}
        >
          <label className="field grow">
            <span>Search</span>
            <input
              type="search"
              value={q}
              maxLength={80}
              placeholder="Merchant or description"
              onChange={(e) => setQ(e.target.value)}
              onBlur={() => q.trim() !== filters.q && setFilter("q", q.trim())}
            />
          </label>
          <label className="field">
            <span>Account</span>
            <select
              value={filters.accountId}
              onChange={(e) => setFilter("accountId", e.target.value)}
            >
              <option value="">All accounts</option>
              {meta.accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>Category</span>
            <select
              value={filters.categoryId}
              onChange={(e) => setFilter("categoryId", e.target.value)}
            >
              <option value="">All categories</option>
              {meta.categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>Project</span>
            <select
              value={filters.projectId}
              onChange={(e) => setFilter("projectId", e.target.value)}
            >
              <option value="">All projects</option>
              {meta.projects.map((pr) => (
                <option key={pr.id} value={pr.id}>
                  {pr.name}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>Classified by</span>
            <select value={filters.source} onChange={(e) => setFilter("source", e.target.value)}>
              <option value="">Anything</option>
              <option value="default">Account default</option>
              <option value="rule">Rule</option>
              <option value="manual">Edited or split</option>
              <option value="split">Split only</option>
            </select>
          </label>
          <label className="field">
            <span>From</span>
            <input
              type="date"
              value={filters.from}
              onChange={(e) => setFilter("from", e.target.value)}
            />
          </label>
          <label className="field">
            <span>To</span>
            <input
              type="date"
              value={filters.to}
              onChange={(e) => setFilter("to", e.target.value)}
            />
          </label>
          {activeFilters > 0 && (
            <button type="button" className="btn ghost" onClick={() => navigate("/transactions")}>
              Clear ({activeFilters})
            </button>
          )}
        </form>
      </Card>

      <Card
        title={
          data ? (
            <>
              {data.total.toLocaleString("en-US")} transaction{data.total === 1 ? "" : "s"}{" "}
              {filters.merchantKey && <span className="badge">{filters.merchantKey}</span>}{" "}
              <span className="muted small">
                · {data.lineFiltered ? "matching lines net" : "net"}{" "}
                <Money cents={data.sumCents} signed />
              </span>
            </>
          ) : (
            "Transactions"
          )
        }
        action={loading && data ? <span className="muted small">Updating…</span> : undefined}
      >
        {error && <ErrorNote message={error.message} details={error.details} />}
        {!data && !error && <Skeleton rows={10} />}
        {data && data.items.length === 0 && (
          <Empty title="No transactions match">Try clearing a filter or switching scope.</Empty>
        )}
        {data && data.items.length > 0 && (
          <>
            <div className="table-wrap">
              <table className="data-table txns">
                <thead>
                  <tr>
                    <th scope="col" className="hide-sm">
                      Date
                    </th>
                    <th scope="col">Description</th>
                    <th scope="col" className="hide-sm">
                      Classification
                    </th>
                    <th scope="col" className="hide-md">
                      Account
                    </th>
                    <th scope="col" className="num">
                      Amount
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {data.items.map((t) => (
                    <Row
                      key={t.id}
                      t={t}
                      look={look}
                      partial={data.lineFiltered && t.matchedCents !== t.amountCents}
                      onOpen={() => openTxn(t.id)}
                    />
                  ))}
                </tbody>
              </table>
            </div>
            <nav className="pager" aria-label="Pages">
              <button
                type="button"
                className="btn ghost"
                disabled={offset === 0}
                onClick={() =>
                  navigate("/transactions", {
                    ...filters,
                    offset: Math.max(offset - PAGE, 0) || undefined,
                  })
                }
              >
                ← Newer
              </button>
              <span className="muted small">
                {offset + 1}–{Math.min(offset + PAGE, data.total)} of {data.total}
              </span>
              <button
                type="button"
                className="btn ghost"
                disabled={offset + PAGE >= data.total}
                onClick={() => navigate("/transactions", { ...filters, offset: offset + PAGE })}
              >
                Older →
              </button>
            </nav>
          </>
        )}
      </Card>
      {open !== null && <TransactionDrawer id={open} onClose={() => openTxn(null)} />}
    </div>
  );
}

function Row(props: {
  t: TransactionSummary;
  look: ReturnType<typeof useLookups>;
  /** Only some of this charge's lines match the filters: show the matching share. */
  partial: boolean;
  onOpen: () => void;
}): ReactNode {
  const { t, look } = props;
  const first = t.lines[0];
  const scopes = new Set(t.lines.map((l) => l.scope));
  return (
    <tr className="clickable">
      <td className="hide-sm nowrap">{dateLabel(t.postedOn)}</td>
      <td>
        <button type="button" className="row-link" onClick={props.onOpen}>
          {t.description}
        </button>
        <div className="show-sm small muted">
          {dateLabel(t.postedOn)} · {first ? look.category(first.categoryId) : ""} ·{" "}
          {look.account(t.accountId)}
        </div>
      </td>
      <td className="hide-sm">
        <div className="cls">
          <ScopeBadge scope={scopes.size > 1 ? "mixed" : (first?.scope ?? "personal")} />
          <span>
            {t.lines.length > 1
              ? `${t.lines.length} lines`
              : first
                ? look.category(first.categoryId)
                : ""}
          </span>
          {first && first.projectId !== null && t.lines.length === 1 && (
            <span className="muted">
              <Swatch color={look.projectColor(first.projectId)} />
              {look.project(first.projectId)}
            </span>
          )}
          <SourceBadge source={t.source} />
        </div>
      </td>
      <td className="hide-md muted">{look.account(t.accountId)}</td>
      <td className="num">
        {props.partial ? (
          <>
            <Money cents={t.matchedCents} signed />
            <div className="small muted">
              of <Money cents={t.amountCents} />
            </div>
          </>
        ) : (
          <Money cents={t.amountCents} signed />
        )}
      </td>
    </tr>
  );
}

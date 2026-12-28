import { type ReactNode, useState } from "react";
import { APP } from "../../shared/brand.ts";
import type { DevSpendResponse, DevSpendSummary } from "../../shared/types.ts";
import { get } from "../api.ts";
import { MonthlyBars, RankedBars } from "../components/charts.tsx";
import { Card, ErrorNote, Money, Segmented, Skeleton, Stat, Swatch } from "../components/ui.tsx";
import { formatCents, lastMonths, monthLabel } from "../format.ts";
import { navigate, useApp, useFetch } from "../state.tsx";
import { devSpendDrilldown } from "../view-helpers.ts";

type Range = "3" | "6" | "12";

export function DevSpend(): ReactNode {
  const { meta, revision } = useApp();
  const end = (meta.dataRange?.to ?? new Date().toISOString()).slice(0, 7);
  const [range, setRange] = useState<Range>("12");
  const [spread, setSpread] = useState(false);
  const months = lastMonths(end, Number(range));
  const earliest = meta.dataRange?.from.slice(0, 7);
  const rawFrom = months[0] ?? end;
  const from = earliest && earliest > rawFrom ? earliest : rawFrom;
  const { data, error } = useFetch(`dev:${from}:${end}:${spread}:${revision}`, () =>
    get<DevSpendResponse>("/api/dev-spend", { from, to: end, allocateOverhead: spread }),
  );

  return (
    <div className="page">
      <div className="toolbar">
        <Segmented
          label="Range"
          value={range}
          onChange={setRange}
          options={[
            { value: "3", label: "3 months" },
            { value: "6", label: "6 months" },
            { value: "12", label: "12 months" },
          ]}
        />
        <label className="check">
          <input type="checkbox" checked={spread} onChange={(e) => setSpread(e.target.checked)} />
          <span>Spread shared overhead across active projects</span>
        </label>
      </div>
      {error && <ErrorNote message={error.message} />}
      {!data && !error && <Skeleton rows={6} />}
      {data && <DevSpendBody data={data} />}
      <SummaryExport months={lastMonths(end, 12).reverse()} />
    </div>
  );
}

function DevSpendBody(props: { data: DevSpendResponse }): ReactNode {
  const { data } = props;
  const { meta, setScope } = useApp();
  const drill = (key: "serviceId" | "projectId", id: string | number): void => {
    const target = devSpendDrilldown(key, id, { from: data.from, to: data.to });
    setScope(target.scope);
    navigate(target.path, target.params);
  };
  const months = data.byMonth.map((m) => m.month);
  const overhead = data.byProject.find((p) => p.isOverhead)?.cents ?? 0;
  const projectsById = new Map(meta.projects.map((p) => [p.id, p]));
  const servicesUsed = data.byService.map((s) => s.serviceId);
  const projectsUsed = data.byProject.map((p) => p.projectId);
  const cell = (s: number, p: number): number =>
    data.matrix.find((m) => m.serviceId === s && m.projectId === p)?.cents ?? 0;

  return (
    <>
      <div className="stats">
        <Stat
          label="Business dev spend"
          value={<Money cents={data.totalCents} />}
          hint={`${monthLabel(data.from)} – ${monthLabel(data.to)}`}
        />
        <Stat
          label="Per month"
          value={<Money cents={Math.round(data.totalCents / Math.max(months.length, 1))} />}
          hint={`average · ${months.length} ${months.length === 1 ? "month" : "months"}`}
        />
        <Stat
          label="Shared overhead"
          value={<Money cents={overhead} />}
          hint={data.allocateOverhead ? "spread across projects" : "not tied to one project"}
        />
        <Stat
          label="Personal, excluded"
          value={<Money cents={data.excludedPersonalCents} />}
          hint="dev services paid personally"
        />
      </div>
      <Card title="Dev spend by month">
        <MonthlyBars
          months={months}
          series={[{ key: "dev", label: "Dev spend", colorVar: "--gt-series-2" }]}
          values={{ dev: data.byMonth.map((m) => m.cents) }}
          ariaLabel="Business dev spend by month"
        />
      </Card>
      <div className="grid-2">
        <Card title="By service">
          <RankedBars
            rows={data.byService.map((s) => ({
              key: s.serviceId,
              label: (
                <>
                  {s.name} <span className="muted small">· {s.kind}</span>
                </>
              ),
              cents: s.cents,
            }))}
            onSelect={(k) => drill("serviceId", k)}
          />
        </Card>
        <Card title="By project">
          <RankedBars
            rows={data.byProject.map((p) => ({
              key: p.projectId,
              label: p.name,
              cents: p.cents,
              swatch: p.color,
            }))}
            onSelect={(k) => drill("projectId", k)}
          />
        </Card>
      </div>
      <Card title="Service × project">
        <div className="table-wrap">
          <table className="data-table compact matrix">
            <thead>
              <tr>
                <th scope="col">Service</th>
                {projectsUsed.map((pid) => (
                  <th key={pid} scope="col" className="num">
                    <span className="th-project">
                      <Swatch color={projectsById.get(pid)?.color ?? "var(--gt-missing)"} />
                      {projectsById.get(pid)?.name ?? pid}
                    </span>
                  </th>
                ))}
                <th scope="col" className="num">
                  Total
                </th>
              </tr>
            </thead>
            <tbody>
              {servicesUsed.map((sid) => {
                const svc = data.byService.find((s) => s.serviceId === sid);
                return (
                  <tr key={sid}>
                    <th scope="row">{svc?.name}</th>
                    {projectsUsed.map((pid) => {
                      const v = cell(sid, pid);
                      return (
                        <td key={pid} className={`num ${v === 0 ? "zero" : ""}`}>
                          {v === 0 ? "·" : formatCents(v)}
                        </td>
                      );
                    })}
                    <td className="num strong">{formatCents(svc?.cents ?? 0)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Card>
    </>
  );
}

function SummaryExport(props: { months: string[] }): ReactNode {
  const { revision } = useApp();
  const [month, setMonth] = useState(props.months[1] ?? props.months[0] ?? "");
  const { data, error } = useFetch(`summary:${month}:${revision}`, () =>
    get<DevSpendSummary>("/api/dev-spend/summary", { month }),
  );
  const text = data ? JSON.stringify(data, null, 2) : "";
  const download = (): void => {
    const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `${APP.slug}-dev-spend-${month}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  return (
    <Card
      title="Monthly dev-spend summary (JSON)"
      action={
        <div className="row-gap">
          <label className="field inline">
            <span className="sr-only">Month</span>
            <select value={month} onChange={(e) => setMonth(e.target.value)}>
              {props.months.map((m) => (
                <option key={m} value={m}>
                  {monthLabel(m)}
                </option>
              ))}
            </select>
          </label>
          <button type="button" className="btn small" disabled={!data} onClick={download}>
            Download JSON
          </button>
        </div>
      }
    >
      <p className="muted small">
        Business dev spend only, as totals by service and project slug. No personal lines,
        merchants, descriptions, notes, accounts or transaction ids. Saved as a local file; this app
        does not send it anywhere.
      </p>
      {error && <ErrorNote message={error.message} />}
      {data && <pre className="code">{text}</pre>}
    </Card>
  );
}

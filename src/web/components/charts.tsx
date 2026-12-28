import { type ReactNode, useLayoutEffect, useState } from "react";
import { formatCents, formatCentsCompact, monthLabel } from "../format.ts";

/** Measures an element's width; a callback ref so it re-attaches when the element remounts. */
function useWidth(): [(el: HTMLDivElement | null) => void, number] {
  const [el, setEl] = useState<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    if (!el) return;
    setWidth(Math.floor(el.getBoundingClientRect().width));
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width;
      if (w !== undefined && w > 0) setWidth(Math.floor(w));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [el]);
  return [setEl, width];
}

function niceMax(v: number): number {
  if (v <= 0) return 100;
  const pow = 10 ** Math.floor(Math.log10(v));
  for (const m of [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) if (m * pow >= v) return m * pow;
  return 10 * pow;
}

export interface BarSeries {
  key: string;
  label: string;
  /** CSS custom property holding the series colour, e.g. "--gt-series-1". */
  colorVar: string;
}

/**
 * Separates non-negative stacked bar heights from exact signed totals so a
 * net-negative refund month still adds up to the cent in the table and tooltip.
 */
export function monthlyBarTotals(
  months: readonly string[],
  series: readonly BarSeries[],
  values: Record<string, number[]>,
): { barTotals: number[]; netTotals: number[] } {
  const barTotals = months.map((_, i) =>
    series.reduce((acc, s) => acc + Math.max(values[s.key]?.[i] ?? 0, 0), 0),
  );
  const netTotals = months.map((_, i) =>
    series.reduce((acc, s) => acc + (values[s.key]?.[i] ?? 0), 0),
  );
  return { barTotals, netTotals };
}

/**
 * Monthly (optionally stacked) columns. One y-axis, recessive grid, 2px gaps
 * between stacked segments, rounded data-ends, hover tooltip per month, a
 * legend for 2+ series and a table view for exact values.
 */
export function MonthlyBars(props: {
  months: string[];
  series: BarSeries[];
  values: Record<string, number[]>;
  ariaLabel: string;
}): ReactNode {
  const [ref, measured] = useWidth();
  const width = Math.max(measured, 240);
  const [hover, setHover] = useState<number | null>(null);
  const [table, setTable] = useState(false);
  const height = 230;
  const pad = { top: 12, right: 8, bottom: 26, left: 52 };
  const innerW = Math.max(width - pad.left - pad.right, 50);
  const innerH = height - pad.top - pad.bottom;
  const { barTotals, netTotals } = monthlyBarTotals(props.months, props.series, props.values);
  const max = niceMax(Math.max(...barTotals, 0));
  const band = innerW / Math.max(props.months.length, 1);
  const barW = Math.max(Math.min(band * 0.62, 44), 4);
  const y = (v: number): number => pad.top + innerH - (v / max) * innerH;
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((t) => t * max);
  const showEvery = band < 34 ? 2 : 1;
  const hovered = hover === null ? null : props.months[hover];

  return (
    <div className="chart">
      <div className="chart-tools">
        {props.series.length > 1 && (
          <ul className="legend">
            {props.series.map((s) => (
              <li key={s.key}>
                <span
                  className={`legend-key ${s.colorVar.replace(/^--gt-/, "")}`}
                  aria-hidden="true"
                />
                {s.label}
              </li>
            ))}
          </ul>
        )}
        <button type="button" className="link-btn" onClick={() => setTable((t) => !t)}>
          {table ? "Show chart" : "Show table"}
        </button>
      </div>
      {table ? (
        <div className="table-wrap">
          <table className="data-table compact">
            <thead>
              <tr>
                <th scope="col">Month</th>
                {props.series.map((s) => (
                  <th key={s.key} scope="col" className="num">
                    {s.label}
                  </th>
                ))}
                {props.series.length > 1 && (
                  <th scope="col" className="num">
                    Total
                  </th>
                )}
              </tr>
            </thead>
            <tbody>
              {props.months.map((m, i) => (
                <tr key={m}>
                  <th scope="row">{monthLabel(m)}</th>
                  {props.series.map((s) => (
                    <td key={s.key} className="num">
                      {formatCents(props.values[s.key]?.[i] ?? 0)}
                    </td>
                  ))}
                  {props.series.length > 1 && (
                    <td className="num">{formatCents(netTotals[i] ?? 0)}</td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="chart-canvas" ref={ref}>
          {measured > 0 && (
            <svg width={width} height={height} role="img" aria-label={props.ariaLabel}>
              {ticks.map((t) => (
                <g key={t}>
                  <line
                    x1={pad.left}
                    x2={width - pad.right}
                    y1={y(t)}
                    y2={y(t)}
                    className={t === 0 ? "axis-line" : "grid-line"}
                  />
                  <text x={pad.left - 8} y={y(t) + 4} className="axis-text" textAnchor="end">
                    {formatCentsCompact(t)}
                  </text>
                </g>
              ))}
              {props.months.map((m, i) => {
                const cx = pad.left + band * i + band / 2;
                let acc = 0;
                const segs = props.series.map((s, si) => {
                  const v = Math.max(props.values[s.key]?.[i] ?? 0, 0);
                  const y0 = y(acc);
                  acc += v;
                  const y1 = y(acc);
                  const isTop = si === props.series.length - 1 || acc === barTotals[i];
                  const h = Math.max(y0 - y1 - (si > 0 ? 2 : 0), 0);
                  if (v === 0 || h <= 0) return null;
                  return (
                    <rect
                      key={s.key}
                      x={cx - barW / 2}
                      y={y1}
                      width={barW}
                      height={h}
                      rx={isTop ? 4 : 1}
                      className={`bar ${s.colorVar.replace(/^--gt-/, "")}`}
                    />
                  );
                });
                return (
                  <g key={m} className={hover === i ? "bar-group hot" : "bar-group"}>
                    {segs}
                    {i % showEvery === 0 && (
                      <text x={cx} y={height - 8} className="axis-text" textAnchor="middle">
                        {monthLabel(m, true)}
                      </text>
                    )}
                    {/* biome-ignore lint/a11y/noStaticElementInteractions: pointer-only hover target; the "Show table" view carries the same values for keyboard and screen-reader users */}
                    <rect
                      x={pad.left + band * i}
                      y={pad.top}
                      width={band}
                      height={innerH}
                      className="hit"
                      onMouseEnter={() => setHover(i)}
                      onMouseLeave={() => setHover(null)}
                    >
                      <title>
                        {`${monthLabel(m)}: ${props.series
                          .map((s) => `${s.label} ${formatCents(props.values[s.key]?.[i] ?? 0)}`)
                          .join(
                            ", ",
                          )}${props.series.length > 1 ? `, Total ${formatCents(netTotals[i] ?? 0)}` : ""}`}
                      </title>
                    </rect>
                  </g>
                );
              })}
            </svg>
          )}
          {hovered && hover !== null && (
            <div
              className="tooltip"
              style={{
                left: Math.min(Math.max(pad.left + band * hover + band / 2, 90), width - 90),
              }}
            >
              <div className="tooltip-title">{monthLabel(hovered)}</div>
              {props.series.map((s) => (
                <div key={s.key} className="tooltip-row">
                  <span
                    className={`legend-key ${s.colorVar.replace(/^--gt-/, "")}`}
                    aria-hidden="true"
                  />
                  <span>{s.label}</span>
                  <strong>{formatCents(props.values[s.key]?.[hover] ?? 0)}</strong>
                </div>
              ))}
              {props.series.length > 1 && (
                <div className="tooltip-row total">
                  <span />
                  <span>Total</span>
                  <strong>{formatCents(netTotals[hover] ?? 0)}</strong>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** Ranked horizontal bars with the value always printed (no colour-only reading). */
export function RankedBars(props: {
  rows: { key: string | number; label: ReactNode; cents: number; swatch?: string }[];
  emptyText?: string;
  onSelect?: (key: string | number) => void;
}): ReactNode {
  const max = Math.max(...props.rows.map((r) => r.cents), 1);
  if (props.rows.length === 0) return <p className="muted">{props.emptyText ?? "Nothing here."}</p>;
  return (
    <ul className="ranked">
      {props.rows.map((r) => {
        const body = (
          <>
            <span className="ranked-label">
              {r.swatch && (
                <span className="swatch" style={{ background: r.swatch }} aria-hidden="true" />
              )}
              {r.label}
            </span>
            <span className="ranked-track" aria-hidden="true">
              <span
                className="ranked-fill"
                style={{ width: `${Math.max((r.cents / max) * 100, 0.5)}%` }}
              />
            </span>
            <span className="ranked-value">{formatCents(r.cents)}</span>
          </>
        );
        return (
          <li key={r.key}>
            {props.onSelect ? (
              <button type="button" className="ranked-row" onClick={() => props.onSelect?.(r.key)}>
                {body}
              </button>
            ) : (
              <div className="ranked-row">{body}</div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** Step line of a subscription's price over time. */
export function PriceSteps(props: {
  points: { effectiveOn: string; amountCents: number }[];
  endDate: string;
}): ReactNode {
  const w = 120;
  const h = 32;
  if (props.points.length === 0) return null;
  const first = props.points[0]?.effectiveOn ?? props.endDate;
  const t = (d: string): number => new Date(`${d}T00:00:00Z`).getTime();
  const span = Math.max(t(props.endDate) - t(first), 1);
  const max = Math.max(...props.points.map((p) => p.amountCents));
  const min = Math.min(...props.points.map((p) => p.amountCents));
  const range = Math.max(max - min, max * 0.2, 1);
  const x = (d: string): number => 2 + ((t(d) - t(first)) / span) * (w - 4);
  const y = (c: number): number => h - 4 - ((c - (max - range)) / range) * (h - 8);
  let d = "";
  props.points.forEach((p, i) => {
    const px = x(p.effectiveOn);
    const py = y(p.amountCents);
    d += i === 0 ? `M${px},${py}` : `H${px}V${py}`;
  });
  const last = props.points[props.points.length - 1];
  if (last) d += `H${x(props.endDate)}`;
  return (
    <svg width={w} height={h} className="price-steps" aria-hidden="true">
      <path d={d} />
      {props.points.slice(1).map((p) => (
        <circle key={p.effectiveOn} cx={x(p.effectiveOn)} cy={y(p.amountCents)} r={3} />
      ))}
    </svg>
  );
}

import { type ReactNode, useId, useState } from "react";
import { allocateLargestRemainder } from "../../shared/money.ts";
import type { AllocationSnapshot, Scope, TransactionDetail } from "../../shared/types.ts";
import { ApiError, get, send } from "../api.ts";
import {
  Drawer,
  ErrorNote,
  Money,
  ScopeBadge,
  Skeleton,
  SourceBadge,
  Swatch,
} from "../components/ui.tsx";
import { centsToInput, dateLabel, dateTimeLabel, formatCents, parseDollars } from "../format.ts";
import { useApp, useFetch, useLookups } from "../state.tsx";
import { projectOptions } from "../view-helpers.ts";

interface DraftLine {
  key: string;
  amount: string;
  scope: Scope;
  categoryId: number;
  projectId: number | null;
  serviceId: number | null;
  note: string;
}

let draftKeySeq = 0;
function nextDraftKey(): string {
  draftKeySeq += 1;
  return `line-${draftKeySeq}`;
}

function draftFrom(detail: TransactionDetail): DraftLine[] {
  return detail.lines.map((l) => ({
    key: nextDraftKey(),
    amount: centsToInput(Math.abs(l.amountCents)),
    scope: l.scope,
    categoryId: l.categoryId,
    projectId: l.projectId,
    serviceId: l.serviceId,
    note: l.note ?? "",
  }));
}

export function TransactionDrawer(props: { id: number; onClose: () => void }): ReactNode {
  const { revision } = useApp();
  const [localRev, setLocalRev] = useState(0);
  const { data, error } = useFetch(`txn:${props.id}:${revision}:${localRev}`, () =>
    get<TransactionDetail>(`/api/transactions/${props.id}`),
  );
  return (
    <Drawer title={data ? data.description : "Transaction"} onClose={props.onClose}>
      {error && <ErrorNote message={error.message} />}
      {!data && !error && <Skeleton rows={8} />}
      {data && (
        <DetailBody
          key={`${data.id}:${data.version}`}
          detail={data}
          onSaved={() => setLocalRev((r) => r + 1)}
        />
      )}
    </Drawer>
  );
}

function DetailBody(props: { detail: TransactionDetail; onSaved: () => void }): ReactNode {
  const { detail } = props;
  const { meta, refresh, toast } = useApp();
  const look = useLookups();
  const [lines, setLines] = useState<DraftLine[]>(() => draftFrom(detail));
  const [reason, setReason] = useState("");
  const [remember, setRemember] = useState(false);
  const [accountOnly, setAccountOnly] = useState(true);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<ApiError | null>(null);
  const reasonId = useId();
  const sign = detail.amountCents < 0 ? -1 : 1;
  const total = Math.abs(detail.amountCents);
  const parsed = lines.map((l) => parseDollars(l.amount));
  const assigned = parsed.reduce<number>((acc, c) => acc + (c ?? 0), 0);
  const remaining = total - assigned;
  const allValid = parsed.every((c) => c !== null && c > 0);
  const overhead = meta.projects.find((p) => p.isOverhead);
  const activeProjects = meta.projects.filter((p) => p.active);
  const isManual = detail.source === "override" || detail.source === "split";
  const account = meta.accounts.find((a) => a.id === detail.accountId);

  const update = (key: string, patch: Partial<DraftLine>): void =>
    setLines((ls) =>
      ls.map((l) => {
        if (l.key !== key) return l;
        const next = { ...l, ...patch };
        if (patch.scope === "personal") next.projectId = null;
        if (patch.scope === "business" && next.projectId === null) {
          next.projectId = overhead?.id ?? activeProjects[0]?.id ?? null;
        }
        return next;
      }),
    );

  const addLine = (): void => {
    const last = lines[lines.length - 1];
    setLines((ls) => [
      ...ls,
      {
        key: nextDraftKey(),
        amount: remaining > 0 ? centsToInput(remaining) : "",
        scope: last?.scope === "business" ? "personal" : "business",
        categoryId: last?.categoryId ?? meta.categories[0]?.id ?? 1,
        projectId: last?.scope === "business" ? null : (overhead?.id ?? null),
        serviceId: last?.serviceId ?? null,
        note: "",
      },
    ]);
    setRemember(false);
  };

  const splitEvenly = (): void => {
    const parts = allocateLargestRemainder(
      total,
      lines.map(() => 1),
    );
    setLines((ls) => ls.map((l, i) => ({ ...l, amount: centsToInput(parts[i] ?? 0) })));
  };

  const save = async (): Promise<void> => {
    setSaving(true);
    setErr(null);
    try {
      const res = await send<{ ruleId: number | null; reclassified: number }>(
        "PUT",
        `/api/transactions/${detail.id}/classification`,
        {
          expectedVersion: detail.version,
          lines: lines.map((l, i) => ({
            amountCents: sign * (parsed[i] ?? 0),
            scope: l.scope,
            categoryId: l.categoryId,
            projectId: l.scope === "business" ? l.projectId : null,
            serviceId: l.serviceId,
            note: l.note.trim() === "" ? null : l.note.trim(),
          })),
          ...(reason.trim() ? { reason: reason.trim() } : {}),
          ...(remember && lines.length === 1 ? { rememberRule: { accountOnly } } : {}),
        },
      );
      toast(
        res.ruleId
          ? `Saved and remembered. ${res.reclassified} other charge${res.reclassified === 1 ? "" : "s"} updated by the rule.`
          : "Saved. The original import is unchanged.",
      );
      refresh();
      props.onSaved();
    } catch (e) {
      setErr(e instanceof ApiError ? e : new ApiError(0, String(e)));
    } finally {
      setSaving(false);
    }
  };

  const revert = async (): Promise<void> => {
    setSaving(true);
    setErr(null);
    try {
      await send("POST", `/api/transactions/${detail.id}/revert`, {
        expectedVersion: detail.version,
        ...(reason.trim() ? { reason: reason.trim() } : {}),
      });
      toast("Back to automatic classification.");
      refresh();
      props.onSaved();
    } catch (e) {
      setErr(e instanceof ApiError ? e : new ApiError(0, String(e)));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="detail">
      <div className="detail-hero">
        <Money cents={detail.amountCents} signed className="big" />
        <div className="muted">
          {dateLabel(detail.postedOn)} · {account?.name} ··{account?.last4}
        </div>
        <div className="chips">
          <SourceBadge source={detail.source} />
          {detail.subscriptionId !== null && <span className="badge">Recurring</span>}
        </div>
      </div>

      <section className="detail-section">
        <h3>Classification</h3>
        <p className="muted small">
          {detail.source === "rule" && detail.matchingRule
            ? `Set by your rule for “${detail.matchingRule.merchantKey}”. Editing here overrides it for this charge only.`
            : detail.source === "default"
              ? `Using ${account?.name ?? "the account"}'s default (${account?.defaultScope}). Edit to override this charge.`
              : "You edited this charge. Rules and account defaults no longer change it."}
        </p>
        <div className="lines">
          {lines.map((l, i) => (
            <fieldset key={l.key} className="line">
              <legend className="sr-only">Line {i + 1}</legend>
              <div className="line-row">
                <label className="field amount">
                  <span>Amount</span>
                  <input
                    inputMode="decimal"
                    value={l.amount}
                    aria-invalid={parsed[i] === null || (parsed[i] ?? 0) <= 0}
                    onChange={(e) => update(l.key, { amount: e.target.value })}
                  />
                </label>
                <label className="field">
                  <span>Scope</span>
                  <select
                    value={l.scope}
                    onChange={(e) => update(l.key, { scope: e.target.value as Scope })}
                  >
                    <option value="personal">Personal</option>
                    <option value="business">Business</option>
                  </select>
                </label>
                <label className="field grow">
                  <span>Category</span>
                  <select
                    value={l.categoryId}
                    onChange={(e) => update(l.key, { categoryId: Number(e.target.value) })}
                  >
                    {(["expense", "income", "transfer"] as const).map((kind) => (
                      <optgroup key={kind} label={kind[0]?.toUpperCase() + kind.slice(1)}>
                        {meta.categories
                          .filter((c) => c.kind === kind)
                          .map((c) => (
                            <option key={c.id} value={c.id}>
                              {c.name}
                            </option>
                          ))}
                      </optgroup>
                    ))}
                  </select>
                </label>
              </div>
              <div className="line-row">
                <label className="field grow">
                  <span>Project</span>
                  <select
                    value={l.projectId ?? ""}
                    disabled={l.scope === "personal"}
                    onChange={(e) => update(l.key, { projectId: Number(e.target.value) })}
                  >
                    {l.scope === "personal" && <option value="">Personal: no project</option>}
                    {projectOptions(meta.projects, l.projectId).map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.label}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="field grow">
                  <span>Dev service</span>
                  <select
                    value={l.serviceId ?? ""}
                    onChange={(e) =>
                      update(l.key, {
                        serviceId: e.target.value === "" ? null : Number(e.target.value),
                      })
                    }
                  >
                    <option value="">None</option>
                    {meta.services.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                </label>
                {lines.length > 1 && (
                  <button
                    type="button"
                    className="icon-btn"
                    aria-label={`Remove line ${i + 1}`}
                    onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))}
                  >
                    ×
                  </button>
                )}
              </div>
              <label className="field">
                <span>Note (optional)</span>
                <input
                  value={l.note}
                  maxLength={140}
                  onChange={(e) => update(l.key, { note: e.target.value })}
                />
              </label>
            </fieldset>
          ))}
        </div>
        <div className="split-bar">
          <button
            type="button"
            className="btn ghost"
            onClick={addLine}
            disabled={lines.length >= 20}
          >
            + Split line
          </button>
          {lines.length > 1 && (
            <button type="button" className="btn ghost" onClick={splitEvenly}>
              Split evenly
            </button>
          )}
          <span className={`remaining ${remaining === 0 ? "ok" : "off"}`} aria-live="polite">
            {remaining === 0
              ? `Lines add up to ${formatCents(total)}`
              : remaining > 0
                ? `${formatCents(remaining)} left to assign`
                : `${formatCents(-remaining)} over the charge`}
          </span>
        </div>

        <label className="field" htmlFor={reasonId}>
          <span>Why (kept in history, optional)</span>
        </label>
        <input
          id={reasonId}
          className="input"
          value={reason}
          maxLength={280}
          onChange={(e) => setReason(e.target.value)}
          placeholder="e.g. Paid for the workshop on the personal card"
        />

        <div className="remember">
          <label className="check">
            <input
              type="checkbox"
              checked={remember && lines.length === 1}
              disabled={lines.length !== 1}
              onChange={(e) => setRemember(e.target.checked)}
            />
            <span>
              Remember for future charges from <strong>{detail.merchantKey}</strong>
              {lines.length !== 1 && <span className="muted"> (not available for splits)</span>}
            </span>
          </label>
          {remember && lines.length === 1 && (
            <label className="check sub">
              <input
                type="checkbox"
                checked={accountOnly}
                onChange={(e) => setAccountOnly(e.target.checked)}
              />
              <span>Only on {account?.name}</span>
            </label>
          )}
        </div>

        {err && <ErrorNote message={err.message} details={err.details} />}
        <div className="actions">
          <button
            type="button"
            className="btn primary"
            disabled={saving || remaining !== 0 || !allValid}
            onClick={save}
          >
            {saving ? "Saving…" : lines.length > 1 ? "Save split" : "Save"}
          </button>
          {isManual && (
            <button type="button" className="btn ghost" disabled={saving} onClick={revert}>
              Revert to automatic
            </button>
          )}
        </div>
      </section>

      <section className="detail-section">
        <h3>History</h3>
        <ol className="timeline">
          {[...detail.history].reverse().map((h) => (
            <li key={h.id}>
              <div className="timeline-head">
                <strong>{historyTitle(h.action, h.actor)}</strong>
                <span className="muted small">{dateTimeLabel(h.at)}</span>
              </div>
              {h.reason && <div className="small">“{h.reason}”</div>}
              <SnapshotView snap={h.after} look={look} />
            </li>
          ))}
        </ol>
      </section>

      <section className="detail-section">
        <h3>Original import</h3>
        <p className="muted small">
          Stored exactly as imported from <code>{detail.importBatch.sourceName}</code> on{" "}
          {dateTimeLabel(detail.importBatch.importedAt)}. It is read-only.
        </p>
        <dl className="kv">
          {Object.entries(detail.original).map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd>
                <code>{v || "—"}</code>
              </dd>
            </div>
          ))}
          <div>
            <dt>merchant key</dt>
            <dd>
              <code>{detail.merchantKey}</code>
            </dd>
          </div>
        </dl>
      </section>
    </div>
  );
}

function historyTitle(action: string, actor: string): string {
  switch (action) {
    case "initial":
      return "Imported and classified";
    case "override":
      return "You edited it";
    case "split":
      return "You split it";
    case "revert":
      return "You reverted to automatic";
    default:
      return actor === "rule-engine" ? "Reclassified by a rule change" : "Reclassified";
  }
}

function SnapshotView(props: {
  snap: AllocationSnapshot;
  look: ReturnType<typeof useLookups>;
}): ReactNode {
  return (
    <ul className="snap">
      {props.snap.lines.map((l, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: snapshot lines are immutable and ordered
        <li key={i}>
          <Money cents={l.amountCents} />
          <ScopeBadge scope={l.scope} />
          <span>{props.look.category(l.categoryId)}</span>
          {l.projectId !== null && (
            <span className="muted">
              <Swatch color={props.look.projectColor(l.projectId)} />
              {props.look.project(l.projectId)}
            </span>
          )}
          {l.serviceId !== null && (
            <span className="muted">· {props.look.service(l.serviceId)}</span>
          )}
        </li>
      ))}
    </ul>
  );
}

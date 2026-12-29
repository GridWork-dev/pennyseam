import { type ReactNode, useState } from "react";
import { APP, NOTHING_IMPORTED } from "../../shared/brand.ts";
import type { Account, ImportResult, Project, Rule, Scope } from "../../shared/types.ts";
import { ApiError, get, send } from "../api.ts";
import { Card, Empty, ErrorNote, ScopeBadge, Skeleton, Swatch } from "../components/ui.tsx";
import { useApp, useFetch, useLookups } from "../state.tsx";
import { ruleProvenance } from "../view-helpers.ts";

function useAction(): {
  busy: boolean;
  error: ApiError | null;
  clearError: () => void;
  run: (fn: () => Promise<void>) => Promise<void>;
} {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  return {
    busy,
    error,
    clearError: () => setError(null),
    run: async (fn) => {
      setBusy(true);
      setError(null);
      try {
        await fn();
      } catch (e) {
        setError(e instanceof ApiError ? e : new ApiError(0, String(e)));
      } finally {
        setBusy(false);
      }
    },
  };
}

// ---------------- Rules ----------------

export function Rules(): ReactNode {
  const { revision, refresh, toast, meta } = useApp();
  const look = useLookups();
  const { data, error } = useFetch(`rules:${revision}`, () => get<{ rules: Rule[] }>("/api/rules"));
  const act = useAction();

  const toggle = (r: Rule): Promise<void> =>
    act.run(async () => {
      const res = await send<{ reclassified: number }>("PATCH", `/api/rules/${r.id}`, {
        enabled: !r.enabled,
      });
      toast(
        `Rule ${r.enabled ? "paused" : "enabled"}; ${res.reclassified} charge(s) reclassified.`,
      );
      refresh();
    });

  return (
    <div className="page">
      <Card title="Remembered rules">
        <p className="muted small">
          A rule classifies every automatic charge from a merchant. You create one explicitly, from
          a charge (“Remember for future charges”) or below. Charges you edited or split by hand are
          never changed by a rule. Precedence: split → your edit → rule → account default.
        </p>
        {error && <ErrorNote message={error.message} />}
        {act.error && <ErrorNote message={act.error.message} details={act.error.details} />}
        {!data && !error && <Skeleton rows={6} />}
        {data && data.rules.length === 0 && <Empty title="No rules yet" />}
        {data && data.rules.length > 0 && (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th scope="col">Merchant</th>
                  <th scope="col">Classifies as</th>
                  <th scope="col" className="hide-sm num">
                    Charges
                  </th>
                  <th scope="col">
                    <span className="sr-only">Enabled</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {data.rules.map((r) => (
                  <tr key={r.id} className={r.enabled ? "" : "dim"}>
                    <td>
                      <code>{r.merchantKey}</code>
                      <div className="small muted">
                        {r.accountId === null ? "Any account" : look.account(r.accountId)} ·{" "}
                        {ruleProvenance(r)}
                      </div>
                    </td>
                    <td>
                      <div className="cls">
                        <ScopeBadge scope={r.scope} />
                        <span>{look.category(r.categoryId)}</span>
                        {r.projectId !== null && (
                          <span className="muted">
                            <Swatch color={look.projectColor(r.projectId)} />
                            {look.project(r.projectId)}
                          </span>
                        )}
                        {r.serviceId !== null && (
                          <span className="muted">· {look.service(r.serviceId)}</span>
                        )}
                      </div>
                    </td>
                    <td className="hide-sm num">{r.matchCount}</td>
                    <td className="right">
                      <button
                        type="button"
                        className="btn ghost small"
                        disabled={act.busy}
                        onClick={() => toggle(r)}
                      >
                        {r.enabled ? "Pause" : "Enable"}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      <NewRule accounts={meta.accounts} />
    </div>
  );
}

function NewRule(props: { accounts: Account[] }): ReactNode {
  const { meta, refresh, toast } = useApp();
  const act = useAction();
  const overhead = meta.projects.find((p) => p.isOverhead);
  const [merchant, setMerchant] = useState("");
  const [accountId, setAccountId] = useState("");
  const [scope, setScope] = useState<Scope>("business");
  const [categoryId, setCategoryId] = useState(
    String(meta.categories.find((c) => c.slug === "software")?.id ?? ""),
  );
  const [projectId, setProjectId] = useState(String(overhead?.id ?? ""));
  const [serviceId, setServiceId] = useState("");

  const submit = (): Promise<void> =>
    act.run(async () => {
      const res = await send<{ reclassified: number }>("POST", "/api/rules", {
        merchantKey: merchant.trim(),
        accountId: accountId === "" ? null : Number(accountId),
        scope,
        categoryId: Number(categoryId),
        projectId: scope === "business" ? Number(projectId) : null,
        serviceId: serviceId === "" ? null : Number(serviceId),
      });
      toast(`Rule saved; ${res.reclassified} charge(s) reclassified.`);
      setMerchant("");
      refresh();
    });

  return (
    <Card title="Add or replace a rule">
      <form
        className="form-grid"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <label className="field">
          <span>Merchant key</span>
          <input
            value={merchant}
            required
            maxLength={60}
            placeholder="e.g. KILNRACK COMPUTE"
            onChange={(e) => setMerchant(e.target.value.toUpperCase())}
          />
        </label>
        <label className="field">
          <span>Account</span>
          <select value={accountId} onChange={(e) => setAccountId(e.target.value)}>
            <option value="">Any account</option>
            {props.accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>Scope</span>
          <select value={scope} onChange={(e) => setScope(e.target.value as Scope)}>
            <option value="business">Business</option>
            <option value="personal">Personal</option>
          </select>
        </label>
        <label className="field">
          <span>Category</span>
          <select value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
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
            value={scope === "business" ? projectId : ""}
            disabled={scope !== "business"}
            onChange={(e) => setProjectId(e.target.value)}
          >
            {scope !== "business" && <option value="">Personal: no project</option>}
            {meta.projects
              .filter((p) => p.active)
              .map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
          </select>
        </label>
        <label className="field">
          <span>Dev service</span>
          <select value={serviceId} onChange={(e) => setServiceId(e.target.value)}>
            <option value="">None</option>
            {meta.services.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </label>
        <div className="form-actions">
          <button
            type="submit"
            className="btn primary"
            disabled={act.busy || merchant.trim() === ""}
          >
            Save rule
          </button>
        </div>
      </form>
      {act.error && <ErrorNote message={act.error.message} details={act.error.details} />}
    </Card>
  );
}

// ---------------- Settings ----------------

export function Settings(): ReactNode {
  return (
    <div className="page">
      <ProjectsCard />
      <AccountsCard />
      <ImportCard />
      <ResetCard />
    </div>
  );
}

/**
 * Fixed light `cat-1` default for newly created projects.
 * Stored project colours must not depend on the viewer's active light/dark theme.
 */
export const DEFAULT_PROJECT_COLOR = "#3263c3";

function ProjectsCard(): ReactNode {
  const { meta, reloadMeta, toast } = useApp();
  const act = useAction();
  const [name, setName] = useState("");
  const [color, setColor] = useState(DEFAULT_PROJECT_COLOR);

  const patch = (
    p: Project,
    body: Partial<Pick<Project, "name" | "color" | "active">>,
  ): Promise<void> =>
    act.run(async () => {
      await send("PATCH", `/api/projects/${p.id}`, body);
      await reloadMeta();
    });

  return (
    <Card title="Projects">
      <p className="muted small">
        Business lines are assigned to a project or to shared overhead. The slug is fixed at
        creation and is what the monthly JSON summary reports.
      </p>
      {act.error && <ErrorNote message={act.error.message} details={act.error.details} />}
      <ul className="project-list">
        {meta.projects.map((p) => (
          <ProjectRow key={`${p.id}:${p.name}:${p.color}`} p={p} busy={act.busy} onPatch={patch} />
        ))}
      </ul>
      <form
        className="inline-form"
        onSubmit={(e) => {
          e.preventDefault();
          void act.run(async () => {
            await send("POST", "/api/projects", { name: name.trim(), color });
            setName("");
            toast("Project added.");
            await reloadMeta();
          });
        }}
      >
        <label className="field grow">
          <span>New project</span>
          <input value={name} maxLength={48} required onChange={(e) => setName(e.target.value)} />
        </label>
        <label className="field">
          <span>Colour</span>
          <input type="color" value={color} onChange={(e) => setColor(e.target.value)} />
        </label>
        <button type="submit" className="btn" disabled={act.busy || name.trim() === ""}>
          Add
        </button>
      </form>
    </Card>
  );
}

function ProjectRow(props: {
  p: Project;
  busy: boolean;
  onPatch: (p: Project, body: Partial<Pick<Project, "name" | "color" | "active">>) => Promise<void>;
}): ReactNode {
  const { p } = props;
  const [name, setName] = useState(p.name);
  const [color, setColor] = useState(p.color);
  const dirty = name.trim() !== p.name || color !== p.color;
  return (
    <li className={p.active ? "" : "dim"}>
      <input
        type="color"
        value={color}
        aria-label={`${p.name} colour`}
        onChange={(e) => setColor(e.target.value)}
      />
      <input
        className="input grow"
        value={name}
        maxLength={48}
        aria-label={`${p.name} name`}
        onChange={(e) => setName(e.target.value)}
      />
      <code className="hide-sm">{p.slug}</code>
      {p.isOverhead && <span className="badge">overhead</span>}
      {dirty && (
        <button
          type="button"
          className="btn small"
          disabled={props.busy || name.trim() === ""}
          onClick={() => props.onPatch(p, { name: name.trim(), color })}
        >
          Save
        </button>
      )}
      {!p.isOverhead && (
        <button
          type="button"
          className="btn ghost small"
          disabled={props.busy}
          onClick={() => props.onPatch(p, { active: !p.active })}
        >
          {p.active ? "Archive" : "Restore"}
        </button>
      )}
    </li>
  );
}

function AccountsCard(): ReactNode {
  const { meta, reloadMeta, toast } = useApp();
  const act = useAction();
  return (
    <Card title="Account defaults">
      <p className="muted small">
        Charges with no rule and no manual edit use their account's default. Changing it
        reclassifies those charges and records the change in each charge's history.
      </p>
      <p className="muted small">
        These are fictional demo accounts. {APP.name} has no connection to any bank, card issuer or
        payment provider; data arrives only through a CSV you import.
      </p>
      {act.error && <ErrorNote message={act.error.message} details={act.error.details} />}
      <ul className="account-list">
        {meta.accounts.map((a) => (
          <li key={a.id}>
            <div>
              <strong>{a.name}</strong>
              <div className="small muted">
                {a.institution} · {a.kind} ··{a.last4}
              </div>
            </div>
            <select
              aria-label={`${a.name} default scope`}
              value={a.defaultScope}
              disabled={act.busy}
              onChange={(e) =>
                act.run(async () => {
                  const scope = e.target.value as Scope;
                  const overhead = meta.projects.find((p) => p.isOverhead);
                  const res = await send<{ reclassified: number }>(
                    "PATCH",
                    `/api/accounts/${a.id}`,
                    {
                      defaultScope: scope,
                      defaultProjectId:
                        scope === "business" ? (a.defaultProjectId ?? overhead?.id ?? null) : null,
                    },
                  );
                  toast(`${a.name}: ${res.reclassified} charge(s) reclassified.`);
                  await reloadMeta();
                })
              }
            >
              <option value="personal">Personal</option>
              <option value="business">Business</option>
            </select>
            <select
              aria-label={`${a.name} default project`}
              value={a.defaultProjectId ?? ""}
              disabled={act.busy || a.defaultScope !== "business"}
              onChange={(e) =>
                act.run(async () => {
                  const res = await send<{ reclassified: number }>(
                    "PATCH",
                    `/api/accounts/${a.id}`,
                    {
                      defaultScope: "business",
                      defaultProjectId: Number(e.target.value),
                    },
                  );
                  toast(`${a.name}: ${res.reclassified} charge(s) reclassified.`);
                  await reloadMeta();
                })
              }
            >
              {a.defaultScope !== "business" && <option value="">No project</option>}
              {meta.projects
                .filter((p) => p.active)
                .map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
            </select>
          </li>
        ))}
      </ul>
    </Card>
  );
}

function ImportCard(): ReactNode {
  const { meta, reloadMeta } = useApp();
  const act = useAction();
  const [accountId, setAccountId] = useState(String(meta.accounts[0]?.id ?? ""));
  const [file, setFile] = useState<File | null>(null);
  const [result, setResult] = useState<ImportResult | null>(null);

  /** `confirmToken` binds approval to the account, file and exact candidate rows shown. */
  const submit = (confirmToken?: string): Promise<void> =>
    act.run(async () => {
      setResult(null);
      if (!file) return;
      if (file.size > 2_000_000) {
        throw new ApiError(
          413,
          `${NOTHING_IMPORTED} It is larger than 2 MB. Split it into smaller files of whole days.`,
        );
      }
      const csv = await file.text().catch(() => {
        throw new ApiError(400, `${NOTHING_IMPORTED} It could not be read. Choose it again.`);
      });
      setResult(
        await send<ImportResult>("POST", "/api/imports", {
          accountId: Number(accountId),
          sourceName: file.name.replace(/[^\w .()-]/g, "_").slice(0, 120) || "upload.csv",
          csv,
          ...(confirmToken ? { confirmToken } : {}),
        }),
      );
      await reloadMeta();
    });

  const confirmToken = act.error?.status === 409 ? act.error.confirmToken : undefined;
  return (
    <Card title="Import a statement (CSV)">
      <p className="muted small">
        Columns: <code>date</code> (YYYY-MM-DD), <code>description</code>, <code>amount</code>{" "}
        (negative = money out), optional <code>category</code> and <code>reference</code>. US
        dollars only: every column that names a currency must say <code>USD</code> in every row. A
        file should hold whole days. Two payments that look exactly alike, in two files that each
        hold part of the same day, count once.
      </p>
      <form
        className="inline-form"
        onChange={act.clearError}
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <label className="field">
          <span>Account</span>
          <select
            value={accountId}
            disabled={act.busy}
            onChange={(e) => setAccountId(e.target.value)}
          >
            {meta.accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
        </label>
        <label className="field grow">
          <span>CSV file</span>
          <input
            type="file"
            accept=".csv,text/csv"
            disabled={act.busy}
            onChange={(e) => setFile(e.target.files?.[0] ?? null)}
          />
        </label>
        <button type="submit" className="btn primary" disabled={act.busy || !file}>
          Import
        </button>
      </form>
      {act.error && <ErrorNote message={act.error.message} details={act.error.details} />}
      {confirmToken && (
        <>
          <p className="muted small">
            If the bank only changed the text or the reference of a payment, adding it counts it
            twice.
          </p>
          <div className="row-gap">
            <button type="button" className="btn primary" onClick={() => void submit(confirmToken)}>
              Add the rows that are not there yet
            </button>
            <button type="button" className="btn ghost" onClick={act.clearError}>
              Cancel
            </button>
          </div>
        </>
      )}
      {result && (
        <p className="result" role="status">
          {result.rowCount} rows read · <strong>{result.insertedCount} new</strong> ·{" "}
          {result.duplicateCount} already imported
          {result.skippedZeroCount > 0 ? ` · ${result.skippedZeroCount} zero-amount skipped` : ""}
          {result.alertsCreated > 0 ? ` · ${result.alertsCreated} new alert(s)` : ""}
          {result.warnings?.length ? ` · Warning: ${result.warnings.join(" ")}` : ""}
        </p>
      )}
    </Card>
  );
}

function ResetCard(): ReactNode {
  const { reloadMeta, toast } = useApp();
  const act = useAction();
  const [confirming, setConfirming] = useState(false);
  return (
    <Card title="Demo data">
      <p className="muted small">
        All built-in records are synthetic. Resetting deletes your edits, rules and CSV imports in
        this local database and regenerates the same demo data.
      </p>
      {act.error && <ErrorNote message={act.error.message} />}
      {confirming ? (
        <div className="row-gap">
          <button
            type="button"
            className="btn danger"
            disabled={act.busy}
            onClick={() =>
              act.run(async () => {
                await send("POST", "/api/demo/reset", { confirm: "reset-demo-data" });
                setConfirming(false);
                toast("Demo data reset.");
                await reloadMeta();
              })
            }
          >
            Yes, reset demo data
          </button>
          <button type="button" className="btn ghost" onClick={() => setConfirming(false)}>
            Keep my changes
          </button>
        </div>
      ) : (
        <button type="button" className="btn ghost" onClick={() => setConfirming(true)}>
          Reset demo data…
        </button>
      )}
    </Card>
  );
}

import { type ReactNode, useEffect, useId, useRef } from "react";
import type { ClassificationSource, Scope, ScopeFilter } from "../../shared/types.ts";

export function Card(props: {
  title?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
}): ReactNode {
  return (
    <section className={`card ${props.className ?? ""}`}>
      {(props.title || props.action) && (
        <header className="card-head">
          {props.title && <h2>{props.title}</h2>}
          {props.action}
        </header>
      )}
      {props.children}
    </section>
  );
}

export function Stat(props: {
  label: string;
  value: ReactNode;
  hint?: ReactNode;
  tone?: "neutral" | "good" | "bad";
}): ReactNode {
  return (
    <div className="stat">
      <div className="stat-label">{props.label}</div>
      <div className={`stat-value tone-${props.tone ?? "neutral"}`}>{props.value}</div>
      {props.hint && <div className="stat-hint">{props.hint}</div>}
    </div>
  );
}

export function Segmented<T extends string>(props: {
  label: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
}): ReactNode {
  return (
    <fieldset className="segmented">
      <legend className="sr-only">{props.label}</legend>
      {props.options.map((o) => (
        <button
          key={o.value}
          type="button"
          aria-pressed={props.value === o.value}
          className={props.value === o.value ? "on" : ""}
          onClick={() => props.onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </fieldset>
  );
}

export const SCOPE_OPTIONS: { value: ScopeFilter; label: string }[] = [
  { value: "combined", label: "Combined" },
  { value: "personal", label: "Personal" },
  { value: "business", label: "Business" },
];

export function ScopeBadge(props: { scope: Scope | "mixed" }): ReactNode {
  return <span className={`badge scope-${props.scope}`}>{props.scope}</span>;
}

const SOURCE_LABEL: Record<ClassificationSource, string> = {
  default: "Account default",
  rule: "Rule",
  override: "Edited",
  split: "Split",
};

export function SourceBadge(props: { source: ClassificationSource }): ReactNode {
  return <span className={`badge source-${props.source}`}>{SOURCE_LABEL[props.source]}</span>;
}

export function Money(props: { cents: number; signed?: boolean; className?: string }): ReactNode {
  const abs = Math.abs(props.cents);
  const text = `${props.cents < 0 ? "−" : props.signed && props.cents > 0 ? "+" : ""}$${Math.floor(abs / 100).toLocaleString("en-US")}.${String(abs % 100).padStart(2, "0")}`;
  return (
    <span
      className={`money ${props.cents > 0 && props.signed ? "pos" : ""} ${props.className ?? ""}`}
    >
      {text}
    </span>
  );
}

export function Empty(props: { title: string; children?: ReactNode }): ReactNode {
  return (
    <div className="empty">
      <strong>{props.title}</strong>
      {props.children && <p>{props.children}</p>}
    </div>
  );
}

export function ErrorNote(props: { message: string; details?: string[] }): ReactNode {
  return (
    <div className="error-note" role="alert">
      <strong>{props.message}</strong>
      {props.details && props.details.length > 0 && (
        <ul>
          {props.details.map((d) => (
            <li key={d}>{d}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function Skeleton(props: { rows?: number }): ReactNode {
  return (
    <div className="skeleton" role="status" aria-busy="true" aria-label="Loading">
      {Array.from({ length: props.rows ?? 3 }, (_, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: static placeholder rows
        <div key={i} className="skeleton-row" />
      ))}
    </div>
  );
}

/** Accessible side drawer: focus moves in, Escape closes, focus returns on close. */
export function Drawer(props: {
  title: ReactNode;
  onClose: () => void;
  children: ReactNode;
}): ReactNode {
  const ref = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const { onClose } = props;
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    ref.current?.focus();
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    document.body.classList.add("drawer-open");
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.classList.remove("drawer-open");
      previous?.focus();
    };
  }, [onClose]);
  return (
    <div className="drawer-layer">
      <button type="button" className="drawer-scrim" aria-label="Close" onClick={onClose} />
      <div
        className="drawer"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        ref={ref}
      >
        <header className="drawer-head">
          <h2 id={titleId}>{props.title}</h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close panel">
            ×
          </button>
        </header>
        <div className="drawer-body">{props.children}</div>
      </div>
    </div>
  );
}

export function Swatch(props: { color: string }): ReactNode {
  return <span className="swatch" style={{ background: props.color }} aria-hidden="true" />;
}

import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { APP } from "../shared/brand.ts";
import type { Alert, MetaResponse } from "../shared/types.ts";
import { get } from "./api.ts";
import { SCOPE_OPTIONS, Segmented } from "./components/ui.tsx";
import { DevSpend } from "./pages/DevSpend.tsx";
import { Overview } from "./pages/Overview.tsx";
import { Rules, Settings } from "./pages/Settings.tsx";
import { Alerts, Subscriptions } from "./pages/Subscriptions.tsx";
import { Transactions } from "./pages/Transactions.tsx";
import { AppProvider, href, type Route, useApp, useFetch, useRoute } from "./state.tsx";

interface NavItem {
  path: string;
  label: string;
  icon: string;
  scoped: boolean;
  title: string;
}

const NAV: NavItem[] = [
  { path: "/", label: "Overview", icon: "◧", scoped: true, title: "Overview" },
  { path: "/transactions", label: "Transactions", icon: "≡", scoped: true, title: "Transactions" },
  {
    path: "/subscriptions",
    label: "Subscriptions",
    icon: "↻",
    scoped: true,
    title: "Subscriptions",
  },
  { path: "/alerts", label: "Alerts", icon: "!", scoped: false, title: "Alerts" },
  {
    path: "/dev-spend",
    label: "Dev spend",
    icon: "⌘",
    scoped: false,
    title: "Dev spend · business only",
  },
  { path: "/rules", label: "Rules", icon: "⇢", scoped: false, title: "Rules" },
  { path: "/settings", label: "Settings", icon: "⚙", scoped: false, title: "Settings" },
];

interface Toast {
  id: string;
  message: string;
  tone: "info" | "error";
}

let toastSeq = 0;

export function App(props: { meta: MetaResponse }): ReactNode {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const toast = useCallback((message: string, tone: "info" | "error" = "info") => {
    toastSeq += 1;
    const id = `toast-${toastSeq}`;
    setToasts((t) => [...t.slice(-2), { id, message, tone }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 5000);
  }, []);
  return (
    <AppProvider meta={props.meta} toast={toast}>
      <Shell />
      <div className="toasts" aria-live="polite">
        {toasts.map((t) => (
          <div
            key={t.id}
            className={`toast ${t.tone}`}
            role={t.tone === "error" ? "alert" : "status"}
          >
            {t.message}
          </div>
        ))}
      </div>
    </AppProvider>
  );
}

function Shell(): ReactNode {
  const route = useRoute();
  const { scope, setScope, revision } = useApp();
  const [menu, setMenu] = useState(false);
  const mainRef = useRef<HTMLElement>(null);
  const item = NAV.find((n) => n.path === route.path) ?? NAV[0];
  const alerts = useFetch(`alert-count:${revision}`, () =>
    get<{ alerts: Alert[] }>("/api/alerts", { state: "open" }),
  );
  const openAlerts = alerts.data?.alerts.length ?? 0;

  // biome-ignore lint/correctness/useExhaustiveDependencies: move focus on page change only
  useEffect(() => {
    setMenu(false);
    mainRef.current?.focus({ preventScroll: true });
    document.title = `${item?.label ?? APP.name} · ${APP.name}`;
  }, [route.path]);

  return (
    <div className="shell">
      <button type="button" className="skip" onClick={() => mainRef.current?.focus()}>
        Skip to content
      </button>
      <aside className={`sidebar ${menu ? "open" : ""}`}>
        <div className="brand">
          <span className="brand-mark" aria-hidden="true">
            {APP.mark}
          </span>
          <span>
            {APP.name}
            {!/demo/i.test(APP.name) && <span className="demo-pill">Demo</span>}
          </span>
          <button
            type="button"
            className="icon-btn menu-btn"
            aria-expanded={menu}
            aria-controls="primary-nav"
            onClick={() => setMenu((m) => !m)}
          >
            <span className="sr-only">Menu</span>☰
          </button>
        </div>
        <nav id="primary-nav" aria-label="Primary">
          <ul>
            {NAV.map((n) => (
              <li key={n.path}>
                <a href={href(n.path)} aria-current={route.path === n.path ? "page" : undefined}>
                  <span className="nav-icon" aria-hidden="true">
                    {n.icon}
                  </span>
                  {n.label}
                  {n.path === "/alerts" && openAlerts > 0 && (
                    <span className="count">
                      {openAlerts}
                      <span className="sr-only"> open</span>
                    </span>
                  )}
                </a>
              </li>
            ))}
          </ul>
        </nav>
        <p className="sidebar-foot">
          Seeded with invented demo data. No bank or app connections. Runs locally on your computer
          and sends nothing anywhere. Not financial advice.
        </p>
      </aside>
      <div className="main-col">
        <div className="demo-banner" role="note">
          <strong>Demo</strong> · Seeded with invented data. Not financial, tax or legal advice.
        </div>
        <header className="topbar">
          <h1>{item?.title}</h1>
          {item?.scoped && (
            <Segmented label="Scope" value={scope} onChange={setScope} options={SCOPE_OPTIONS} />
          )}
        </header>
        <main id="main" ref={mainRef} tabIndex={-1}>
          <Page route={route} />
        </main>
      </div>
    </div>
  );
}

function Page(props: { route: Route }): ReactNode {
  switch (props.route.path) {
    case "/transactions":
      return <Transactions route={props.route} />;
    case "/subscriptions":
      return <Subscriptions />;
    case "/alerts":
      return <Alerts />;
    case "/dev-spend":
      return <DevSpend />;
    case "/rules":
      return <Rules />;
    case "/settings":
      return <Settings />;
    default:
      return <Overview />;
  }
}

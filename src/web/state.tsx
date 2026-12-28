import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { APP } from "../shared/brand.ts";
import type { MetaResponse, ScopeFilter } from "../shared/types.ts";
import { ApiError, get } from "./api.ts";

// ---------- Hash router ----------

export interface Route {
  path: string;
  params: URLSearchParams;
}

function readHash(): Route {
  const raw = window.location.hash.replace(/^#/, "") || "/";
  const [path = "/", search = ""] = raw.split("?");
  return { path, params: new URLSearchParams(search) };
}

export function useRoute(): Route {
  const [route, setRoute] = useState(readHash);
  useEffect(() => {
    const on = (): void => setRoute(readHash());
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return route;
}

export function href(
  path: string,
  params: Record<string, string | number | undefined> = {},
): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== "") p.set(k, String(v));
  const s = p.toString();
  return `#${path}${s ? `?${s}` : ""}`;
}

export function navigate(
  path: string,
  params: Record<string, string | number | undefined> = {},
): void {
  window.location.hash = href(path, params);
}

// ---------- App context: meta, scope, refresh ----------

interface AppState {
  meta: MetaResponse;
  scope: ScopeFilter;
  setScope: (s: ScopeFilter) => void;
  /** Bumped after any mutation so views refetch. */
  revision: number;
  refresh: () => void;
  reloadMeta: () => Promise<void>;
  toast: (message: string, tone?: "info" | "error") => void;
}

const AppContext = createContext<AppState | null>(null);

export function useApp(): AppState {
  const v = useContext(AppContext);
  if (!v) throw new Error("useApp outside provider");
  return v;
}

const SCOPE_KEY = APP.storageScopeKey;

function initialScope(): ScopeFilter {
  const v = window.localStorage.getItem(SCOPE_KEY);
  return v === "personal" || v === "business" || v === "combined" ? v : "combined";
}

export function AppProvider(props: {
  meta: MetaResponse;
  toast: AppState["toast"];
  children: ReactNode;
}): ReactNode {
  const [meta, setMeta] = useState(props.meta);
  const [scope, setScopeState] = useState<ScopeFilter>(initialScope);
  const [revision, setRevision] = useState(0);
  const setScope = useCallback((s: ScopeFilter) => {
    window.localStorage.setItem(SCOPE_KEY, s);
    setScopeState(s);
  }, []);
  const refresh = useCallback(() => setRevision((r) => r + 1), []);
  const reloadMeta = useCallback(async () => {
    setMeta(await get<MetaResponse>("/api/meta"));
    setRevision((r) => r + 1);
  }, []);
  const value = useMemo(
    () => ({ meta, scope, setScope, revision, refresh, reloadMeta, toast: props.toast }),
    [meta, scope, setScope, revision, refresh, reloadMeta, props.toast],
  );
  return <AppContext.Provider value={value}>{props.children}</AppContext.Provider>;
}

// ---------- Data fetching ----------

export interface Loadable<T> {
  data: T | null;
  error: ApiError | null;
  loading: boolean;
  reload: () => void;
}

/** Fetches whenever `key` changes; keeps showing the previous data while reloading. */
export function useFetch<T>(key: string, load: () => Promise<T>): Loadable<T> {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [loading, setLoading] = useState(true);
  const [nonce, setNonce] = useState(0);
  const loadRef = useRef(load);
  loadRef.current = load;
  // biome-ignore lint/correctness/useExhaustiveDependencies: key and nonce are the refetch triggers by design
  useEffect(() => {
    let live = true;
    setLoading(true);
    loadRef
      .current()
      .then((d) => {
        if (!live) return;
        setData(d);
        setError(null);
      })
      .catch((e: unknown) => {
        if (!live) return;
        setError(e instanceof ApiError ? e : new ApiError(0, String(e)));
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [key, nonce]);
  return { data, error, loading, reload: () => setNonce((n) => n + 1) };
}

// ---------- Lookups ----------

export function useLookups(): {
  account: (id: number) => string;
  category: (id: number) => string;
  project: (id: number | null) => string;
  projectColor: (id: number | null) => string;
  service: (id: number | null) => string;
} {
  const { meta } = useApp();
  return useMemo(() => {
    const a = new Map(meta.accounts.map((x) => [x.id, x.name]));
    const c = new Map(meta.categories.map((x) => [x.id, x.name]));
    const p = new Map(meta.projects.map((x) => [x.id, x]));
    const s = new Map(meta.services.map((x) => [x.id, x.name]));
    return {
      account: (id) => a.get(id) ?? `#${id}`,
      category: (id) => c.get(id) ?? `#${id}`,
      project: (id) => (id === null ? "—" : (p.get(id)?.name ?? `#${id}`)),
      projectColor: (id) =>
        id === null ? "transparent" : (p.get(id)?.color ?? "var(--gt-missing)"),
      service: (id) => (id === null ? "—" : (s.get(id) ?? `#${id}`)),
    };
  }, [meta]);
}

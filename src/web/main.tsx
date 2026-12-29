import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { APP } from "../shared/brand.ts";
import type { MetaResponse, SessionResponse } from "../shared/types.ts";
import { App } from "./App.tsx";
import { ApiError, get, setCsrfToken } from "./api.ts";
import { registerThemeFonts } from "./fonts.ts";

registerThemeFonts();

const rootEl = document.getElementById("root");
if (!rootEl) throw new Error("missing #root");
const root = createRoot(rootEl);

function Failure(props: { error: unknown }) {
  const unauth = props.error instanceof ApiError && props.error.status === 401;
  return (
    <div className="boot-error" role="alert">
      <h1>{APP.name} could not start</h1>
      {unauth ? (
        <p>
          The session ended or the browser did not keep the session cookie. Reload the page. On this
          computer, open the app at <code>http://127.0.0.1</code> or <code>http://localhost</code>.
          Tested in Chrome and Firefox; WebKit (the engine of Safari) does not keep the cookie on
          loopback HTTP, so the page cannot load from the local server there.
        </p>
      ) : (
        <p>{props.error instanceof Error ? props.error.message : String(props.error)}</p>
      )}
      <button type="button" className="btn" onClick={() => window.location.reload()}>
        Reload
      </button>
    </div>
  );
}

async function boot(): Promise<void> {
  try {
    const session = await get<SessionResponse>("/api/session");
    setCsrfToken(session.csrfToken);
    const meta = await get<MetaResponse>("/api/meta");
    root.render(
      <StrictMode>
        <App meta={meta} />
      </StrictMode>,
    );
  } catch (e) {
    root.render(<Failure error={e} />);
  }
}

void boot();

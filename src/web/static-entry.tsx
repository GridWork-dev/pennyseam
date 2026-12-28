import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { APP } from "../shared/brand.ts";
import type { MetaResponse } from "../shared/types.ts";
import { App } from "./App.tsx";
import { get } from "./api.ts";
import { registerThemeFonts } from "./fonts.ts";
import { installStaticRuntime } from "./static-runtime.ts";

registerThemeFonts();

const rootEl = document.getElementById("root");
if (!rootEl) throw new Error("missing #root");
const root = createRoot(rootEl);

async function boot(): Promise<void> {
  try {
    await installStaticRuntime("./sql-wasm.wasm");
    const meta = await get<MetaResponse>("/api/meta");
    root.render(
      <StrictMode>
        <App meta={meta} />
      </StrictMode>,
    );
  } catch (e) {
    root.render(
      <div className="boot-error" role="alert">
        <h1>{APP.name} could not start</h1>
        <p>{e instanceof Error ? e.message : String(e)}</p>
      </div>,
    );
  }
}

void boot();

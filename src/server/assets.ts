import { join } from "node:path";

export interface Asset {
  body: Uint8Array<ArrayBuffer>;
  type: string;
}

/** path ("/", "/chunk-abc.js", …) → asset */
export type AssetMap = Map<string, Asset>;

const WEB_ENTRY = join(import.meta.dir, "..", "web", "index.html");

/**
 * Bundles the React client in memory with Bun's HTML bundler. Nothing is
 * written to disk and nothing is fetched at runtime; the server serves these
 * bytes itself so every response carries the security headers.
 */
export async function buildWebAssets(opts: { production: boolean }): Promise<AssetMap> {
  const result = await Bun.build({
    entrypoints: [WEB_ENTRY],
    target: "browser",
    minify: opts.production,
    sourcemap: opts.production ? "none" : "inline",
    define: {
      "process.env.NODE_ENV": JSON.stringify(opts.production ? "production" : "development"),
    },
  });
  if (!result.success) {
    const messages = result.logs.map((l) => String(l)).join("\n");
    throw new Error(`web build failed:\n${messages}`);
  }
  const assets: AssetMap = new Map();
  for (const out of result.outputs) {
    const name = out.path.replace(/^\.\//, "").replace(/^.*\//, "");
    const body = new Uint8Array(await out.arrayBuffer());
    const type = out.type || "application/octet-stream";
    if (name.endsWith(".html")) assets.set("/", { body, type: "text/html; charset=utf-8" });
    else assets.set(`/${name}`, { body, type });
  }
  if (!assets.has("/")) throw new Error("web build produced no HTML entry");
  return assets;
}

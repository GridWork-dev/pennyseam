/**
 * Builds the standalone browser-only static demo to dist/static/.
 * Runs the exact same SQLite schema, seed data, domain logic and React UI
 * entirely inside the browser tab via sql.js (WebAssembly), with relative URLs
 * so it can be served from any subfolder with no requests to other hosts.
 */
import { copyFileSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const out = join(root, "dist", "static");
rmSync(out, { recursive: true, force: true });

const res = await Bun.build({
  entrypoints: [join(root, "src/web/static.html")],
  outdir: out,
  target: "browser",
  minify: true,
  define: { "process.env.NODE_ENV": JSON.stringify("production") },
});

if (!res.success) {
  for (const log of res.logs) console.error("[static]", log);
  process.exit(1);
}

renameSync(join(out, "static.html"), join(out, "index.html"));
const wasmSrc = join(root, "node_modules/sql.js/dist/sql-wasm-browser.wasm");
const wasmDest = join(out, "sql-wasm.wasm");
copyFileSync(wasmSrc, wasmDest);
copyFileSync(join(root, "LICENSE"), join(out, "LICENSE"));

const interLicense = readFileSync(
  join(root, "node_modules/@fontsource-variable/inter/LICENSE"),
  "utf8",
).trim();
const geistMonoLicense = readFileSync(
  join(root, "node_modules/@fontsource-variable/geist-mono/LICENSE"),
  "utf8",
).trim();
const fontsLicense = [
  "Self-hosted variable fonts bundled in this build (SIL Open Font License 1.1).",
  "",
  "=== @fontsource-variable/inter@5.3.0 (files/inter-latin-wght-normal.woff2) ===",
  interLicense,
  "",
  "=== @fontsource-variable/geist-mono@5.3.1 (files/geist-mono-latin-wght-normal.woff2) ===",
  geistMonoLicense,
  "",
].join("\n");
writeFileSync(join(out, "FONTS-LICENSE.txt"), fontsLicense);
copyFileSync(join(root, "THIRD-PARTY-NOTICES.md"), join(out, "THIRD-PARTY-NOTICES.md"));

const fontOutputs = res.outputs.filter((o) => /\.(?:woff2?|ttf|otf|eot)$/i.test(o.path));
if (fontOutputs.length !== 2) {
  console.error(`[static] expected exactly 2 font files, found ${fontOutputs.length}`);
  process.exit(1);
}

const wasmBytes = Bun.file(wasmDest).size;
const bundleBytes = res.outputs.reduce((acc, o) => acc + o.size, 0);
console.info(
  `static: ${res.outputs.length + 1} files, ${((bundleBytes + wasmBytes) / 1024).toFixed(1)} KiB (bundle ${(bundleBytes / 1024).toFixed(1)} KiB + sql-wasm.wasm ${(wasmBytes / 1024).toFixed(1)} KiB)`,
);

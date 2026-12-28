/**
 * Production build check: bundles the React client and the server to dist/.
 * `bun run start` serves from source (the server bundles the client in memory
 * at startup); this script proves both bundles build cleanly with minification.
 */
import { rmSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const out = join(root, "dist");
rmSync(join(out, "web"), { recursive: true, force: true });
rmSync(join(out, "server"), { recursive: true, force: true });

const web = await Bun.build({
  entrypoints: [join(root, "src/web/index.html")],
  outdir: join(out, "web"),
  target: "browser",
  minify: true,
  define: { "process.env.NODE_ENV": JSON.stringify("production") },
});
const server = await Bun.build({
  entrypoints: [join(root, "src/server/main.ts")],
  outdir: join(out, "server"),
  target: "bun",
  minify: true,
});

let failed = false;
for (const [name, result] of [
  ["web", web],
  ["server", server],
] as const) {
  if (!result.success) {
    failed = true;
    for (const log of result.logs) console.error(`[${name}]`, log);
    continue;
  }
  const bytes = result.outputs.reduce((acc, o) => acc + o.size, 0);
  console.info(`${name}: ${result.outputs.length} files, ${(bytes / 1024).toFixed(1)} KiB`);
}
const webFonts = web.outputs.filter((o) => /\.(?:woff2?|ttf|otf|eot)$/i.test(o.path));
if (webFonts.length !== 2) {
  console.error(`[web] expected exactly 2 font files, found ${webFonts.length}`);
  failed = true;
}
if (failed) process.exit(1);

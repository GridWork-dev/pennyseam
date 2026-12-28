import { join } from "node:path";
import { APP } from "../src/shared/brand.ts";

const ROOT = join(import.meta.dir, "..");

async function freePort(): Promise<number> {
  const s = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("") });
  const port = s.port ?? 0;
  await s.stop(true);
  return port;
}

export async function timedFetch(url: string, init: RequestInit = {}): Promise<Response> {
  const c = new AbortController();
  const t = setTimeout(() => c.abort(), 10_000);
  try {
    return await fetch(url, { ...init, signal: c.signal });
  } finally {
    clearTimeout(t);
  }
}

export async function startServer(
  db: string,
): Promise<{ proc: ReturnType<typeof Bun.spawn>; base: string }> {
  const port = await freePort();
  const proc = Bun.spawn(
    [process.execPath, "--no-env-file", "run", join(ROOT, "src/server/main.ts")],
    {
      cwd: ROOT,
      env: {
        [`${APP.envPrefix}_PORT`]: String(port),
        [`${APP.envPrefix}_DB`]: db,
      },
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i += 1) {
    try {
      if ((await timedFetch(`${base}/health`)).ok) return { proc, base };
    } catch {
      // not up yet
    }
    await Bun.sleep(100);
  }
  proc.kill("SIGKILL");
  throw new Error("server did not start");
}

export async function stop(
  proc: ReturnType<typeof Bun.spawn>,
  signal: "SIGINT" | "SIGTERM",
): Promise<{ code: number | null; out: string }> {
  proc.kill(signal);
  const code = await Promise.race([proc.exited, Bun.sleep(15_000).then(() => null)]);
  const out = await new Response(proc.stdout as ReadableStream).text();
  return { code, out };
}

import type { Db } from "../shared/db.ts";

/**
 * Graceful shutdown on SIGINT / SIGTERM:
 * 1. stop accepting connections and let in-flight requests finish (bounded),
 * 2. checkpoint the WAL into the main database file and truncate it,
 * 3. close the database, then exit 0.
 * After this, the .sqlite file on its own holds every committed change.
 */
export function installGracefulShutdown(opts: {
  server: { stop: (closeActiveConnections?: boolean) => Promise<void> };
  db: Db;
  drainTimeoutMs?: number;
  exit?: (code: number) => void;
}): (signal: string) => Promise<void> {
  const exit = opts.exit ?? ((code: number) => process.exit(code));
  let stopping = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (stopping) return;
    stopping = true;
    console.info(`${signal}: draining requests, then closing the database`);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<"timeout">((resolve) => {
      timer = setTimeout(() => resolve("timeout"), opts.drainTimeoutMs ?? 5000);
    });
    const drained = await Promise.race([
      opts.server.stop().then(() => "drained" as const),
      timedOut,
    ]);
    clearTimeout(timer);
    if (drained === "timeout") await opts.server.stop(true);
    let code = 0;
    try {
      opts.db.run("PRAGMA wal_checkpoint(TRUNCATE)");
      opts.db.close();
    } catch (e) {
      console.error("database close failed", e instanceof Error ? e.message : e);
      code = 1;
    }
    console.info(`stopped (${drained})`);
    exit(code);
  };
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, () => {
      void shutdown(signal);
    });
  }
  return shutdown;
}

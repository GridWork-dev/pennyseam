import { afterAll, describe, expect, test } from "bun:test";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startServer, stop, timedFetch } from "./demo-process.ts";

/**
 * End-to-end: a real server process holding uncommitted-to-file (WAL) data,
 * the documented sqlite3 `.backup` / verify / restore procedure, and graceful
 * shutdown on SIGINT and SIGTERM.
 */

const SQLITE3 = Bun.which("sqlite3");
const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});
const tempDir = (): string => {
  const d = mkdtempSync(join(tmpdir(), "ps-backup-"));
  dirs.push(d);
  return d;
};

function sqlite(db: string, sql: string): string {
  if (!SQLITE3) throw new Error("sqlite3 CLI is required for this test (docs/schema.md uses it)");
  const res = Bun.spawnSync([SQLITE3, "-bail", db, sql], {
    stdin: "ignore",
    env: { PATH: process.env.PATH ?? "/usr/bin:/bin" },
  });
  if (res.exitCode !== 0)
    throw new Error(`sqlite3 failed (${res.exitCode}): ${res.stderr.toString()}`);
  return res.stdout.toString().trim();
}

/** Bytes in a database's WAL sidecar (some platforms may keep an empty one). */
const walBytes = (db: string): number =>
  existsSync(`${db}-wal`) ? readFileSync(`${db}-wal`).length : 0;

const counts = (db: string): Record<string, number> =>
  Object.fromEntries(
    ["transactions", "classification_events", "rules", "subscriptions", "alerts"].map((t) => [
      t,
      Number(sqlite(db, `SELECT COUNT(*) FROM ${t}`)),
    ]),
  );

const choices = (db: string): string =>
  sqlite(
    db,
    "SELECT (SELECT status || '@' || cancelled_on FROM subscriptions WHERE merchant_key = 'CRANKREEL') || ' / ' || (SELECT COUNT(*) FROM alerts WHERE dismissed_at = 'kept-by-test' OR dismissed_at LIKE '2%' AND title LIKE 'New subscription: Needleweir%')",
  );

async function makeChoices(base: string): Promise<void> {
  const page = await timedFetch(`${base}/`);
  const cookie = (page.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  const { csrfToken } = (await (
    await timedFetch(`${base}/api/session`, { headers: { cookie } })
  ).json()) as { csrfToken: string };
  const send = (method: string, path: string, body: unknown) =>
    timedFetch(`${base}${path}`, {
      method,
      headers: {
        cookie,
        origin: base,
        "content-type": "application/json",
        "x-csrf-token": csrfToken,
      },
      body: JSON.stringify(body),
    });
  const subs = (await (
    await timedFetch(`${base}/api/subscriptions`, { headers: { cookie } })
  ).json()) as { subscriptions: { id: number; merchantKey: string }[] };
  const crankreel = subs.subscriptions.find((s) => s.merchantKey === "CRANKREEL");
  if (!crankreel) throw new Error("no Crankreel subscription");
  expect(
    (
      await send("PATCH", `/api/subscriptions/${crankreel.id}`, {
        status: "cancelled",
        cancelledOn: "2026-12-10",
      })
    ).status,
  ).toBe(200);
  const alerts = (await (
    await timedFetch(`${base}/api/alerts?state=open`, { headers: { cookie } })
  ).json()) as { alerts: { id: number; title: string }[] };
  const audio = alerts.alerts.find((a) => a.title.startsWith("New subscription: Needleweir"));
  if (!audio) throw new Error("no Needleweir alert");
  expect((await send("POST", `/api/alerts/${audio.id}/dismiss`, { dismissed: true })).status).toBe(
    200,
  );
}

const EXPECTED_CHOICES = "cancelled@2026-12-10 / 1";

describe("WAL-safe backup and restore with a running server", () => {
  test("sqlite3 is available (the documented procedure needs it)", () => {
    expect(SQLITE3).not.toBeNull();
  });

  test("backup captures WAL-only commits and user choices; restore uses a fresh path; SIGINT and SIGTERM checkpoint", async () => {
    const dir = tempDir();
    const dbFile = join(dir, "pennyseam.sqlite");
    const first = await startServer(dbFile);
    await makeChoices(first.base);

    // The committed data really is (partly) only in the WAL right now.
    expect(walBytes(dbFile)).toBeGreaterThan(0);
    const activeCounts = counts(dbFile);
    expect(activeCounts.transactions).toBe(649);
    mkdirSync(join(dir, "naive"));
    copyFileSync(dbFile, join(dir, "naive", "copy.sqlite"));
    expect(
      Number(sqlite(join(dir, "naive", "copy.sqlite"), "SELECT COUNT(*) FROM transactions")),
    ).toBeLessThan(649);

    // Documented backup while the server runs, then verification.
    const backup = join(dir, "backups", "pennyseam-test.sqlite");
    mkdirSync(join(dir, "backups"));
    sqlite(dbFile, `.backup '${backup}'`);
    expect(sqlite(backup, "PRAGMA integrity_check;")).toBe("ok");
    expect(counts(backup)).toEqual(activeCounts);
    expect(choices(backup)).toBe(EXPECTED_CHOICES);
    expect(walBytes(backup)).toBe(0);

    // SIGINT drains and checkpoints: the main file alone is now complete.
    const stopped = await stop(first.proc, "SIGINT");
    expect(stopped.code).toBe(0);
    expect(stopped.out).toContain("SIGINT: draining requests");
    expect(walBytes(dbFile)).toBe(0);
    copyFileSync(dbFile, join(dir, "naive", "after-stop.sqlite"));
    expect(counts(join(dir, "naive", "after-stop.sqlite"))).toEqual(activeCounts);
    expect(choices(join(dir, "naive", "after-stop.sqlite"))).toBe(EXPECTED_CHOICES);
    const originalBytes = readFileSync(dbFile);
    const backupBytes = readFileSync(backup);

    // Restore into a fresh path (no sidecars), then serve from it.
    const restored = join(dir, "restored.sqlite");
    for (const f of [restored, `${restored}-wal`, `${restored}-shm`])
      expect(existsSync(f)).toBe(false);
    sqlite(backup, `.backup '${restored}'`);
    expect(sqlite(restored, "PRAGMA integrity_check;")).toBe("ok");
    expect(counts(restored)).toEqual(activeCounts);
    const second = await startServer(restored);
    const health = await timedFetch(`${second.base}/health`);
    expect(health.status).toBe(200);
    const stoppedTerm = await stop(second.proc, "SIGTERM");
    expect(stoppedTerm.code).toBe(0);
    expect(stoppedTerm.out).toContain("SIGTERM: draining requests");
    expect(choices(restored)).toBe(EXPECTED_CHOICES);

    // The original and the backup were never modified.
    expect(Buffer.compare(readFileSync(dbFile), originalBytes)).toBe(0);
    expect(Buffer.compare(readFileSync(backup), backupBytes)).toBe(0);
  }, 60_000);
});

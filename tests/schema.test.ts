import { afterAll, describe, expect, test } from "bun:test";
import { linkSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../src/server/config.ts";
import {
  openDatabase,
  resetSchema,
  resolveDbPath,
  SCHEMA_VERSION,
} from "../src/server/db/schema.ts";
import { seedDemo } from "../src/server/seed/seed.ts";
import { APP } from "../src/shared/brand.ts";
import type { Db } from "../src/shared/db.ts";

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});
const tempPath = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "ps-schema-"));
  dirs.push(dir);
  return join(dir, "finance.sqlite");
};
const columns = (db: Db, table: string): string[] =>
  db
    .query<{ name: string }, []>(`PRAGMA table_info(${table})`)
    .all()
    .map((c) => c.name);
const version = (db: Db): string =>
  db.query<{ value: string }, []>("SELECT value FROM meta WHERE key = 'schema_version'").get()
    ?.value ?? "";

describe("schema and database safety", () => {
  test("a new database initializes at v1 with all required columns and WAL on file", () => {
    const path = tempPath();
    const db = openDatabase(path);
    expect(SCHEMA_VERSION).toBe(1);
    expect(version(db)).toBe("1");
    expect(columns(db, "subscriptions")).toContain("detected");
    expect(columns(db, "alerts")).toContain("active");
    expect(db.query<{ journal_mode: string }, []>("PRAGMA journal_mode").get()?.journal_mode).toBe(
      "wal",
    );
    db.close();
  });

  test("a database from a newer build is refused", () => {
    const path = tempPath();
    const db = openDatabase(path);
    db.run("UPDATE meta SET value = '99' WHERE key = 'schema_version'");
    db.close();
    expect(() => openDatabase(path)).toThrow(/newer than this build/);
  });

  test("unknown tables veto opening and reset", () => {
    const db = openDatabase(":memory:");
    db.run("CREATE TABLE extra_table (id INTEGER)");
    expect(() => resetSchema(db)).toThrow("unrecognised tables");
    db.close();
  });

  test("unsafe database paths and hardlinks are rejected", () => {
    const dbVar = `${APP.envPrefix}_DB`;
    for (const bad of ["file:demo.sqlite", "../db", "bad\0db", ""]) {
      expect(() => loadConfig({ [dbVar]: bad })).toThrow();
    }
    const path = tempPath();
    openDatabase(path).close();
    const hard = `${path}.hard`;
    linkSync(path, hard);
    expect(() => resolveDbPath(hard)).toThrow("unsafe database file");
  });

  test("resetSchema recreates a clean schema and preserves immutability triggers", () => {
    const db = openDatabase(":memory:");
    seedDemo(db);
    resetSchema(db);
    expect(version(db)).toBe("1");
    expect(db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM transactions").get()?.n).toBe(0);
    seedDemo(db);
    expect(() => db.run("DELETE FROM transactions WHERE id = 1")).toThrow(/immutable/);
    db.close();
  });
});

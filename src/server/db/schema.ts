import { Database, type SQLQueryBindings } from "bun:sqlite";
import { chmodSync, lstatSync, realpathSync } from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";
import { APP } from "../../shared/brand.ts";
import type { Db, DbStatement, DbTransaction, SqlParam } from "../../shared/db.ts";
import { migrate } from "./ddl.ts";

export { DDL, migrate, resetSchema, SCHEMA_VERSION, TABLES } from "./ddl.ts";

function canonicalPath(parent: string): string {
  const suffix: string[] = [];
  while (!lstatSync(parent, { throwIfNoEntry: false })) {
    suffix.unshift(basename(parent));
    parent = dirname(parent);
  }
  return join(realpathSync(parent), ...suffix);
}

/**
 * Validates and canonicalises a SQLite path before opening it.
 * Rejects SQLite URI strings, null bytes, traversal segments, symlinks,
 * hardlinks and non-regular files.
 */
export function resolveDbPath(path: string): string {
  if (path === ":memory:") return path;
  if (!path || path.includes("\0") || path.startsWith("file:") || path.split(sep).includes("..")) {
    throw new Error(`${APP.envPrefix}_DB is invalid`);
  }
  const canonical = canonicalPath(resolve(path));
  const file = lstatSync(canonical, { throwIfNoEntry: false });
  if (file && (!file.isFile() || file.nlink !== 1)) {
    throw new Error("unsafe database file");
  }
  return canonical;
}

export function wrapBunDatabase(raw: Database): Db {
  return {
    run(sql: string): unknown {
      return raw.run(sql);
    },
    query<Row = unknown, Params extends SqlParam[] = SqlParam[]>(
      sql: string,
    ): DbStatement<Row, Params> {
      const stmt = raw.query<Row, SQLQueryBindings[]>(sql);
      return {
        get(...params: Params): Row | null {
          return stmt.get(...params);
        },
        all(...params: Params): Row[] {
          return stmt.all(...params);
        },
        run(...params: Params): { changes: number } {
          return stmt.run(...params);
        },
      };
    },
    transaction<T>(fn: () => T): DbTransaction<T> {
      return raw.transaction(fn);
    },
    close(): void {
      raw.close();
    },
  };
}

export function openDatabase(path: string): Db {
  const resolved = resolveDbPath(path);
  const raw = new Database(resolved, { create: true, strict: true });
  const db = wrapBunDatabase(raw);
  try {
    db.run("PRAGMA foreign_keys = ON");
    db.run("PRAGMA recursive_triggers = ON");
    db.run("PRAGMA busy_timeout = 5000");
    migrate(db);
    if (resolved !== ":memory:") {
      db.run("PRAGMA journal_mode = WAL");
      chmodSync(resolved, 0o600);
      for (const suffix of ["-wal", "-shm"]) {
        if (lstatSync(`${resolved}${suffix}`, { throwIfNoEntry: false })) {
          chmodSync(`${resolved}${suffix}`, 0o600);
        }
      }
    }
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

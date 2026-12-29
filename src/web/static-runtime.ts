import initSqlJs, { type SqlJsDatabase } from "sql.js";
import { createApiRouter } from "../server/api/router.ts";
import { migrate } from "../server/db/ddl.ts";
import { systemClock } from "../server/domain/context.ts";
import { AppError } from "../server/domain/errors.ts";
import { seedDemo } from "../server/seed/seed.ts";
import type { Db, DbStatement, DbTransaction, SqlParam } from "../shared/db.ts";
import { ApiError, type Query, setTransport } from "./api.ts";

/**
 * Wraps a `sql.js` WebAssembly SQLite database in the same synchronous `Db`
 * interface used by `bun:sqlite`, so the static browser build runs the exact
 * same schema, triggers, seed generator, domain rules and API router in-tab.
 * Data stays only in browser memory and disappears when the tab closes.
 */
export function wrapSqlJs(raw: SqlJsDatabase): Db {
  let depth = 0;
  const toBind = (params: readonly SqlParam[]): (string | number | Uint8Array | null)[] =>
    params.map((p) => (typeof p === "bigint" ? Number(p) : p));

  return {
    run(sql: string): void {
      raw.exec(sql);
    },
    query<Row = unknown, Params extends SqlParam[] = SqlParam[]>(
      sql: string,
    ): DbStatement<Row, Params> {
      return {
        get(...params: Params): Row | null {
          const stmt = raw.prepare(sql);
          try {
            if (params.length > 0) stmt.bind(toBind(params));
            if (!stmt.step()) return null;
            return stmt.getAsObject() as Row;
          } finally {
            stmt.free();
          }
        },
        all(...params: Params): Row[] {
          const stmt = raw.prepare(sql);
          try {
            if (params.length > 0) stmt.bind(toBind(params));
            const rows: Row[] = [];
            while (stmt.step()) rows.push(stmt.getAsObject() as Row);
            return rows;
          } finally {
            stmt.free();
          }
        },
        run(...params: Params): { changes: number } {
          const stmt = raw.prepare(sql);
          try {
            if (params.length > 0) stmt.bind(toBind(params));
            stmt.step();
            return { changes: raw.getRowsModified() };
          } finally {
            stmt.free();
          }
        },
      };
    },
    transaction<T>(fn: () => T): DbTransaction<T> {
      const exec = (): T => {
        const sp = `sp_${depth}`;
        if (depth === 0) raw.exec("BEGIN IMMEDIATE");
        else raw.exec(`SAVEPOINT ${sp}`);
        depth += 1;
        try {
          const res = fn();
          depth -= 1;
          if (depth === 0) raw.exec("COMMIT");
          else raw.exec(`RELEASE ${sp}`);
          return res;
        } catch (err) {
          depth -= 1;
          if (depth === 0) raw.exec("ROLLBACK");
          else raw.exec(`ROLLBACK TO ${sp}; RELEASE ${sp}`);
          throw err;
        }
      };
      return Object.assign(exec, { immediate: exec });
    },
    close(): void {
      raw.close();
    },
  };
}

function toStringQuery(query?: Query): Record<string, string> {
  const out: Record<string, string> = {};
  if (!query) return out;
  for (const [k, v] of Object.entries(query)) {
    if (v !== undefined && v !== null && v !== "") out[k] = String(v);
  }
  return out;
}

export async function installStaticRuntime(wasmUrl = "./sql-wasm.wasm"): Promise<Db> {
  const SQL = await initSqlJs({ locateFile: () => wasmUrl });
  const db = wrapSqlJs(new SQL.Database());
  db.run("PRAGMA foreign_keys = ON");
  db.run("PRAGMA recursive_triggers = ON");
  migrate(db);
  seedDemo(db);
  const router = createApiRouter({ db, now: systemClock });
  setTransport(async (method, path, query, body) => {
    try {
      return await router.dispatch({
        method,
        pathname: path,
        query: toStringQuery(query),
        readBody: async (maxBytes) => {
          const text = JSON.stringify(body ?? {});
          if (new TextEncoder().encode(text).byteLength > maxBytes) {
            throw new AppError(413, "payload_too_large", "request body is too large");
          }
          return JSON.parse(text) as unknown;
        },
        csrfToken: "in-tab",
      });
    } catch (e) {
      if (e instanceof AppError) {
        throw new ApiError(e.status, e.message, [...(e.details ?? [])], e.confirmToken);
      }
      throw new ApiError(500, e instanceof Error ? e.message : String(e));
    }
  });
  return db;
}

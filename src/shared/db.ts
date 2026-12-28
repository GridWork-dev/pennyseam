/**
 * Minimal synchronous SQLite interface satisfied by both `bun:sqlite`'s
 * `Database` on the server and the in-tab `sql.js` WebAssembly adapter for the
 * static browser demo, so both targets run the exact same schema, seed and
 * domain code.
 */
export type SqlParam = string | number | bigint | Uint8Array | null;

export interface DbStatement<Row, Params extends SqlParam[]> {
  get(...params: Params): Row | null;
  all(...params: Params): Row[];
  run(...params: Params): { changes: number };
}

export interface DbTransaction<T> {
  (): T;
  immediate(): T;
}

export interface Db {
  run(sql: string): unknown;
  query<Row = unknown, Params extends SqlParam[] = SqlParam[]>(
    sql: string,
  ): DbStatement<Row, Params>;
  transaction<T>(fn: () => T): DbTransaction<T>;
  close(): void;
}

declare module "sql.js" {
  export interface SqlJsStatement {
    bind(params?: readonly (string | number | Uint8Array | null)[]): boolean;
    step(): boolean;
    getAsObject(): Record<string, string | number | Uint8Array | null>;
    free(): boolean;
  }

  export interface SqlJsDatabase {
    exec(sql: string): unknown[];
    prepare(sql: string): SqlJsStatement;
    getRowsModified(): number;
    close(): void;
  }

  export interface SqlJsStatic {
    Database: new () => SqlJsDatabase;
  }

  export default function initSqlJs(config?: {
    locateFile?: (file: string) => string;
  }): Promise<SqlJsStatic>;
}

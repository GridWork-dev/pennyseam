import type { Db } from "../../shared/db.ts";

/** Everything domain code needs. `now` is injectable so seeds and tests are deterministic. */
export interface Ctx {
  db: Db;
  now: () => string;
}

export const systemClock = (): string => new Date().toISOString();

export function fixedClock(iso: string): () => string {
  return () => iso;
}

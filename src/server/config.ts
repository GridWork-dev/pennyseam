import { resolve } from "node:path";
import { APP } from "../shared/brand.ts";
import { resolveDbPath } from "./db/schema.ts";

export interface Config {
  port: number;
  dbPath: string;
  production: boolean;
}

const PORT_VAR = `${APP.envPrefix}_PORT`;
const DB_VAR = `${APP.envPrefix}_DB`;
const DEV_VAR = `${APP.envPrefix}_DEV`;

/**
 * Reads app-prefixed settings. Generic variables such as PORT or DATABASE_URL
 * are deliberately ignored so a stray shell variable cannot retarget the app.
 * There is no host setting: the server always binds 127.0.0.1.
 */
export function loadConfig(env: Record<string, string | undefined>): Config {
  const rawPort = env[PORT_VAR] ?? "4317";
  if (!/^\d{1,5}$/.test(rawPort)) throw new Error(`${PORT_VAR} must be a port number`);
  const port = Number(rawPort);
  if (port < 1024 || port > 65535) throw new Error(`${PORT_VAR} must be 1024–65535`);
  const dbPath = resolveDbPath(
    env[DB_VAR] ?? resolve(import.meta.dir, "..", "..", "data", APP.defaultDbFilename),
  );
  return { port, dbPath, production: env[DEV_VAR] !== "1" };
}

import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { APP } from "../shared/brand.ts";
import { loadConfig } from "./config.ts";
import { openDatabase } from "./db/schema.ts";
import { systemClock } from "./domain/context.ts";
import { isEmpty, seedDemo } from "./seed/seed.ts";
import { startServer } from "./server.ts";
import { installGracefulShutdown } from "./shutdown.ts";

const config = loadConfig(process.env);
if (config.dbPath !== ":memory:") {
  mkdirSync(dirname(config.dbPath), { recursive: true, mode: 0o700 });
}
const db = openDatabase(config.dbPath);
if (isEmpty(db)) {
  const seeded = seedDemo(db);
  console.info(`seeded synthetic demo data: ${seeded.transactions} transactions`);
}
const server = await startServer({
  ctx: { db, now: systemClock },
  port: config.port,
  production: config.production,
});
console.info(`${APP.name} (synthetic data) → http://${server.hostname}:${server.port}/`);
installGracefulShutdown({ server, db });

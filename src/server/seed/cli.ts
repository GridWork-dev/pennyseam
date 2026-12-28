import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { loadConfig } from "../config.ts";
import { openDatabase } from "../db/schema.ts";
import { resetDemo } from "./seed.ts";

/** `bun run seed`: wipe the local demo database and re-create the synthetic data. */
const config = loadConfig(process.env);
if (config.dbPath !== ":memory:") {
  mkdirSync(dirname(config.dbPath), { recursive: true, mode: 0o700 });
}
const db = openDatabase(config.dbPath);
const result = resetDemo(db);
console.info(
  `reset ${config.dbPath}: ${result.transactions} synthetic transactions, ${result.alerts} alerts`,
);
db.close();

import { parseCents } from "../../shared/money.ts";
import { sha256Hex } from "../../shared/sha256.ts";
import type { ImportResult } from "../../shared/types.ts";
import { classifyNew, type TxnRow } from "./classification.ts";
import type { Ctx } from "./context.ts";
import { type CsvLine, parseCsvWithLines } from "./csv.ts";
import { addDays, isIsoDate } from "./dates.ts";
import { AppError, invalid } from "./errors.ts";
import { merchantKey } from "./merchant.ts";
import { getAccount } from "./reference.ts";
import { detectSubscriptions } from "./subscriptions.ts";

export const MAX_IMPORT_ROWS = 5000;
export const MAX_IMPORT_BYTES = 2_000_000;
const CSV_LIMITS = { rows: MAX_IMPORT_ROWS + 2, columns: 64, field: 1024 } as const;
const TOO_LARGE = `A file may hold at most ${MAX_IMPORT_ROWS} rows, ${CSV_LIMITS.columns} columns and ${CSV_LIMITS.field}-character fields. Split it into smaller files of whole days.`;
const TOO_LARGE_BYTES = "It is larger than 2 MB. Split it into smaller files of whole days.";
const REQUIRED = ["date", "description", "amount"];
// biome-ignore lint/suspicious/noControlCharactersInRegex: rejecting control characters is the point
const CONTROL = /[\u0000-\u0009\u000b\u000c\u000e-\u001f\u007f]/;

export interface ParsedRow {
  line: number;
  postedOn: string;
  amountCents: number;
  description: string;
  bankCategory: string | null;
  externalRef: string | null;
  original: Record<string, string>;
}

/**
 * True if every cell of a column must say USD: "Currency Code", "txn_curr" or "amount.currency".
 * Numbers under a name such as "Currency Rate" are fine. In doubt it is true: a file is refused
 * rather than read as dollars.
 */
function isCurrencyColumn(header: string, cells: readonly string[]): boolean {
  const words = header
    .replace(/([a-z0-9])(?=[A-Z])|([A-Z])(?=[A-Z][a-z])/g, "$1$2 ")
    .toLowerCase()
    .split(/[^\p{L}]+/u)
    .filter((w) => w !== "");
  const currency = /currency|^(?:ccy|curr)$/;
  if (!words.some((w) => currency.test(w))) return false;
  const namesNumbers =
    words.some((w) => /^(?:amount|rate|value|balance|fee|total)$/.test(w)) &&
    !words.some((w) => /^(?:code|iso)$/.test(w)) &&
    !currency.test(words.at(-1) ?? "");
  return !namesNumbers || cells.some((c) => /\p{L}/u.test(c));
}

/**
 * Parses and validates a statement CSV. Any invalid row rejects the whole
 * file, so an import is all-or-nothing.
 */
export function parseStatement(
  csv: string,
  opts?: { maxDate?: string },
): { rows: ParsedRow[]; skippedZero: number; days: Set<string> } {
  if (new TextEncoder().encode(csv).byteLength > MAX_IMPORT_BYTES) {
    throw new AppError(413, "payload_too_large", TOO_LARGE_BYTES);
  }
  if (csv.includes("\uFFFD")) {
    throw invalid("The file is not valid UTF-8. Save it as UTF-8 CSV and try again.");
  }
  let table: CsvLine[];
  try {
    table = parseCsvWithLines(csv, CSV_LIMITS);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (msg === "CSV limits exceeded") throw invalid(TOO_LARGE);
    throw invalid("The file is not valid CSV. Correct this line and try again.", [msg]);
  }
  const headerRow = table[0];
  if (!headerRow) throw invalid("The file is empty. Choose a CSV file with rows.");
  const header = headerRow.cells;
  if (header.some((v) => /[\r\n]/.test(v))) {
    throw invalid(
      `Line ${headerRow.line} has a line break inside a quoted header. Check it for a stray quote.`,
    );
  }
  if (header.some((v) => CONTROL.test(v))) {
    throw invalid(
      `Line ${headerRow.line} has control characters in the headers. Remove them and try again.`,
    );
  }
  const cols = header.map((h) => h.trim().toLowerCase());
  if (cols.includes("")) {
    throw invalid("The file has an empty column header. Give every column a name.");
  }
  const duplicates = cols.filter((c, i) => cols.indexOf(c) !== i);
  if (duplicates.length > 0) {
    throw invalid("The file has duplicate column headers. Rename or remove them.", [
      `duplicate columns: ${[...new Set(duplicates)].join(", ")}`,
    ]);
  }
  const missing = REQUIRED.filter((c) => !cols.includes(c));
  if (missing.length > 0) {
    throw invalid("The file misses required columns. Name them in its first line.", [
      `required: ${REQUIRED.join(", ")}; missing: ${missing.join(", ")}`,
    ]);
  }
  const body = table.slice(1);
  if (body.length === 0) throw invalid("The file has a header but no rows. Choose another file.");
  if (body.length > MAX_IMPORT_ROWS) throw invalid(TOO_LARGE);
  const currencyCols = header.flatMap((h, i) =>
    isCurrencyColumn(
      h,
      body.map(({ cells }) => cells[i] ?? ""),
    )
      ? [i]
      : [],
  );

  const errors: string[] = [];
  let badRows = 0;
  const rows: ParsedRow[] = [];
  let skippedZero = 0;
  const days = new Set<string>();
  const cell = (r: string[], name: string): string => (r[cols.indexOf(name)] ?? "").trim();
  for (const { line, cells: r } of body) {
    const beforeErrors = errors.length;
    if (r.length !== header.length) {
      errors.push(`line ${line}: expected ${header.length} fields, found ${r.length}`);
      badRows += 1;
      continue;
    }
    const date = cell(r, "date");
    const description = cell(r, "description").replace(/\s+/g, " ");
    const amountText = cell(r, "amount");
    const category = cell(r, "category");
    const reference = cell(r, "reference");
    if (r.some((v) => /[\r\n]/.test(v))) {
      errors.push(`line ${line}: line break inside a quoted field; check for a stray quote`);
    }
    if (r.some((v) => CONTROL.test(v))) {
      errors.push(`line ${line}: control characters are not allowed in CSV fields`);
    }
    for (const ci of currencyCols) {
      const currency = (r[ci] ?? "").trim();
      if (currency.toUpperCase() !== "USD") {
        errors.push(`line ${line}: only USD is supported (found "${currency || "empty"}")`);
      }
    }
    if (!isIsoDate(date)) errors.push(`line ${line}: date must be YYYY-MM-DD`);
    else if (opts?.maxDate && date > opts.maxDate) {
      errors.push(`line ${line}: date ${date} is more than 7 days in the future`);
    }
    if (description.length < 1 || description.length > 200) {
      errors.push(`line ${line}: description must be 1–200 characters`);
    }
    const amount = parseCents(amountText);
    if (amount === null) {
      errors.push(`line ${line}: amount must be a decimal with at most two places`);
    }
    if (category.length > 60) errors.push(`line ${line}: category is longer than 60 characters`);
    if (reference.length > 64 || /[^A-Za-z0-9._:/-]/.test(reference)) {
      errors.push(`line ${line}: reference must be ≤64 characters of A–Z, 0–9, . _ : / -`);
    }
    if (errors.length > beforeErrors) {
      badRows += 1;
      continue;
    }
    days.add(date);
    if (amount === 0) {
      skippedZero += 1;
      continue;
    }
    if (amount === null || errors.length > 0) continue;
    const original: Record<string, string> = {};
    header.forEach((h, hi) => {
      original[h.trim()] = r[hi] ?? "";
    });
    rows.push({
      line,
      postedOn: date,
      amountCents: amount,
      description,
      bankCategory: category.length > 0 ? category : null,
      externalRef: reference.length > 0 ? reference : null,
      original,
    });
  }
  if (badRows > 0) {
    throw invalid(
      `${badRows} row(s) are invalid. Correct or remove these lines and try again.`,
      errors.slice(0, 25),
    );
  }
  return { rows, skippedZero, days };
}

/**
 * Gives each row its identity within an account: date, amount, description,
 * reference, and "the nth such row of this day in this file".
 */
function withKeys(rows: readonly ParsedRow[]): (ParsedRow & { key: string })[] {
  const seen = new Map<string, number>();
  return rows.map((r) => {
    const base = [r.postedOn, r.amountCents, r.description.toUpperCase(), r.externalRef ?? ""].join(
      "\u0000",
    );
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    return { ...r, key: sha256Hex(`${base}\u0000${n}`) };
  });
}

type OnDay = { postedOn: string };

const n = (count: number, word: string): string => `${count} ${word}${count === 1 ? "" : "s"}`;

/** The first `max` items, and how many more days there are. */
function firstDays(items: readonly string[], max: number): string[] {
  const more = items.length - max;
  return more > 0 ? [...items.slice(0, max), `and ${n(more, "more day")}`] : [...items];
}

/**
 * What the file would do, one line per day in doubt and one for the whole file. A day is in doubt
 * if the file brings new rows for it but lacks stored ones.
 */
function review(
  stored: readonly OnDay[],
  notInFile: readonly OnDay[],
  fresh: readonly OnDay[],
): { inDoubt: boolean; lines: string[] } {
  const on = (rows: readonly OnDay[], day: string): number =>
    rows.filter((r) => r.postedOn === day).length;
  const days = [...new Set(notInFile.map((r) => r.postedOn))]
    .filter((day) => on(fresh, day) > 0)
    .sort()
    .map(
      (day) =>
        `${day}: ${n(on(stored, day), "row")} stored, ${on(stored, day) - on(notInFile, day)} of them in this file, ${n(on(fresh, day), "row")} would be new`,
    );
  return {
    inDoubt: days.length > 0,
    lines: [...firstDays(days, 25), `The whole file would add ${n(fresh.length, "row")}`],
  };
}

/**
 * Binds an import confirmation to the target account, the exact CSV file, the
 * exact stored row keys on touched days, and the exact candidate new row keys.
 */
function confirmationToken(
  accountId: number,
  contentSha256: string,
  freshKeys: readonly string[],
  storedKeys: readonly string[],
): string {
  return sha256Hex(
    JSON.stringify({
      v: 1,
      accountId,
      file: contentSha256,
      fresh: [...freshKeys].sort(),
      stored: [...storedKeys].sort(),
    }),
  );
}

/**
 * Stores a statement CSV by whole days, all or nothing. A day is safe to add to
 * when the file holds every row already stored for it. If any day fails that,
 * nothing is written and the caller gets a preview with a `confirmToken` bound
 * to the account, file and exact candidate row keys. Re-submitting with that
 * token writes rows only if the recomputed token still matches inside the same
 * transaction. Stored rows that the file lacks are kept, and the result names
 * their days.
 */
export function importStatement(
  ctx: Ctx,
  input: {
    accountId: number;
    sourceName: string;
    csv: string;
    confirmToken?: string | undefined;
  },
): ImportResult {
  const { db } = ctx;
  if (!getAccount(db, input.accountId)) {
    throw new AppError(404, "not_found", "That account does not exist. Choose another one.");
  }
  const maxDate = addDays(ctx.now().slice(0, 10), 7);
  const parsed = parseStatement(input.csv, { maxDate });
  const rows = withKeys(parsed.rows);
  const rowCount = rows.length + parsed.skippedZero;
  const contentSha256 = sha256Hex(input.csv);
  const warnings = /[\r\n]$/.test(input.csv)
    ? []
    : ["File did not end with a newline; check the last row in case the export was truncated."];
  return db
    .transaction(() => {
      const fileKeys = new Set(rows.map((r) => r.key));
      const stored = db
        .query<{ key: string; postedOn: string }, [number]>(
          "SELECT source_key AS key, posted_on AS postedOn FROM transactions WHERE account_id = ?1",
        )
        .all(input.accountId)
        .filter((s) => parsed.days.has(s.postedOn));
      const storedKeys = new Set(stored.map((s) => s.key));
      const fresh = rows.filter((r) => !storedKeys.has(r.key));
      const notInFile = stored.filter((s) => !fileKeys.has(s.key));
      const { inDoubt, lines } = review(stored, notInFile, fresh);
      const expectedToken = confirmationToken(
        input.accountId,
        contentSha256,
        fresh.map((r) => r.key),
        stored.map((s) => s.key),
      );
      if (input.confirmToken !== undefined) {
        if (!inDoubt || input.confirmToken !== expectedToken) {
          throw new AppError(
            409,
            "conflict",
            "The data changed since this preview. Look again.",
            lines,
          );
        }
      } else if (inDoubt) {
        throw new AppError(
          409,
          "conflict",
          "Some days do not match the rows already stored. A file should hold whole days: cancel and export those days again, or add only the rows that are not there yet.",
          lines,
          expectedToken,
        );
      }
      if (notInFile.length > 0) {
        const days = [...new Set(notInFile.map((r) => r.postedOn))].sort();
        warnings.push(
          `This file does not have ${n(notInFile.length, "stored row")} of these days: ${firstDays(days, 5).join(", ")}. Nothing was removed, so the totals still count them.`,
        );
      }

      const at = ctx.now();
      const batch = db
        .query<{ id: number }, [number, string, string, string, number, number, number]>(
          `INSERT INTO import_batches (account_id, source_name, content_sha256, imported_at, row_count, inserted_count, duplicate_count)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7) RETURNING id`,
        )
        .get(
          input.accountId,
          input.sourceName,
          contentSha256,
          at,
          rowCount,
          fresh.length,
          rows.length - fresh.length,
        );
      if (!batch) throw new Error("import batch insert failed");
      const insert = db.query<TxnRow, (string | number | null)[]>(
        `INSERT INTO transactions (account_id, source_key, posted_on, amount_cents, description, merchant_key, bank_category, external_ref, original_json, import_batch_id, created_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
       RETURNING *`,
      );
      for (const r of fresh) {
        const txn = insert.get(
          input.accountId,
          r.key,
          r.postedOn,
          r.amountCents,
          r.description,
          merchantKey(r.description),
          r.bankCategory,
          r.externalRef,
          JSON.stringify(r.original),
          batch.id,
          at,
        );
        if (!txn) throw new Error("transaction insert failed");
        classifyNew(ctx, txn);
      }
      return {
        batchId: batch.id,
        rowCount,
        insertedCount: fresh.length,
        duplicateCount: rows.length - fresh.length,
        skippedZeroCount: parsed.skippedZero,
        alertsCreated: fresh.length > 0 ? detectSubscriptions(ctx) : 0,
        ...(warnings.length > 0 ? { warnings } : {}),
      };
    })
    .immediate();
}

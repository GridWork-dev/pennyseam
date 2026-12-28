export interface CsvLine {
  line: number;
  cells: string[];
}

/**
 * Minimal RFC 4180 CSV parser: quoted fields, doubled quotes, CRLF or LF.
 * Throws on an unterminated quote. Blank lines are skipped while keeping
 * each non-blank row's 1-based starting line number in the input file.
 */
export function parseCsvWithLines(
  text: string,
  limits?: { rows: number; columns: number; field: number },
): CsvLine[] {
  const rows: CsvLine[] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  let closed = false;
  let i = 0;
  let lineNo = 1;
  let rowStartLine = 1;
  const src = text.startsWith("\uFEFF") ? text.slice(1) : text;
  while (i < src.length) {
    const ch = src[i];
    if (
      limits &&
      (rows.length >= limits.rows || row.length >= limits.columns || field.length > limits.field)
    )
      throw new Error("CSV limits exceeded");
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
        closed = true;
        i += 1;
        continue;
      }
      if (ch === "\r" && src[i + 1] === "\n") {
        field += "\r\n";
        lineNo += 1;
        i += 2;
        continue;
      }
      if (ch === "\n" || ch === "\r") lineNo += 1;
      field += ch;
      i += 1;
      continue;
    }
    if (closed && ch !== "," && ch !== "\r" && ch !== "\n") {
      throw new Error(`line ${lineNo}: unexpected text after closing quote`);
    }
    if (ch === '"' && field.length > 0) {
      throw new Error(`line ${lineNo}: unexpected quote inside unquoted field`);
    }
    closed = false;
    if (ch === '"' && field.length === 0) {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i += 1;
      row.push(field);
      if (row.some((f) => f.length > 0)) rows.push({ line: rowStartLine, cells: row });
      row = [];
      field = "";
      lineNo += 1;
      rowStartLine = lineNo;
    } else {
      field += ch;
    }
    i += 1;
  }
  if (inQuotes) throw new Error(`line ${rowStartLine}: unterminated quoted field`);
  if (limits && (row.length >= limits.columns || field.length > limits.field))
    throw new Error("CSV limits exceeded");
  row.push(field);
  if (row.some((f) => f.length > 0)) rows.push({ line: rowStartLine, cells: row });
  return rows;
}

export function parseCsv(
  text: string,
  limits?: { rows: number; columns: number; field: number },
): string[][] {
  return parseCsvWithLines(text, limits).map((r) => r.cells);
}

/** Escape text before CSV quoting so spreadsheets treat formulas as literal text. */
export function toCsvField(value: string): string {
  if (/^[=+@\t\r\n-]/.test(value)) value = `'${value}`;
  return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

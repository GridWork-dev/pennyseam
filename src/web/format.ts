export { formatCents, formatCentsCompact } from "../shared/money.ts";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "2026-03" → "Mar 2026" (or "Mar" when short). */
export function monthLabel(month: string, short = false): string {
  const [y, m] = month.split("-");
  const name = MONTHS[Number(m) - 1] ?? month;
  return short ? name : `${name} ${y}`;
}

/** "2026-03-07" → "Mar 7, 2026". */
export function dateLabel(date: string): string {
  const [y, m, d] = date.split("-");
  return `${MONTHS[Number(m) - 1] ?? m} ${Number(d)}, ${y}`;
}

export function dateTimeLabel(iso: string): string {
  return `${dateLabel(iso.slice(0, 10))} ${iso.slice(11, 16)} UTC`;
}

/** Last `n` months ending at `end` (YYYY-MM), oldest first. */
export function lastMonths(end: string, n: number): string[] {
  const [y, m] = end.split("-").map(Number);
  const base = (y ?? 2000) * 12 + ((m ?? 1) - 1);
  return Array.from({ length: n }, (_, i) => {
    const t = base - (n - 1 - i);
    return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, "0")}`;
  });
}

/** Parses a user-typed dollar amount into integer cents (max two decimals). */
export function parseDollars(input: string): number | null {
  const m = /^\s*(-)?\$?\s*(?:(\d{1,3}(?:,\d{3})+|\d{1,9})(?:\.(\d{0,2}))?|\.(\d{1,2}))\s*$/.exec(
    input,
  );
  if (!m) return null;
  const whole = (m[2] ?? "").replace(/,/g, "");
  if (whole.length > 9) return null;
  const frac = m[3] ?? m[4] ?? "";
  const cents = Number(whole || "0") * 100 + Number(frac.padEnd(2, "0"));
  return cents === 0 ? 0 : m[1] ? -cents : cents;
}

export function centsToInput(cents: number): string {
  const abs = Math.abs(cents);
  return `${cents < 0 ? "-" : ""}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}

/** Inclusive date bounds (YYYY-MM-DD) for a YYYY-MM range. */
export function monthRangeDates(fromMonth: string, toMonth: string): { from: string; to: string } {
  const [y, m] = toMonth.split("-").map(Number);
  const last = new Date(Date.UTC(y ?? 2000, m ?? 1, 0)).getUTCDate();
  return {
    from: `${fromMonth}-01`,
    to: `${toMonth}-${String(last).padStart(2, "0")}`,
  };
}

/** Browser's local calendar date as YYYY-MM-DD. */
export function localToday(now = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

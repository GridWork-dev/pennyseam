/**
 * Money is always integer cents. Nothing in this app stores, sums or compares
 * floating-point currency values.
 */

/** Largest absolute amount accepted for one charge or split line: $10,000,000.00. */
export const MAX_ABS_CENTS = 1_000_000_000;

/** "12", "12.3", "12.34", ".5", ".50"; at most ten whole digits and two decimals. */
const DECIMAL_RE = /^([+-])?(?:(\d{1,10})(?:\.(\d{1,2}))?|\.(\d{1,2}))$/;

/**
 * Parses a decimal string such as "-12.34", "12.3", ".50" or "1200" into integer
 * cents. Rejects more than two decimals, exponents, thousands separators and
 * anything beyond {@link MAX_ABS_CENTS}. Returns null when invalid.
 */
export function parseCents(input: string): number | null {
  const trimmed = input.trim().replace(/^\$/, "");
  const m = DECIMAL_RE.exec(trimmed.startsWith("-$") ? `-${trimmed.slice(2)}` : trimmed);
  if (!m) return null;
  const sign = m[1] === "-" ? -1 : 1;
  const whole = Number(m[2] ?? "0");
  const frac = Number((m[3] ?? m[4] ?? "").padEnd(2, "0"));
  const cents = sign * (whole * 100 + frac);
  if (!Number.isSafeInteger(cents) || Math.abs(cents) > MAX_ABS_CENTS) return null;
  return cents === 0 ? 0 : cents;
}

/** Formats integer cents as US dollars, e.g. -123456 → "-$1,234.56". */
export function formatCents(cents: number, opts: { signed?: boolean } = {}): string {
  const negative = cents < 0;
  const abs = Math.abs(cents);
  const whole = Math.floor(abs / 100);
  const frac = String(abs % 100).padStart(2, "0");
  const grouped = String(whole).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const sign = negative ? "-" : opts.signed && cents > 0 ? "+" : "";
  return `${sign}$${grouped}.${frac}`;
}

/** Compact dollars for chart axes: 1234567 cents → "$12k". */
export function formatCentsCompact(cents: number): string {
  const dollars = Math.abs(cents) / 100;
  const sign = cents < 0 ? "-" : "";
  if (dollars >= 1_000_000) return `${sign}$${(dollars / 1_000_000).toFixed(1)}M`;
  if (dollars >= 10_000) return `${sign}$${Math.round(dollars / 1000)}k`;
  if (dollars >= 1_000) return `${sign}$${(dollars / 1000).toFixed(1)}k`;
  return `${sign}$${Math.round(dollars)}`;
}

/**
 * Splits `total` integer cents across `weights` using the largest-remainder
 * method, so the parts always sum exactly to `total`. Ties go to the earlier
 * index, which keeps results deterministic. Works for negative totals.
 */
export function allocateLargestRemainder(total: number, weights: readonly number[]): number[] {
  if (!Number.isSafeInteger(total)) throw new RangeError("total must be integer cents");
  if (weights.length === 0) throw new RangeError("at least one weight is required");
  if (weights.some((w) => !Number.isFinite(w) || w < 0)) {
    throw new RangeError("weights must be finite and non-negative");
  }
  const weightSum = weights.reduce((a, b) => a + b, 0);
  if (weightSum <= 0) throw new RangeError("weights must not all be zero");

  const sign = total < 0 ? -1 : 1;
  const abs = Math.abs(total);
  const raw = weights.map((w) => (abs * w) / weightSum);
  const floors = raw.map((r) => Math.floor(r));
  let remaining = abs - floors.reduce((a, b) => a + b, 0);
  const order = raw
    .map((r, i) => ({ i, rem: r - Math.floor(r) }))
    .sort((a, b) => b.rem - a.rem || a.i - b.i);
  for (const { i } of order) {
    if (remaining <= 0) break;
    floors[i] = (floors[i] ?? 0) + 1;
    remaining -= 1;
  }
  return floors.map((f) => (f === 0 ? 0 : sign * f));
}

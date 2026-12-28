const PREFIXES = /^(?:POS|ACH|DEBIT|CREDIT|PURCHASE|RECURRING|ONLINE|CARD|WALLET CARD)\s+/;
const ACRONYMS = new Set(["ai", "api", "ci", "db", "dns", "llc", "ui"]);
const BILLING_TAGS = new Set(
  "API ANNUAL BILLING FEE INV INVOICE MEMBERSHIP MONTHLY ORDER PAYMENT PERSONAL PLAN PRO REF RENEWAL SUBSCRIPTION TEAM USAGE".split(
    " ",
  ),
);
const MONTHS = new Set(
  "JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC JANUARY FEBRUARY MARCH APRIL JUNE JULY AUGUST SEPTEMBER OCTOBER NOVEMBER DECEMBER".split(
    " ",
  ),
);

/** A brand name such as "7TINSMITHS" or "1HEDDLE": 1–2 digits beside one word, not a date or tag. */
function isNameWithDigits(token: string): boolean {
  const word = /^(?:\d{1,2}(\p{L}{3,})|(\p{L}{3,})\d{1,2})$/u.exec(token);
  const letters = word?.[1] ?? word?.[2];
  return letters !== undefined && !MONTHS.has(letters) && !BILLING_TAGS.has(letters);
}

function normalizeFragment(raw: string, allowDigitName = true): string {
  let s = raw.trim();
  for (let i = 0; i < 3; i += 1) s = s.replace(PREFIXES, "");
  const cheque = /^(CHECK|CHEQUE)\s+#?(\d{1,12})\b/.exec(s);
  if (cheque) return `${cheque[1]} ${cheque[2]}`;
  const tokens = s
    .replace(/[^\p{L}\p{M}\p{N}&' ]+/gu, " ")
    .split(/\s+/)
    .filter(
      (t, i) =>
        t.length > 0 && (!/\d/.test(t) || (allowDigitName && i === 0 && isNameWithDigits(t))),
    );
  return tokens.join(" ").slice(0, 60).trim();
}

/** Nothing but months and, where allowed, billing words such as INVOICE or PLAN. */
function isTag(normalized: string, billingWords: boolean): boolean {
  if (normalized.length === 0) return true;
  return normalized.split(" ").every((t) => MONTHS.has(t) || (billingWords && BILLING_TAGS.has(t)));
}

/**
 * Normalizes a raw statement description into a stable merchant key, e.g.
 * "KILNRACK COMPUTE*INV-88213" → "KILNRACK COMPUTE", "HEDDLEPIN AI*OCT 2026" →
 * "HEDDLEPIN AI", "PEBBLEKNOT *CRANKREEL" → "CRANKREEL", and "BRM*SHOP A" →
 * "BRM SHOP A". Preserves leading brand names with digits ("7TINSMITHS",
 * "1HEDDLE") and numbered cheques ("CHECK 1042") while stripping store
 * numbers, billing dates and alphanumeric reference codes.
 */
export function merchantKey(description: string): string {
  const s = description.toUpperCase().normalize("NFKC");
  const star = s.indexOf("*");
  if (star > 0) {
    const before = s.slice(0, star);
    const after = s.slice(star + 1);
    const spacedStar = /\s$/.test(before) || /^\s/.test(after);
    const left = normalizeFragment(before, true);
    const right = normalizeFragment(after, spacedStar);
    if (spacedStar) {
      // "* INVOICE 42" is a bill; "* INVOICE" alone may be a shop.
      if (!isTag(right, /\d/.test(after))) return right;
      return left.length > 0 ? left : "UNKNOWN";
    }
    if (isTag(right, true)) {
      return left.length > 0 ? left : "UNKNOWN";
    }
    // Unspaced "*" with a non-tag shop name on the right: keep both parts so shops stay distinct.
    const combined = [left, right]
      .filter((p) => p.length > 0)
      .join(" ")
      .slice(0, 60)
      .trim();
    return combined.length > 0 ? combined : "UNKNOWN";
  }
  const key = normalizeFragment(s, true);
  return key.length > 0 ? key : "UNKNOWN";
}

/** Title-cases a merchant key for display: "HEDDLEPIN AI" → "Heddlepin AI", "CHALKSIGN DNS" → "Chalksign DNS". */
export function merchantLabel(key: string): string {
  return key
    .toLowerCase()
    .split(" ")
    .map((w) =>
      w.length <= 2 || ACRONYMS.has(w) ? w.toUpperCase() : (w[0]?.toUpperCase() ?? "") + w.slice(1),
    )
    .join(" ");
}

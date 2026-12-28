import type { Db } from "../../shared/db.ts";
import { allocateLargestRemainder, formatCents } from "../../shared/money.ts";
import type { Alert, AlertKind, Scope, Subscription } from "../../shared/types.ts";
import type { Ctx } from "./context.ts";
import { addDays, addMonths, daysBetween, isIsoDate } from "./dates.ts";
import { AppError, invalid, notFound } from "./errors.ts";
import { merchantLabel } from "./merchant.ts";

/**
 * A charge is "one period later" when it posts within a few days of the same
 * calendar day one month (or one year) after the previous one. Starting a
 * series uses the tighter window (±3 / ±7 days); once established, usage-based
 * series and same-price fixed charges tolerate ±10 / ±15 days of drift, fixed
 * price changes tolerate ±5 / ±10 days, and up to two skipped billing cycles
 * stay attached.
 */
const CADENCES = {
  monthly: { months: 1, establishSlack: 3, priceSlack: 5, followSlack: 10 },
  annual: { months: 12, establishSlack: 7, priceSlack: 10, followSlack: 15 },
} as const;
type Cadence = keyof typeof CADENCES;

/** Established series stay attached across up to three billing periods (two skipped cycles). */
const MAX_GAP_PERIODS = 3;
/** Two charges establish a series only if their amounts are within 30%. */
const ESTABLISH_TOLERANCE = 0.3;
/** Usage-based charges attach within 50%; fixed plans tolerate up to 5× or a confirmed new price on the billing day. */
const VARIABLE_ATTACH_TOLERANCE = 0.5;
const FIXED_ATTACH_TOLERANCE = 0.8;

interface ChargeRow {
  id: number;
  account_id: number;
  merchant_key: string;
  posted_on: string;
  amount_cents: number;
}

function close(a: number, b: number, tolerance: number): boolean {
  return Math.abs(a - b) <= tolerance * Math.max(a, b);
}

function onePeriodLater(cadence: Cadence, from: string, to: string, slackDays: number): boolean {
  const c = CADENCES[cadence];
  return Math.abs(daysBetween(addMonths(from, c.months), to)) <= slackDays;
}

function matchesNextCycle(
  cadence: Cadence,
  anchor: string,
  last: string,
  later: string,
  slackDays: number,
): boolean {
  const c = CADENCES[cadence];
  for (let k = 1; k <= MAX_GAP_PERIODS; k += 1) {
    if (Math.abs(daysBetween(addMonths(last, c.months * k), later)) <= slackDays) return true;
  }
  const avgDays = c.months * 30.4375;
  const pLast = Math.round(daysBetween(anchor, last) / avgDays);
  const pLater = Math.round(daysBetween(anchor, later) / avgDays);
  const step = pLater - pLast;
  if (step >= 1 && step <= MAX_GAP_PERIODS) {
    return Math.abs(daysBetween(addMonths(anchor, c.months * pLater), later)) <= slackDays;
  }
  return false;
}

function cadenceFor(from: string, to: string): Cadence | null {
  if (onePeriodLater("monthly", from, to, CADENCES.monthly.establishSlack)) return "monthly";
  if (onePeriodLater("annual", from, to, CADENCES.annual.establishSlack)) return "annual";
  return null;
}

/**
 * Finds the newest recurring series in one merchant's charges on one account.
 *
 * A series starts at consecutive charges one billing period apart (±3 days
 * monthly, ±7 days annual) with amounts within 30%. Usage-based series also
 * require the third charge on that tight cadence. Once established, later
 * charges join 1–3 periods after the previous member (within ±10 / ±15 days
 * for usage-based series or same-price fixed charges, and ±5 / ±10 days for
 * fixed price changes). Usage-based charges stay within 50%; fixed plans accept
 * a larger jump (up to 5×, or any confirmed new tier) only on the usual billing
 * day when the old price does not follow.
 *
 * Identical opening amounts (or an annual cadence) make the series fixed-price;
 * it then needs members to be at least half of the merchant's charges over its
 * span. Otherwise it is usage-based (variable) and needs three on-cadence
 * charges with no stray charges between them.
 */
export function findSeries(charges: readonly ChargeRow[]): {
  cadence: Cadence;
  pricing: "fixed" | "variable";
  members: ChargeRow[];
} | null {
  let newest: { cadence: Cadence; pricing: "fixed" | "variable"; members: ChargeRow[] } | null =
    null;
  for (let i = 1; i < charges.length; i += 1) {
    const prev = charges[i - 1];
    const cur = charges[i];
    if (!prev || !cur) continue;
    const cadence = cadenceFor(prev.posted_on, cur.posted_on);
    if (!cadence) continue;
    if (!close(-prev.amount_cents, -cur.amount_cents, ESTABLISH_TOLERANCE)) continue;
    // Annual renewals are one price per year, so any change is a price change.
    const pricing =
      cadence === "annual" || prev.amount_cents === cur.amount_cents ? "fixed" : "variable";
    const members = [prev, cur];
    let last = cur;
    const rest = charges.slice(i + 1);
    for (let j = 0; j < rest.length; j += 1) {
      const later = rest[j];
      if (!later) continue;
      const established = pricing === "fixed" || members.length >= 3;
      const onCadence = established
        ? matchesNextCycle(
            cadence,
            prev.posted_on,
            last.posted_on,
            later.posted_on,
            // Usage-based series always vary in amount; for fixed plans, wider
            // drift applies only at the same price (late or dearer, not both).
            pricing === "variable" || later.amount_cents === last.amount_cents
              ? CADENCES[cadence].followSlack
              : CADENCES[cadence].priceSlack,
          )
        : onePeriodLater(
            cadence,
            last.posted_on,
            later.posted_on,
            CADENCES[cadence].establishSlack,
          );
      if (!onCadence) continue;
      if (!close(-last.amount_cents, -later.amount_cents, VARIABLE_ATTACH_TOLERANCE)) {
        // A big price step counts only for a fixed plan, on its usual day (±3 / ±7),
        // and only if no charge near the old price follows in the same window.
        if (pricing !== "fixed") continue;
        const tight = CADENCES[cadence].establishSlack;
        const onDay = [1, 2, 3].some(
          (k) =>
            Math.abs(
              daysBetween(addMonths(last.posted_on, CADENCES[cadence].months * k), later.posted_on),
            ) <= tight || Number(prev.posted_on.slice(8)) === Number(later.posted_on.slice(8)),
        );
        const oldPriceFollows = rest
          .slice(j + 1)
          .some(
            (c) =>
              daysBetween(later.posted_on, c.posted_on) <= 2 * CADENCES[cadence].followSlack &&
              close(-last.amount_cents, -c.amount_cents, VARIABLE_ATTACH_TOLERANCE),
          );
        const next = rest[j + 1];
        const confirmed =
          next !== undefined &&
          onePeriodLater(cadence, later.posted_on, next.posted_on, tight) &&
          next.amount_cents === later.amount_cents;
        if (oldPriceFollows || !onDay) continue;
        if (!confirmed && !close(-last.amount_cents, -later.amount_cents, FIXED_ATTACH_TOLERANCE))
          continue;
      }
      members.push(later);
      last = later;
    }
    const spanCount = charges.filter(
      (c) => c.posted_on >= prev.posted_on && c.posted_on <= last.posted_on,
    ).length;
    if (pricing === "fixed" && members.length * 2 < spanCount) continue;
    // A usage-based bill needs three on-cadence charges and no stray charges between them.
    if (pricing === "variable" && (members.length < 3 || spanCount > members.length)) continue;
    // Keep searching: after a long break the same shop can resume on this account.
    newest = { cadence, pricing, members };
    i = charges.indexOf(last);
  }
  return newest;
}

interface SubRow {
  id: number;
  account_id: number;
  merchant_key: string;
  display_name: string;
  cadence: Cadence;
  pricing: "fixed" | "variable";
  status: "active" | "cancelled";
  cancelled_on: string | null;
  first_charged_on: string;
  last_charged_on: string;
  current_amount_cents: number;
  charge_count: number;
  detected: number;
}

/**
 * Rebuilds subscription series from all expense outflows, then reconciles the
 * derived tables with the result:
 * - charges and price history are recomputed from scratch;
 * - subscriptions are identified by (account, merchant) and alerts by their
 *   dedupe key; new ones are inserted, so re-running adds nothing;
 * - subscriptions and alerts that no longer hold (say a charge was temporarily
 *   reclassified as a transfer) are hidden, never deleted: detected = 0 and
 *   active = 0. When they hold again they come back with the user's choices
 *   (cancelled status and date, dismissals) intact.
 * Returns the number of newly created alerts.
 */
export function detectSubscriptions(ctx: Ctx): number {
  const { db } = ctx;
  const charges = db
    .query<ChargeRow, []>(
      `SELECT t.id, t.account_id, t.merchant_key, t.posted_on, t.amount_cents
       FROM transactions t
       WHERE t.amount_cents < 0 AND NOT EXISTS (
         SELECT 1 FROM allocations a JOIN categories c ON c.id = a.category_id
         WHERE a.transaction_id = t.id AND c.kind <> 'expense')
       ORDER BY t.account_id, t.merchant_key, t.posted_on, t.id`,
    )
    .all();
  const groups = new Map<string, ChargeRow[]>();
  for (const c of charges) {
    const key = `${c.account_id}\u0000${c.merchant_key}`;
    const list = groups.get(key);
    if (list) list.push(c);
    else groups.set(key, [c]);
  }

  db.run("DELETE FROM subscription_prices");
  db.run("DELETE FROM subscription_charges");
  const expectedAlerts = new Set<string>();
  const detected = new Set<number>();

  const upsertSub = db.query<SubRow, (string | number)[]>(
    `INSERT INTO subscriptions (account_id, merchant_key, display_name, cadence, pricing, status,
       cancelled_on, first_charged_on, last_charged_on, current_amount_cents, charge_count, detected)
     VALUES (?1, ?2, ?3, ?4, ?9, 'active', NULL, ?5, ?6, ?7, ?8, 1)
     ON CONFLICT (account_id, merchant_key) DO UPDATE SET detected = 1,
       cadence = excluded.cadence, pricing = excluded.pricing, first_charged_on = excluded.first_charged_on,
       last_charged_on = excluded.last_charged_on,
       current_amount_cents = excluded.current_amount_cents, charge_count = excluded.charge_count
     RETURNING *`,
  );
  const linkCharge = db.query(
    "INSERT OR IGNORE INTO subscription_charges (transaction_id, subscription_id) VALUES (?1, ?2)",
  );
  const addPrice = db.query(
    `INSERT OR IGNORE INTO subscription_prices (subscription_id, transaction_id, effective_on, amount_cents, previous_amount_cents)
     VALUES (?1, ?2, ?3, ?4, ?5)`,
  );
  const addAlert = db.query(
    `INSERT OR IGNORE INTO alerts (dedupe_key, kind, subscription_id, transaction_id, occurred_on,
       amount_cents, previous_amount_cents, title, detail, created_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)`,
  );

  // An alert that already exists keeps its identity, created_at and dismissal,
  // but its facts are recomputed: a changed cancellation date or previous
  // charge must not leave stale text behind.
  const refreshAlert = db.query(
    `UPDATE alerts SET active = 1, kind = ?2, subscription_id = ?3, transaction_id = ?4,
       occurred_on = ?5, amount_cents = ?6, previous_amount_cents = ?7, title = ?8, detail = ?9
     WHERE dedupe_key = ?1`,
  );
  let created = 0;
  const alert = (
    key: "new_subscription" | "price_increase" | "annual_renewal" | "after_cancel",
    sub: SubRow,
    c: ChargeRow,
    previous: number | null,
    title: string,
    detail: string,
  ): void => {
    const kind: AlertKind =
      key === "annual_renewal" || key === "after_cancel" ? "unexpected_renewal" : key;
    const dedupeKey = `${key}:${c.id}`;
    expectedAlerts.add(dedupeKey);
    const facts = [
      kind,
      sub.id,
      c.id,
      c.posted_on,
      -c.amount_cents,
      previous,
      title,
      detail,
    ] as const;
    if (refreshAlert.run(dedupeKey, ...facts).changes > 0) return;
    created += addAlert.run(dedupeKey, ...facts, ctx.now()).changes;
  };

  for (const list of groups.values()) {
    const series = findSeries(list);
    if (!series) continue;
    const first = series.members[0];
    const last = series.members[series.members.length - 1];
    if (!first || !last) continue;
    const label = merchantLabel(first.merchant_key);
    const sub = upsertSub.get(
      first.account_id,
      first.merchant_key,
      label,
      series.cadence,
      first.posted_on,
      last.posted_on,
      -last.amount_cents,
      series.members.length,
      series.pricing,
    );
    if (!sub) continue;
    detected.add(sub.id);

    let previous: number | null = null;
    series.members.forEach((c, i) => {
      const amount = -c.amount_cents;
      linkCharge.run(c.id, sub.id);
      // Usage-based bills change every month; only fixed prices get a price history.
      if (previous === null || (sub.pricing === "fixed" && amount !== previous)) {
        addPrice.run(sub.id, c.id, c.posted_on, amount, previous);
      }
      if (
        sub.status === "cancelled" &&
        sub.cancelled_on !== null &&
        c.posted_on > sub.cancelled_on
      ) {
        alert(
          "after_cancel",
          sub,
          c,
          previous,
          `Charged after cancelling: ${label}`,
          `Marked cancelled on ${sub.cancelled_on}, then charged ${formatCents(amount)} on ${c.posted_on}.`,
        );
      } else if (sub.cadence === "annual" && i >= 1) {
        alert(
          "annual_renewal",
          sub,
          c,
          previous,
          `Annual renewal: ${label}`,
          `Renewed for another year at ${formatCents(amount)} on ${c.posted_on}.`,
        );
      }
      if (sub.cadence === "monthly" && i === (sub.pricing === "fixed" ? 1 : 2)) {
        alert(
          "new_subscription",
          sub,
          c,
          null,
          `New subscription: ${label}`,
          sub.pricing === "fixed"
            ? `Second ${formatCents(amount)} charge a month after the first: this looks like a monthly subscription.`
            : `Third monthly charge in a row (${formatCents(amount)} this time): this looks like a usage-based monthly bill.`,
        );
      }
      if (sub.pricing === "fixed" && previous !== null && amount > previous) {
        const pct = ((amount - previous) / previous) * 100;
        alert(
          "price_increase",
          sub,
          c,
          previous,
          `Price increase: ${label}`,
          `${formatCents(previous)} → ${formatCents(amount)} (+${pct.toFixed(1)}%) on ${c.posted_on}.`,
        );
      }
      previous = amount;
    });
  }

  // Hide (never delete) what no longer holds, so user choices survive.
  const hideAlert = db.query("UPDATE alerts SET active = 0 WHERE id = ?1");
  for (const a of db
    .query<{ id: number; dedupe_key: string }, []>(
      "SELECT id, dedupe_key FROM alerts WHERE active = 1",
    )
    .all()) {
    if (!expectedAlerts.has(a.dedupe_key)) hideAlert.run(a.id);
  }
  const hideSub = db.query("UPDATE subscriptions SET detected = 0 WHERE id = ?1");
  for (const r of db
    .query<{ id: number }, []>("SELECT id FROM subscriptions WHERE detected = 1")
    .all()) {
    if (!detected.has(r.id)) hideSub.run(r.id);
  }
  return created;
}

export interface ScopeShares {
  personal: { amountCents: number; monthlyCents: number };
  business: { amountCents: number; monthlyCents: number };
}

/**
 * Splits a subscription's current price and monthly cost between personal and
 * business using the allocation lines of its latest charge. Amounts are the
 * line sums; the monthly figure is split with largest remainder, so the two
 * scopes always add up to the combined figure to the cent.
 */
export function subscriptionShares(
  db: Db,
  subId: number,
  cadence: Cadence,
  currentAmountCents: number,
): ScopeShares {
  const rows = db
    .query<{ scope: Scope; cents: number }, [number]>(
      `SELECT a.scope AS scope, -SUM(a.amount_cents) AS cents FROM allocations a
       WHERE a.transaction_id = (
         SELECT sc.transaction_id FROM subscription_charges sc
         JOIN transactions t ON t.id = sc.transaction_id
         WHERE sc.subscription_id = ?1 ORDER BY t.posted_on DESC, t.id DESC LIMIT 1)
       GROUP BY a.scope`,
    )
    .all(subId);
  const personal = rows.find((r) => r.scope === "personal")?.cents ?? 0;
  const business = rows.find((r) => r.scope === "business")?.cents ?? 0;
  const monthly = monthlyEquivalent(cadence, currentAmountCents);
  const [pm, bm] =
    personal + business > 0
      ? allocateLargestRemainder(monthly, [personal, business])
      : [monthly, 0];
  return {
    personal: { amountCents: personal, monthlyCents: pm ?? 0 },
    business: { amountCents: business, monthlyCents: bm ?? 0 },
  };
}

function scopeOf(shares: ScopeShares): Scope | "mixed" {
  if (shares.personal.amountCents > 0 && shares.business.amountCents > 0) return "mixed";
  return shares.business.amountCents > 0 ? "business" : "personal";
}

export function monthlyEquivalent(cadence: Cadence, amountCents: number): number {
  return cadence === "monthly" ? amountCents : Math.round(amountCents / 12);
}

export function listSubscriptions(db: Db): Subscription[] {
  const subs = db
    .query<SubRow, []>(
      "SELECT * FROM subscriptions WHERE detected = 1 ORDER BY status, current_amount_cents DESC",
    )
    .all();
  const prices = db.query<
    { effective_on: string; amount_cents: number; previous_amount_cents: number | null },
    [number]
  >(
    "SELECT effective_on, amount_cents, previous_amount_cents FROM subscription_prices WHERE subscription_id = ?1 ORDER BY effective_on, id",
  );
  const average = db.query<{ avg: number | null }, [number]>(
    `SELECT AVG(-t.amount_cents) AS avg FROM subscription_charges sc
     JOIN transactions t ON t.id = sc.transaction_id WHERE sc.subscription_id = ?1`,
  );
  const ledgerLatest = db
    .query<{ latest: string | null }, []>("SELECT MAX(posted_on) AS latest FROM transactions")
    .get()?.latest;
  const chargedBetween = db.query<{ n: number }, [number, string, string]>(
    `SELECT COUNT(*) AS n FROM subscription_charges sc JOIN transactions t ON t.id = sc.transaction_id
     WHERE sc.subscription_id = ?1 AND t.posted_on > ?2 AND t.posted_on <= ?3`,
  );
  return subs.map((s) => {
    const shares = subscriptionShares(db, s.id, s.cadence, s.current_amount_cents);
    const nextExpectedOn = addMonths(s.last_charged_on, s.cadence === "monthly" ? 1 : 12);
    const overdueDate = addDays(
      addMonths(s.last_charged_on, s.cadence === "monthly" ? 2 : 13),
      CADENCES[s.cadence].followSlack,
    );
    const movedToAnotherAccount =
      s.status === "active" &&
      subs.some(
        (other) =>
          other.id !== s.id &&
          other.status === "active" &&
          other.merchant_key === s.merchant_key &&
          other.account_id !== s.account_id &&
          other.last_charged_on > s.last_charged_on &&
          other.last_charged_on >= addDays(nextExpectedOn, -CADENCES[s.cadence].followSlack) &&
          // A plan that already ran beside this one is a second plan, not a move.
          (chargedBetween.get(
            other.id,
            addMonths(s.last_charged_on, s.cadence === "monthly" ? -1 : -12),
            s.last_charged_on,
          )?.n ?? 0) === 0,
      );
    const lapsed =
      s.status === "active" &&
      (movedToAnotherAccount || (ledgerLatest != null && ledgerLatest > overdueDate));
    return {
      id: s.id,
      accountId: s.account_id,
      merchantKey: s.merchant_key,
      displayName: s.display_name,
      cadence: s.cadence,
      pricing: s.pricing,
      status: s.status,
      lapsed,
      cancelledOn: s.cancelled_on,
      firstChargedOn: s.first_charged_on,
      lastChargedOn: s.last_charged_on,
      nextExpectedOn,
      currentAmountCents: s.current_amount_cents,
      monthlyEquivalentCents: monthlyEquivalent(s.cadence, s.current_amount_cents),
      averageAmountCents: Math.round(average.get(s.id)?.avg ?? s.current_amount_cents),
      chargeCount: s.charge_count,
      scope: scopeOf(shares),
      shares,
      prices: prices.all(s.id).map((p) => ({
        effectiveOn: p.effective_on,
        amountCents: p.amount_cents,
        previousAmountCents: p.previous_amount_cents,
      })),
    };
  });
}

export function setSubscriptionStatus(
  ctx: Ctx,
  id: number,
  input: { status: "active" | "cancelled"; cancelledOn?: string | undefined },
): { alertsCreated: number } {
  const { db } = ctx;
  return db.transaction(() => {
    const sub = db
      .query<SubRow, [number]>("SELECT * FROM subscriptions WHERE id = ?1 AND detected = 1")
      .get(id);
    if (!sub) throw notFound("subscription");
    if (input.status === "cancelled") {
      const on = input.cancelledOn ?? ctx.now().slice(0, 10);
      if (!isIsoDate(on)) throw invalid("cancelledOn must be YYYY-MM-DD");
      if (on < sub.first_charged_on) {
        throw new AppError(400, "validation_failed", "cancellation predates the first charge");
      }
      db.query(
        "UPDATE subscriptions SET status = 'cancelled', cancelled_on = ?2 WHERE id = ?1",
      ).run(id, on);
    } else {
      db.query("UPDATE subscriptions SET status = 'active', cancelled_on = NULL WHERE id = ?1").run(
        id,
      );
    }
    return { alertsCreated: detectSubscriptions(ctx) };
  })();
}

interface AlertRow {
  id: number;
  kind: AlertKind;
  subscription_id: number;
  transaction_id: number;
  occurred_on: string;
  amount_cents: number;
  previous_amount_cents: number | null;
  title: string;
  detail: string;
  created_at: string;
  dismissed_at: string | null;
}

export function listAlerts(db: Db, state: "open" | "dismissed" | "all"): Alert[] {
  const where =
    state === "open"
      ? "WHERE active = 1 AND dismissed_at IS NULL"
      : state === "dismissed"
        ? "WHERE active = 1 AND dismissed_at IS NOT NULL"
        : "WHERE active = 1";
  return db
    .query<AlertRow, []>(
      `SELECT * FROM alerts ${where} ORDER BY occurred_on DESC, id DESC LIMIT 500`,
    )
    .all()
    .map((a) => ({
      id: a.id,
      kind: a.kind,
      subscriptionId: a.subscription_id,
      transactionId: a.transaction_id,
      occurredOn: a.occurred_on,
      amountCents: a.amount_cents,
      previousAmountCents: a.previous_amount_cents,
      title: a.title,
      detail: a.detail,
      createdAt: a.created_at,
      dismissedAt: a.dismissed_at,
    }));
}

export function dismissAlert(ctx: Ctx, id: number, dismissed: boolean): void {
  const res = ctx.db
    .query("UPDATE alerts SET dismissed_at = ?2 WHERE id = ?1 AND active = 1")
    .run(id, dismissed ? ctx.now() : null);
  if (res.changes === 0) throw notFound("alert");
}

export function dismissAllAlerts(ctx: Ctx): number {
  return ctx.db
    .query("UPDATE alerts SET dismissed_at = ?1 WHERE dismissed_at IS NULL AND active = 1")
    .run(ctx.now()).changes;
}

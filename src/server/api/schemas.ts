import { z } from "zod";
import { APP } from "../../shared/brand.ts";
import { MAX_ABS_CENTS } from "../../shared/money.ts";
import { isIsoDate, isIsoMonth } from "../domain/dates.ts";

// Avoid Zod's `new Function("")` probe, which triggers a CSP eval error in Firefox.
z.config({ jitless: true });

/** Request validation. Every object is strict; every string is trimmed and bounded. */

const id = z.number().int().min(1).max(2_147_483_647);
const cents = z.number().int().min(-MAX_ABS_CENTS).max(MAX_ABS_CENTS);
const scope = z.enum(["personal", "business"]);
const text = (max: number) => z.string().trim().min(1).max(max);
const isoDate = z.string().trim().refine(isIsoDate, "must be a YYYY-MM-DD date");
const isoMonth = z.string().trim().refine(isIsoMonth, "must be a YYYY-MM month");
const reason = z.string().trim().max(280).optional();
const color = z
  .string()
  .trim()
  .regex(/^#[0-9a-fA-F]{6}$/, "must be a #rrggbb colour");

export const lineSchema = z.strictObject({
  amountCents: cents,
  scope,
  categoryId: id,
  projectId: id.nullable(),
  serviceId: id.nullable(),
  note: z.string().trim().max(140).nullable().optional(),
});

export const classificationBody = z.strictObject({
  expectedVersion: z.number().int().min(1),
  lines: z.array(lineSchema).min(1).max(20),
  reason,
  rememberRule: z.strictObject({ accountOnly: z.boolean() }).optional(),
});

export const revertBody = z.strictObject({
  expectedVersion: z.number().int().min(1),
  reason,
});

export const ruleCreateBody = z.strictObject({
  merchantKey: text(60).transform((s) => s.toUpperCase()),
  accountId: id.nullable(),
  scope,
  categoryId: id,
  projectId: id.nullable(),
  serviceId: id.nullable(),
});

export const rulePatchBody = z
  .strictObject({
    enabled: z.boolean().optional(),
    scope: scope.optional(),
    categoryId: id.optional(),
    projectId: id.nullable().optional(),
    serviceId: id.nullable().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, "nothing to change");

export const subscriptionPatchBody = z.discriminatedUnion("status", [
  z.strictObject({ status: z.literal("active") }),
  z.strictObject({ status: z.literal("cancelled"), cancelledOn: isoDate.optional() }),
]);

export const projectCreateBody = z.strictObject({ name: text(48), color });

export const projectPatchBody = z
  .strictObject({
    name: text(48).optional(),
    color: color.optional(),
    active: z.boolean().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, "nothing to change");

export const accountPatchBody = z.strictObject({
  defaultScope: scope,
  defaultProjectId: id.nullable(),
});

export const importBody = z.strictObject({
  accountId: id,
  sourceName: text(120).regex(/^[\w .()-]+$/, "use letters, digits, spaces, . _ - ( )"),
  csv: z.string().max(4_100_000),
  confirmToken: z
    .string()
    .regex(/^[0-9a-f]{64}$/, "must be a valid confirmation token")
    .optional(),
});

export const alertDismissBody = z.strictObject({ dismissed: z.boolean() });
export const dismissAllBody = z.strictObject({ dismissed: z.literal(true) });
export const resetBody = z.strictObject({ confirm: z.literal("reset-demo-data") });

// Query strings: every value arrives as a string.

const qId = z
  .string()
  .regex(/^\d{1,9}$/)
  .transform(Number)
  .pipe(id);
const qInt = (min: number, max: number, fallback: number) =>
  z
    .string()
    .regex(/^\d{1,6}$/)
    .transform(Number)
    .pipe(z.number().int().min(min).max(max))
    .optional()
    .transform((v) => v ?? fallback);

export const scopeFilter = z.enum(["personal", "business", "combined"]);

export const dashboardQuery = z.strictObject({
  scope: scopeFilter.optional().transform((v) => v ?? "combined"),
  from: isoMonth.optional(),
  to: isoMonth.optional(),
});

export const transactionsQuery = z.strictObject({
  scope: scopeFilter.optional().transform((v) => v ?? "combined"),
  accountId: qId.optional(),
  categoryId: qId.optional(),
  projectId: qId.optional(),
  serviceId: qId.optional(),
  source: z.enum(["default", "rule", "override", "split", "manual"]).optional(),
  merchantKey: z.string().trim().min(1).max(80).optional(),
  q: z.string().trim().max(80).optional(),
  from: isoDate.optional(),
  to: isoDate.optional(),
  limit: qInt(1, 200, 50),
  offset: qInt(0, 100_000, 0),
});

export const devSpendQuery = z.strictObject({
  from: isoMonth.optional(),
  to: isoMonth.optional(),
  allocateOverhead: z
    .enum(["true", "false"])
    .optional()
    .transform((v) => v === "true"),
});

export const summaryQuery = z.strictObject({ month: isoMonth });

export const alertsQuery = z.strictObject({
  state: z
    .enum(["open", "dismissed", "all"])
    .optional()
    .transform((v) => v ?? "open"),
});

/** The monthly dev-spend summary is checked against this before it leaves the process. */
export const devSpendSummarySchema = z.strictObject({
  schema: z.literal(APP.summarySchema),
  demo: z.literal(true),
  month: isoMonth,
  currency: z.literal("USD"),
  totalCents: z.number().int(),
  byService: z.array(
    z.strictObject({ service: z.string().regex(/^[a-z0-9-]{1,40}$/), cents: z.number().int() }),
  ),
  byProject: z.array(
    z.strictObject({ project: z.string().regex(/^[a-z0-9-]{1,40}$/), cents: z.number().int() }),
  ),
});

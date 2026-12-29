import type { ZodType } from "zod";
import { NOTHING_IMPORTED } from "../../shared/brand.ts";
import type { DevSpendSummary, MetaResponse, SessionResponse } from "../../shared/types.ts";
import {
  createRule,
  revertToAutomatic,
  setManualClassification,
  updateAccountDefaults,
  updateRule,
} from "../domain/classification.ts";
import type { Ctx } from "../domain/context.ts";
import { addDays } from "../domain/dates.ts";
import { AppError } from "../domain/errors.ts";
import { importStatement } from "../domain/ingest.ts";
import { createProject, updateProject } from "../domain/projects.ts";
import {
  listAccounts,
  listCategories,
  listProjects,
  listRules,
  listServices,
} from "../domain/reference.ts";
import {
  dashboard,
  dataRange,
  devSpend,
  devSpendSummary,
  listTransactions,
  transactionDetail,
} from "../domain/reports.ts";
import {
  dismissAlert,
  dismissAllAlerts,
  listAlerts,
  listSubscriptions,
  setSubscriptionStatus,
} from "../domain/subscriptions.ts";
import { resetDemo } from "../seed/seed.ts";
import {
  accountPatchBody,
  alertDismissBody,
  alertsQuery,
  classificationBody,
  dashboardQuery,
  devSpendQuery,
  devSpendSummarySchema,
  dismissAllBody,
  importBody,
  projectCreateBody,
  projectPatchBody,
  resetBody,
  revertBody,
  ruleCreateBody,
  rulePatchBody,
  subscriptionPatchBody,
  summaryQuery,
  transactionsQuery,
} from "./schemas.ts";

export type ApiMethod = "GET" | "POST" | "PUT" | "PATCH";

export interface ApiDispatchInput {
  method: string;
  pathname: string;
  query: Record<string, string>;
  readBody: (maxBytes: number) => Promise<unknown>;
  csrfToken: string;
}

export const MAX_JSON_BODY = 64 * 1024;
/** A 2 MB file, in which every character may need a backslash in JSON. */
export const MAX_IMPORT_BODY = 4_100_000;

interface RouteContext {
  query: Record<string, string>;
  params: string[];
  readBody: (maxBytes: number) => Promise<unknown>;
  csrfToken: string;
}

interface Route {
  method: ApiMethod;
  pattern: RegExp;
  handler: (rc: RouteContext) => Promise<unknown> | unknown;
}

function parse<T>(schema: ZodType<T>, value: unknown): T {
  const res = schema.safeParse(value);
  if (!res.success) {
    throw new AppError(
      400,
      "validation_failed",
      "request is invalid",
      res.error.issues.slice(0, 20).map((i) => `${i.path.join(".") || "(body)"}: ${i.message}`),
    );
  }
  return res.data;
}

function idParam(rc: RouteContext): number {
  const n = Number(rc.params[0]);
  if (!Number.isSafeInteger(n) || n < 1) throw new AppError(404, "not_found", "not found");
  return n;
}

function defaultMonths(ctx: Ctx): { from: string; to: string } {
  const maxSensible = addDays(ctx.now().slice(0, 10), 7);
  const sensible = ctx.db
    .query<{ lo: string | null; hi: string | null }, [string]>(
      "SELECT MIN(posted_on) AS lo, MAX(posted_on) AS hi FROM transactions WHERE posted_on <= ?1",
    )
    .get(maxSensible);
  const range =
    sensible?.lo && sensible?.hi ? { from: sensible.lo, to: sensible.hi } : dataRange(ctx.db);
  const to = (range?.to ?? ctx.now().slice(0, 10)).slice(0, 7);
  const [y, m] = to.split("-").map(Number);
  const fromIndex = (y ?? 2000) * 12 + ((m ?? 1) - 1) - 11;
  const twelveMonthsAgo = `${Math.floor(fromIndex / 12)}-${String((fromIndex % 12) + 1).padStart(2, "0")}`;
  const earliest = range?.from.slice(0, 7);
  const from = earliest && earliest > twelveMonthsAgo ? earliest : twelveMonthsAgo;
  return { from, to };
}

export interface ApiRouter {
  match: (method: string, pathname: string) => { route: Route | null; allow: ApiMethod[] };
  dispatch: (input: ApiDispatchInput) => Promise<unknown>;
  getPatterns: RegExp[];
}

/**
 * Pure API route table shared by the local Bun HTTP server and the in-tab
 * WebAssembly browser demo.
 */
export function createApiRouter(ctx: Ctx): ApiRouter {
  const { db } = ctx;
  const routes: Route[] = [
    {
      method: "GET",
      pattern: /^\/api\/session$/,
      handler: (rc): SessionResponse => ({ csrfToken: rc.csrfToken, demo: true }),
    },
    {
      method: "GET",
      pattern: /^\/api\/meta$/,
      handler: (): MetaResponse => ({
        demo: true,
        accounts: listAccounts(db),
        categories: listCategories(db),
        projects: listProjects(db),
        services: listServices(db),
        dataRange: dataRange(db),
      }),
    },
    {
      method: "GET",
      pattern: /^\/api\/dashboard$/,
      handler: (rc) => {
        const q = parse(dashboardQuery, rc.query);
        const d = defaultMonths(ctx);
        const from = q.from ?? d.from;
        const to = q.to ?? d.to;
        if (from > to) throw new AppError(400, "validation_failed", "from must not be after to");
        return dashboard(db, { scope: q.scope, from, to });
      },
    },
    {
      method: "GET",
      pattern: /^\/api\/transactions$/,
      handler: (rc) => listTransactions(db, parse(transactionsQuery, rc.query)),
    },
    {
      method: "GET",
      pattern: /^\/api\/transactions\/(\d{1,9})$/,
      handler: (rc) => transactionDetail(db, idParam(rc)),
    },
    {
      method: "PUT",
      pattern: /^\/api\/transactions\/(\d{1,9})\/classification$/,
      handler: async (rc) => {
        const body = parse(classificationBody, await rc.readBody(MAX_JSON_BODY));
        const id = idParam(rc);
        const result = setManualClassification(ctx, id, body);
        return { ...result, transaction: transactionDetail(db, id) };
      },
    },
    {
      method: "POST",
      pattern: /^\/api\/transactions\/(\d{1,9})\/revert$/,
      handler: async (rc) => {
        const body = parse(revertBody, await rc.readBody(MAX_JSON_BODY));
        const id = idParam(rc);
        revertToAutomatic(ctx, id, body.expectedVersion, body.reason);
        return { transaction: transactionDetail(db, id) };
      },
    },
    { method: "GET", pattern: /^\/api\/rules$/, handler: () => ({ rules: listRules(db) }) },
    {
      method: "POST",
      pattern: /^\/api\/rules$/,
      handler: async (rc) =>
        createRule(ctx, parse(ruleCreateBody, await rc.readBody(MAX_JSON_BODY))),
    },
    {
      method: "PATCH",
      pattern: /^\/api\/rules\/(\d{1,9})$/,
      handler: async (rc) =>
        updateRule(ctx, idParam(rc), parse(rulePatchBody, await rc.readBody(MAX_JSON_BODY))),
    },
    {
      method: "GET",
      pattern: /^\/api\/subscriptions$/,
      handler: () => ({ subscriptions: listSubscriptions(db) }),
    },
    {
      method: "PATCH",
      pattern: /^\/api\/subscriptions\/(\d{1,9})$/,
      handler: async (rc) =>
        setSubscriptionStatus(
          ctx,
          idParam(rc),
          parse(subscriptionPatchBody, await rc.readBody(MAX_JSON_BODY)),
        ),
    },
    {
      method: "GET",
      pattern: /^\/api\/alerts$/,
      handler: (rc) => ({ alerts: listAlerts(db, parse(alertsQuery, rc.query).state) }),
    },
    {
      method: "POST",
      pattern: /^\/api\/alerts\/(\d{1,9})\/dismiss$/,
      handler: async (rc) => {
        const body = parse(alertDismissBody, await rc.readBody(MAX_JSON_BODY));
        dismissAlert(ctx, idParam(rc), body.dismissed);
        return { ok: true };
      },
    },
    {
      method: "POST",
      pattern: /^\/api\/alerts\/dismiss-all$/,
      handler: async (rc) => {
        parse(dismissAllBody, await rc.readBody(MAX_JSON_BODY));
        return { dismissed: dismissAllAlerts(ctx) };
      },
    },
    {
      method: "GET",
      pattern: /^\/api\/dev-spend$/,
      handler: (rc) => {
        const q = parse(devSpendQuery, rc.query);
        const d = defaultMonths(ctx);
        const from = q.from ?? d.from;
        const to = q.to ?? d.to;
        if (from > to) throw new AppError(400, "validation_failed", "from must not be after to");
        return devSpend(db, { from, to, allocateOverhead: q.allocateOverhead });
      },
    },
    {
      method: "GET",
      pattern: /^\/api\/dev-spend\/summary$/,
      handler: (rc): DevSpendSummary => {
        const q = parse(summaryQuery, rc.query);
        // Strict schema: anything beyond month/service/project/cents fails closed.
        return devSpendSummarySchema.parse(devSpendSummary(db, q.month));
      },
    },
    {
      method: "GET",
      pattern: /^\/api\/projects$/,
      handler: () => ({ projects: listProjects(db) }),
    },
    {
      method: "POST",
      pattern: /^\/api\/projects$/,
      handler: async (rc) => ({
        project: createProject(ctx, parse(projectCreateBody, await rc.readBody(MAX_JSON_BODY))),
      }),
    },
    {
      method: "PATCH",
      pattern: /^\/api\/projects\/(\d{1,9})$/,
      handler: async (rc) => ({
        project: updateProject(
          ctx,
          idParam(rc),
          parse(projectPatchBody, await rc.readBody(MAX_JSON_BODY)),
        ),
      }),
    },
    {
      method: "PATCH",
      pattern: /^\/api\/accounts\/(\d{1,9})$/,
      handler: async (rc) =>
        updateAccountDefaults(
          ctx,
          idParam(rc),
          parse(accountPatchBody, await rc.readBody(MAX_JSON_BODY)),
        ),
    },
    {
      method: "POST",
      pattern: /^\/api\/imports$/,
      handler: async (rc) => {
        try {
          return importStatement(ctx, parse(importBody, await rc.readBody(MAX_IMPORT_BODY)));
        } catch (e) {
          if (!(e instanceof AppError)) throw e;
          throw new AppError(
            e.status,
            e.code,
            `${NOTHING_IMPORTED} ${e.message}`,
            e.details,
            e.confirmToken,
          );
        }
      },
    },
    {
      method: "POST",
      pattern: /^\/api\/demo\/reset$/,
      handler: async (rc) => {
        parse(resetBody, await rc.readBody(MAX_JSON_BODY));
        return resetDemo(db);
      },
    },
  ];

  function match(method: string, pathname: string): { route: Route | null; allow: ApiMethod[] } {
    const matching = routes.filter((r) => r.pattern.test(pathname));
    return {
      route: matching.find((r) => r.method === method) ?? null,
      allow: matching.map((r) => r.method),
    };
  }

  async function dispatch(input: ApiDispatchInput): Promise<unknown> {
    const { route, allow } = match(input.method, input.pathname);
    if (allow.length === 0) throw new AppError(404, "not_found", "no such endpoint");
    if (!route) throw new AppError(405, "bad_request", "method not allowed");
    const params = route.pattern.exec(input.pathname)?.slice(1) ?? [];
    return await route.handler({
      query: input.query,
      params,
      readBody: input.readBody,
      csrfToken: input.csrfToken,
    });
  }

  return {
    match,
    dispatch,
    getPatterns: routes.filter((r) => r.method === "GET").map((r) => r.pattern),
  };
}

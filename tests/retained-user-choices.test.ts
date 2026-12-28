import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "../src/server/db/schema.ts";
import { revertToAutomatic, setManualClassification } from "../src/server/domain/classification.ts";
import { type Ctx, fixedClock } from "../src/server/domain/context.ts";
import { importStatement } from "../src/server/domain/ingest.ts";
import { dashboard } from "../src/server/domain/reports.ts";
import {
  dismissAlert,
  listAlerts,
  listSubscriptions,
  setSubscriptionStatus,
} from "../src/server/domain/subscriptions.ts";
import { seedReferenceData } from "../src/server/seed/seed.ts";
import type { Db } from "../src/shared/db.ts";
import { csv, idOf, login, mutation, NOW, testApp } from "./helpers.ts";

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

function fileCtx(): { ctx: Ctx; path: string } {
  const dir = mkdtempSync(join(tmpdir(), "ps-retain-"));
  dirs.push(dir);
  const path = join(dir, "finance.sqlite");
  const db = openDatabase(path);
  seedReferenceData(db);
  return { ctx: { db, now: fixedClock(NOW) }, path };
}

function reopen(ctx: Ctx, path: string): Ctx {
  ctx.db.close();
  return { db: openDatabase(path), now: fixedClock(NOW) };
}

const gym = (months: string[], ref: string): [string, string, string, string, string][] =>
  months.map((m, i) => [`2026-${m}-28`, "PLINTHLIFT FITNESS", "-39.00", "Health", `${ref}${i}`]);

function load(ctx: Ctx, account: string, rows: [string, string, string, string, string][]): void {
  importStatement(ctx, {
    accountId: idOf(ctx.db, "accounts", account),
    sourceName: `${account}.csv`,
    csv: csv(rows),
  });
}

function charges(db: Db, account: string): { id: number; amount_cents: number }[] {
  return db
    .query<{ id: number; amount_cents: number }, [number]>(
      "SELECT id, amount_cents FROM transactions WHERE account_id = ?1 AND merchant_key = 'PLINTHLIFT FITNESS' ORDER BY posted_on",
    )
    .all(idOf(db, "accounts", account));
}

const version = (db: Db, id: number): number =>
  db
    .query<{ version: number }, [number]>(
      "SELECT version FROM classifications WHERE transaction_id = ?1",
    )
    .get(id)?.version ?? 0;

function toTransfer(ctx: Ctx, ids: { id: number; amount_cents: number }[]): void {
  const transfer = idOf(ctx.db, "categories", "internal-transfer");
  for (const t of ids) {
    setManualClassification(ctx, t.id, {
      expectedVersion: version(ctx.db, t.id),
      lines: [
        {
          amountCents: t.amount_cents,
          scope: "personal",
          categoryId: transfer,
          projectId: null,
          serviceId: null,
        },
      ],
    });
  }
}

function revertAll(ctx: Ctx, ids: { id: number }[]): void {
  for (const t of ids) revertToAutomatic(ctx, t.id, version(ctx.db, t.id), "undo");
}

const visible = (db: Db, account: string) =>
  listSubscriptions(db).filter((s) => s.accountId === idOf(db, "accounts", account));

describe("user choices survive a temporary loss of detection", () => {
  test("cancellation and dismissals survive transfer → reopen → revert; a later post-cancel charge still alerts", () => {
    const fixture = fileCtx();
    let ctx = fixture.ctx;
    load(ctx, "vellumfield-card", gym(["01", "02", "03"], "A"));
    const sub = visible(ctx.db, "vellumfield-card")[0];
    if (!sub) throw new Error("no subscription");
    expect(
      setSubscriptionStatus(ctx, sub.id, { status: "cancelled", cancelledOn: "2026-03-01" })
        .alertsCreated,
    ).toBe(1);
    const afterCancel = listAlerts(ctx.db, "open").find((a) =>
      a.title.startsWith("Charged after cancelling"),
    );
    if (!afterCancel) throw new Error("no post-cancel alert");
    dismissAlert(ctx, afterCancel.id, true);
    const newSub = listAlerts(ctx.db, "open").find((a) => a.kind === "new_subscription");
    if (!newSub) throw new Error("no new-subscription alert");
    dismissAlert(ctx, newSub.id, true);
    const before = listAlerts(ctx.db, "all").map((a) => [a.id, a.kind, a.dismissedAt]);

    // Temporarily call the gym a transfer: it disappears everywhere...
    toTransfer(ctx, charges(ctx.db, "vellumfield-card"));
    expect(listSubscriptions(ctx.db)).toEqual([]);
    expect(listAlerts(ctx.db, "all")).toEqual([]);
    const dash = dashboard(ctx.db, { scope: "combined", from: "2026-01", to: "2026-03" });
    expect([dash.activeSubscriptions, dash.subscriptionMonthlyCents, dash.openAlerts]).toEqual([
      0, 0, 0,
    ]);

    // ...across a restart, too...
    ctx = reopen(ctx, fixture.path);
    load(ctx, "reedsluice-checking", [["2026-03-30", "UNRELATED", "-1.00", "", "U1"]]);
    expect(listSubscriptions(ctx.db)).toEqual([]);

    // ...and comes back exactly as the user left it.
    revertAll(ctx, charges(ctx.db, "vellumfield-card"));
    const back = visible(ctx.db, "vellumfield-card")[0];
    expect(back?.id).toBe(sub.id);
    expect([back?.status, back?.cancelledOn]).toEqual(["cancelled", "2026-03-01"]);
    expect(listAlerts(ctx.db, "all").map((a) => [a.id, a.kind, a.dismissedAt])).toEqual(before);
    expect(listAlerts(ctx.db, "open")).toEqual([]);

    // A genuine new charge after the cancellation still raises a fresh alert.
    load(ctx, "vellumfield-card", gym(["04"], "B"));
    const open = listAlerts(ctx.db, "open");
    expect(open.map((a) => [a.title, a.occurredOn])).toEqual([
      ["Charged after cancelling: Plinthlift Fitness", "2026-04-28"],
    ]);
  });

  test("explicit reactivate and re-cancel still work, and dismissals come back with the alert", () => {
    const { ctx } = fileCtx();
    load(ctx, "vellumfield-card", gym(["01", "02", "03", "04"], "A"));
    const sub = visible(ctx.db, "vellumfield-card")[0];
    if (!sub) throw new Error("no subscription");
    setSubscriptionStatus(ctx, sub.id, { status: "cancelled", cancelledOn: "2026-03-01" });
    const post = listAlerts(ctx.db, "open").filter((a) => a.title.startsWith("Charged after"));
    expect(post.length).toBe(2);
    dismissAlert(ctx, post[0]?.id ?? 0, true);
    setSubscriptionStatus(ctx, sub.id, { status: "active" });
    expect(visible(ctx.db, "vellumfield-card")[0]?.status).toBe("active");
    expect(listAlerts(ctx.db, "all").some((a) => a.title.startsWith("Charged after"))).toBe(false);
    setSubscriptionStatus(ctx, sub.id, { status: "cancelled", cancelledOn: "2026-03-01" });
    const again = listAlerts(ctx.db, "all").filter((a) => a.title.startsWith("Charged after"));
    expect(again.map((a) => [a.id, a.dismissedAt !== null]).sort()).toEqual(
      post.map((a, i) => [a.id, i === 0]).sort(),
    );
  });

  test("a dismissed new-subscription alert stays dismissed when one charge is briefly a transfer", () => {
    const { ctx } = fileCtx();
    load(ctx, "vellumfield-card", gym(["01", "02", "03"], "A"));
    const alert = listAlerts(ctx.db, "all")[0];
    if (!alert) throw new Error("no alert");
    dismissAlert(ctx, alert.id, true);
    const second = charges(ctx.db, "vellumfield-card")[1];
    if (!second) throw new Error("no charge");
    toTransfer(ctx, [second]);
    revertAll(ctx, [second]);
    expect(listAlerts(ctx.db, "all").map((a) => [a.id, a.dismissedAt])).toEqual([[alert.id, NOW]]);
  });

  test("the same merchant on two accounts keeps separate state", () => {
    const { ctx } = fileCtx();
    load(ctx, "vellumfield-card", gym(["01", "02", "03"], "A"));
    load(ctx, "pebbleknot-wallet", gym(["01", "02", "03"], "C"));
    const card = visible(ctx.db, "vellumfield-card")[0];
    const wallet = visible(ctx.db, "pebbleknot-wallet")[0];
    if (!card || !wallet) throw new Error("missing subscription");
    setSubscriptionStatus(ctx, card.id, { status: "cancelled", cancelledOn: "2026-02-15" });
    toTransfer(ctx, charges(ctx.db, "pebbleknot-wallet"));
    expect(visible(ctx.db, "pebbleknot-wallet")).toEqual([]);
    expect(visible(ctx.db, "vellumfield-card")[0]?.status).toBe("cancelled");
    revertAll(ctx, charges(ctx.db, "pebbleknot-wallet"));
    expect(visible(ctx.db, "pebbleknot-wallet")[0]).toMatchObject({
      id: wallet.id,
      status: "active",
      cancelledOn: null,
    });
    expect(visible(ctx.db, "vellumfield-card")[0]).toMatchObject({
      id: card.id,
      status: "cancelled",
      cancelledOn: "2026-02-15",
    });
    const walletAlerts = listAlerts(ctx.db, "all").filter((a) => a.subscriptionId === wallet.id);
    expect(walletAlerts.map((a) => a.kind)).toEqual(["new_subscription"]);
  });
});

describe("hidden rows stay out of the API", () => {
  test("hidden subscriptions and alerts are not listed and cannot be acted on", async () => {
    const { ctx } = fileCtx();
    load(ctx, "vellumfield-card", gym(["01", "02", "03"], "A"));
    const sub = visible(ctx.db, "vellumfield-card")[0];
    const alert = listAlerts(ctx.db, "all")[0];
    if (!sub || !alert) throw new Error("fixture");
    toTransfer(ctx, charges(ctx.db, "vellumfield-card"));
    const { call } = testApp(ctx);
    const auth = await login(call);
    const get = async (p: string) => (await call(p, { headers: { cookie: auth.cookie } })).json();
    expect(await get("/api/subscriptions")).toEqual({ subscriptions: [] });
    expect(await get("/api/alerts?state=all")).toEqual({ alerts: [] });
    expect(
      ((await get("/api/dashboard?from=2026-01&to=2026-03")) as { openAlerts: number }).openAlerts,
    ).toBe(0);
    expect(
      (await call(`/api/alerts/${alert.id}/dismiss`, mutation(auth, "POST", { dismissed: true })))
        .status,
    ).toBe(404);
    expect(
      (await call(`/api/subscriptions/${sub.id}`, mutation(auth, "PATCH", { status: "active" })))
        .status,
    ).toBe(404);
    expect(
      (
        (await (
          await call("/api/alerts/dismiss-all", mutation(auth, "POST", { dismissed: true }))
        ).json()) as { dismissed: number }
      ).dismissed,
    ).toBe(0);
    const t = charges(ctx.db, "vellumfield-card")[0];
    const detail = (await get(`/api/transactions/${t?.id}`)) as { subscriptionId: number | null };
    expect(detail.subscriptionId).toBeNull();
  });
});

import { describe, expect, test } from "bun:test";
import { AppError } from "../src/server/domain/errors.ts";
import { importStatement } from "../src/server/domain/ingest.ts";
import { dashboard } from "../src/server/domain/reports.ts";
import { listSubscriptions } from "../src/server/domain/subscriptions.ts";
import { prng } from "../src/server/seed/generate.ts";
import { count, csv, freshCtx, idOf, login, mutation, testApp } from "./helpers.ts";

type Row = Parameters<typeof csv>[0][number];

/** One empty card account, importing files and reading the total the way a user does. */
function ledger() {
  const ctx = freshCtx();
  const accountId = idOf(ctx.db, "accounts", "vellumfield-card");
  const add = (text: string, confirmToken?: string): number =>
    importStatement(ctx, { accountId, sourceName: "f.csv", csv: text, confirmToken }).insertedCount;
  return {
    ctx,
    accountId,
    add,
    /** Imports a file that must be refused and returns what the user is told. */
    refused: (
      text: string,
    ): { status: number; details: readonly string[]; confirmToken?: string } => {
      const before = count(ctx.db, "SELECT COUNT(*) AS n FROM import_batches");
      try {
        add(text);
      } catch (e) {
        if (!(e instanceof AppError)) throw e;
        expect(count(ctx.db, "SELECT COUNT(*) AS n FROM import_batches")).toBe(before);
        return {
          status: e.status,
          details: e.details ?? [],
          ...(e.confirmToken ? { confirmToken: e.confirmToken } : {}),
        };
      }
      throw new Error("the file was accepted");
    },
    spent: (): number =>
      dashboard(ctx.db, { scope: "combined", from: "2026-01", to: "2026-12" }).spendCents,
  };
}

const shop = (day: string, amount: string, reference = "", name = "GRAINSHUTTER SHOP"): Row => [
  day,
  name,
  amount,
  "Shopping",
  reference,
];
const DAY = "2026-04-02";

describe("importing overlapping files", () => {
  test("an overlapping import adds the new payments and counts the known ones once", () => {
    for (const [first, second] of [
      ["R1", ""],
      ["", "R1"],
    ] as const) {
      const book = ledger();
      expect(book.add(csv([shop(DAY, "-4.25", first)]))).toBe(1);
      const wholeDay = csv([
        shop(DAY, "-4.25", first),
        shop(DAY, "-4.25", second),
        shop(DAY, "-5.00", "", "LARDERHOOK MART"),
      ]);
      expect(book.add(wholeDay)).toBe(2);
      expect(book.spent()).toBe(1350);
      expect(book.add(wholeDay)).toBe(0);
      expect(book.spent()).toBe(1350);
    }
  });

  test("a file that holds only part of a stored day asks instead of showing a wrong total", () => {
    const book = ledger();
    book.add(csv([shop(DAY, "-4.25"), shop(DAY, "-3.00", "", "MARROWTIN BISTRO")]));
    // Later the same day: another $4.25 payment that looks like the first one, and a $5 one.
    const laterThatDay = csv([
      shop(DAY, "-4.25"),
      shop(DAY, "-5.00", "", "LARDERHOOK MART"),
      shop("2026-04-03", "-1.00"),
    ]);
    const question = {
      status: 409,
      details: [
        "2026-04-02: 2 rows stored, 1 of them in this file, 1 row would be new",
        "The whole file would add 2 rows",
      ],
    };
    const r1 = book.refused(laterThatDay);
    const r2 = book.refused(laterThatDay);
    expect({ status: r1.status, details: r1.details }).toEqual(question);
    expect(r2).toEqual(r1);
    expect(r1.confirmToken).toMatch(/^[0-9a-f]{64}$/);
    expect(book.spent()).toBe(725);

    // A long list of days is cut, and the user is told how many are left out.
    const month = (name: string): string =>
      csv(
        Array.from({ length: 30 }, (_, i) =>
          shop(`2026-06-${String(i + 1).padStart(2, "0")}`, "-1.00", "", name),
        ),
      );
    book.add(month("LARDERHOOK MART"));
    const { details } = book.refused(month("MARROWTIN BISTRO"));
    expect(details.slice(25)).toEqual(["and 5 more days", "The whole file would add 30 rows"]);

    // Fewer rows of a day and nothing new: nothing to ask, but the user learns that the rows still count.
    const { insertedCount, warnings } = importStatement(book.ctx, {
      accountId: book.accountId,
      sourceName: "f.csv",
      csv: csv([shop(DAY, "-4.25")]),
    });
    expect([insertedCount, warnings]).toEqual([
      0,
      [
        "This file does not have 1 stored row of these days: 2026-04-02. Nothing was removed, so the totals still count them.",
      ],
    ]);
  });

  test("a payment that the bank set to zero is named, because it still counts", () => {
    const book = ledger();
    book.add(csv([shop(DAY, "-3.00", "R1")]));
    const { warnings, skippedZeroCount } = importStatement(book.ctx, {
      accountId: book.accountId,
      sourceName: "f.csv",
      csv: csv([shop(DAY, "0.00", "R1"), shop("2026-04-03", "-6.00")]),
    });
    expect([skippedZeroCount, warnings?.length, book.spent()]).toEqual([1, 1, 900]);
    expect(warnings?.[0]).toContain("1 stored row of these days: 2026-04-02.");
  });

  test("a payment that comes back with another text or reference is not counted twice", () => {
    for (const [reference, name] of [
      ["R1", "GRAINSHUTTER SHOP PURCHASE"],
      ["", "GRAINSHUTTER SHOP"],
      ["", "GRAINSHUTTER SHOP PURCHASE"],
    ] as const) {
      const book = ledger();
      book.add(csv([shop(DAY, "-4.25", "R1")]));
      const changed = csv([
        shop(DAY, "-4.25", reference, name),
        shop(DAY, "-5.00", "", "LARDERHOOK MART"),
      ]);
      const { status, details, confirmToken } = book.refused(changed);
      expect([status, ...details]).toEqual([
        409,
        "2026-04-02: 1 row stored, 0 of them in this file, 2 rows would be new",
        "The whole file would add 2 rows",
      ]);
      expect(book.spent()).toBe(425);
      // Only the user's explicit yes adds the rows, and the same file then adds nothing more.
      expect(book.add(changed, confirmToken)).toBe(2);
      expect(book.add(changed)).toBe(0);
      expect(book.spent()).toBe(425 + 925);
    }
  });

  test("a yes counts only for the question that was shown", () => {
    const book = ledger();
    book.add(csv([shop(DAY, "-4.25"), shop(DAY, "-3.00", "", "MARROWTIN BISTRO")]));
    const part = [shop(DAY, "-4.25"), shop(DAY, "-5.00"), shop("2026-04-03", "-1.00")];
    const { confirmToken: oldToken } = book.refused(csv(part));
    // Meanwhile another window imports a part of it.
    book.add(csv([shop("2026-04-03", "-1.00")]));
    expect(() => book.add(csv(part), oldToken)).toThrow(
      "The data changed since this preview. Look again.",
    );
    expect(book.spent()).toBe(825);
    expect(book.add(csv(part), book.refused(csv(part)).confirmToken)).toBe(1);
    expect(book.spent()).toBe(1325);

    // The last day in doubt is settled elsewhere. The old yes still does not count.
    const two = ledger();
    two.add(csv([shop(DAY, "-4.25")]));
    const file = csv([shop(DAY, "-5.00"), shop("2026-04-03", "-6.00")]);
    const old = two.refused(file).confirmToken;
    two.add(csv([shop(DAY, "-4.25"), shop(DAY, "-5.00")]));
    expect(() => two.add(file, old)).toThrow("The data changed since this preview. Look again.");
    expect(two.spent()).toBe(925);
    expect(two.add(file)).toBe(1);
    expect(two.spent()).toBe(1525);
  });

  test("an old preview approval refuses and writes nothing when a second session changes which rows are stored", async () => {
    const { call, ctx } = testApp(ledger().ctx);
    const s1 = await login(call);
    const s2 = await login(call);
    const acctId = () => idOf(ctx.db, "accounts", "vellumfield-card");
    const otherAcctId = () => idOf(ctx.db, "accounts", "pebbleknot-wallet");
    const rowA = shop(DAY, "-1.00", "RA", "SHOP A");
    const rowB = shop(DAY, "-2.00", "RB", "SHOP B");
    const rowC = shop(DAY, "-3.00", "RC", "SHOP C");
    const rowD = shop(DAY, "-4.00", "RD", "SHOP D");

    const post = (
      auth: { cookie: string; csrf: string },
      body: Record<string, unknown>,
    ): Promise<Response> =>
      call(
        "/api/imports",
        mutation(auth, "POST", { accountId: acctId(), sourceName: "f.csv", ...body }),
      );

    // Session 1 imports A and C, then previews B, C, D (preview covers B and D).
    expect((await post(s1, { csv: csv([rowA, rowC]) })).status).toBe(200);
    const previewRes = await post(s1, { csv: csv([rowB, rowC, rowD]) });
    expect(previewRes.status).toBe(409);
    const previewJson = (await previewRes.json()) as {
      error?: { message: string; details?: string[]; confirmToken?: string };
    };
    const oldToken = previewJson.error?.confirmToken;
    expect(oldToken).toMatch(/^[0-9a-f]{64}$/);

    // Reusing the token on another account or another file with identical counts is also refused.
    expect((await post(s1, { accountId: otherAcctId(), csv: csv([rowA, rowC]) })).status).toBe(200);
    const wrongAcctRes = await post(s1, {
      accountId: otherAcctId(),
      csv: csv([rowB, rowC, rowD]),
      confirmToken: oldToken,
    });
    expect(wrongAcctRes.status).toBe(409);
    expect(((await wrongAcctRes.json()) as { error?: { message: string } }).error?.message).toBe(
      "Nothing from this file was imported. The data changed since this preview. Look again.",
    );

    const otherFileRes = await post(s1, {
      csv: csv([rowB, rowC, shop(DAY, "-9.00", "RE", "SHOP E")]),
      confirmToken: oldToken,
    });
    expect(otherFileRes.status).toBe(409);
    expect(((await otherFileRes.json()) as { error?: { message: string } }).error?.message).toBe(
      "Nothing from this file was imported. The data changed since this preview. Look again.",
    );

    // Session 2 resets the demo and imports A and D instead.
    expect(
      (await call("/api/demo/reset", mutation(s2, "POST", { confirm: "reset-demo-data" }))).status,
    ).toBe(200);
    expect((await post(s2, { csv: csv([rowA, rowD]) })).status).toBe(200);
    const dayCount = () =>
      count(
        ctx.db,
        "SELECT COUNT(*) AS n FROM transactions WHERE account_id = ?1 AND posted_on = ?2",
        acctId(),
        DAY,
      );
    expect(dayCount()).toBe(2);

    // Session 1 replays the old approval: must be refused and write nothing.
    const staleRes = await post(s1, { csv: csv([rowB, rowC, rowD]), confirmToken: oldToken });
    expect(staleRes.status).toBe(409);
    const staleJson = (await staleRes.json()) as {
      error?: { message: string; confirmToken?: string };
    };
    expect(staleJson.error?.message).toBe(
      "Nothing from this file was imported. The data changed since this preview. Look again.",
    );
    expect(staleJson.error?.confirmToken).toBeUndefined();
    expect(dayCount()).toBe(2);

    // Previewing fresh now returns a new token bound to {B, C}, which succeeds.
    const freshPreview = await post(s1, { csv: csv([rowB, rowC, rowD]) });
    expect(freshPreview.status).toBe(409);
    const freshToken = ((await freshPreview.json()) as { error?: { confirmToken?: string } }).error
      ?.confirmToken;
    expect(freshToken).toMatch(/^[0-9a-f]{64}$/);
    expect(freshToken).not.toBe(oldToken);
    expect(
      (await post(s1, { csv: csv([rowB, rowC, rowD]), confirmToken: freshToken })).status,
    ).toBe(200);
    expect(dayCount()).toBe(4);
  });

  test("known limits: look-alikes in two part-day files count once, a payment moved off its day counts twice", () => {
    const book = ledger();
    book.add(csv([shop(DAY, "-4.25")]));
    expect(book.add(csv([shop(DAY, "-4.25"), shop(DAY, "-5.00", "", "LARDERHOOK MART")]))).toBe(1);
    expect(book.spent()).toBe(925); // $13.50 was really spent

    const moved = ledger();
    moved.add(csv([shop(DAY, "-4.25", "R1")]));
    expect(moved.add(csv([shop("2026-04-03", "-4.25", "R1")]))).toBe(1);
    expect(moved.spent()).toBe(850);
  });

  test("whole-day files in any order keep the exact total after every import that asks nothing", () => {
    const rnd = prng(20261231);
    const int = (lo: number, hi: number): number => lo + Math.floor(rnd() * (hi - lo + 1));
    let accepted = 0;
    let asked = 0;
    for (let history = 0; history < 120; history += 1) {
      const stable = history % 2 === 0;
      // Few shops and prices, so look-alike payments on one day are common.
      const payments = Array.from({ length: int(4, 14) }, (_, i) => ({
        day: int(1, 6),
        cents: int(1, 2) * 425,
        name: rnd() < 0.6 ? "GRAINSHUTTER SHOP" : "LARDERHOOK MART",
        reference: rnd() < 0.5 ? `R${i}` : "",
      }));
      const book = ledger();
      const covered = new Set<number>();
      for (let f = 0; f < 5; f += 1) {
        const from = int(1, 6);
        const to = int(from, 6);
        const inFile = payments.filter((p) => p.day >= from && p.day <= to);
        if (inFile.length === 0) continue;
        const text = csv(
          inFile.map((p) => {
            const renamed = !stable && rnd() < 0.1;
            const otherReference = !stable && rnd() < 0.1;
            return shop(
              `2026-04-0${p.day}`,
              `-${(p.cents / 100).toFixed(2)}`,
              otherReference ? (p.reference === "" ? "LATE" : "") : p.reference,
              renamed ? `${p.name} PURCHASE` : p.name,
            );
          }),
        );
        try {
          book.add(text);
          accepted += 1;
          for (const p of inFile) covered.add(p.day);
        } catch (e) {
          if (!(e instanceof AppError) || e.status !== 409) throw e;
          expect(stable).toBe(false);
          asked += 1;
        }
        const trueSum = payments
          .filter((p) => covered.has(p.day))
          .reduce((sum, p) => sum + p.cents, 0);
        expect(book.spent()).toBe(trueSum);
      }
    }
    expect(accepted).toBeGreaterThan(300);
    expect(asked).toBeGreaterThan(50);
  });
});

describe("currency columns", () => {
  /** Column name, and whether every row in it must say USD. */
  const COLUMNS: [name: string, isCurrency: boolean][] = [
    ["currency", true],
    ["Currency Code", true],
    ["currency_code", true],
    ["CurrencyCode", true],
    ["currencycode", true],
    ["CCY", true],
    ["txn_curr", true],
    ["Settlement-Ccy", true],
    ["transactionCurrency", true],
    ["TXNCurrency", true],
    ["amount.currency", true],
    ["Amount/Currency Code", true],
    ["Currency (ISO)", true],
    ["Currency Name", true],
    ["Currency.1", true],
    ["Currency2", true],
    ["txncurrency", true],
    ["ccy1", true],
    ["Amount Currency ISO Code", true],
    ["Balance Currency (ISO)", true],
    ["Original Currency Amount", false],
    ["Currency Rate", false],
    ["fx.currency.value", false],
    ["Currency Fee (%)", false],
    ["CCY Balance", false],
    ["currTotal", false],
    ["Current Balance", false],
    ["Recurring", false],
  ];
  const file = (columns: string, cells: string): string =>
    `date,description,amount,${columns}\n${DAY},GRAINSHUTTER SHOP,-4.25,${cells}\n`;

  test("an amount in another currency is refused, so it is never counted as dollars", () => {
    const book = ledger();
    for (const [name] of COLUMNS.filter(([, isCurrency]) => isCurrency)) {
      for (const cell of ["EUR", ""]) {
        expect([name, book.refused(file(name, cell)).details]).toEqual([
          name,
          [`line 2: only USD is supported (found "${cell || "empty"}")`],
        ]);
      }
    }
    for (const cell of ["EUR", "3.90 EUR"]) book.refused(file("Original Currency Amount", cell));
    // One column says USD, the other does not.
    book.refused(file("currency,CCY", "USD,EUR"));
    expect(book.spent()).toBe(0);
  });

  test("a dollar file with a balance, a recurring flag or an exchange rate imports", () => {
    for (const [name] of COLUMNS.filter(([, isCurrency]) => !isCurrency)) {
      const book = ledger();
      expect([name, book.add(file(`Currency Code,${name}`, "usd,149.50"))]).toEqual([name, 1]);
      expect(book.spent()).toBe(425);
    }
  });
});

describe("bill numbers after a spaced star", () => {
  test("two monthly bills with invoice numbers stay two subscriptions", () => {
    const book = ledger();
    book.add(
      csv([
        ["2026-02-05", "GRAINSHUTTER * INVOICE 42", "-10.00", "Software", "A1"],
        ["2026-03-05", "GRAINSHUTTER * INVOICE 43", "-10.00", "Software", "A2"],
        ["2026-02-20", "LARDERHOOK * JANUARY26", "-20.00", "Software", "B1"],
        ["2026-03-20", "LARDERHOOK * FEBRUARY26", "-20.00", "Software", "B2"],
      ]),
    );
    expect(
      listSubscriptions(book.ctx.db)
        .map((s) => [s.merchantKey, s.currentAmountCents])
        .sort(),
    ).toEqual([
      ["GRAINSHUTTER", 1000],
      ["LARDERHOOK", 2000],
    ]);
  });
});

describe("refused files", () => {
  test("every refusal says that nothing was imported and what to do", async () => {
    const { call, ctx } = testApp(ledger().ctx);
    const auth = await login(call);
    const accountId = idOf(ctx.db, "accounts", "vellumfield-card");
    const send = async (body: Record<string, unknown>) => {
      const res = await call(
        "/api/imports",
        mutation(auth, "POST", { accountId, sourceName: "f.csv", ...body }),
      );
      const json = (await res.json()) as { error?: { message: string; confirmToken?: string } };
      return {
        status: res.status,
        message: json.error?.message ?? "",
        confirmToken: json.error?.confirmToken,
      };
    };
    const header = "date,description,amount";
    expect((await send({ csv: `${header}\n${DAY},STORED,-1.00\n` })).status).toBe(200);
    for (const text of [
      "",
      `${header}\n`,
      `${header}\n${DAY},CAF\uFFFD,-1.00\n`,
      `${header}\n${DAY},"OPEN QUOTE,-1.00\n`,
      `${header}\nnot-a-date,SHOP,-1.00\n`,
      `${header},currency\n${DAY},SHOP,-1.00,EUR\n`,
      `${header},\n${DAY},SHOP,-1.00,\n`,
      `${header},amount\n${DAY},SHOP,-1.00,-1.00\n`,
      `date,amount\n${DAY},-1.00\n`,
      `"da\nte",description,amount\n${DAY},SHOP,-1.00\n`,
      `date\t,description,amount\n${DAY},SHOP,-1.00\n`,
      `${header}\n${`${DAY},SHOP,-1.00\n`.repeat(5001)}`,
      `${header}\n${`${DAY},SHOP,-1.00\n`.repeat(5010)}`,
      `${header}\n${DAY},SHOP,-1.00\n`,
    ]) {
      const { status, message } = await send({ csv: text });
      expect(status).toBeGreaterThanOrEqual(400);
      expect(message).toMatch(
        /^Nothing from this file was imported\. .*(Check|Choose|Correct|Give|Name|Remove|Rename|Save|Split|Cancel|cancel)\b/,
      );
    }
    expect((await send({ accountId: 99, csv: `${header}\n` })).message).toMatch(
      /^Nothing .*Choose/,
    );
    expect((await send({ csv: `${header}\n${DAY},SHOP,-1.00\n`, confirmToken: true })).status).toBe(
      400,
    );
    expect(
      (await send({ csv: `${header}\n${DAY},SHOP,-1.00\n`, confirmToken: "yes" })).status,
    ).toBe(400);
    expect(
      (await send({ csv: `${header}\n${DAY},SHOP,-1.00\n`, confirmToken: "0".repeat(64) })).status,
    ).toBe(409);
    expect(count(ctx.db, "SELECT COUNT(*) AS n FROM transactions")).toBe(1);
    const preview = await send({ csv: `${header}\n${DAY},SHOP,-1.00\n` });
    expect(preview.status).toBe(409);
    expect(preview.confirmToken).toMatch(/^[0-9a-f]{64}$/);
    expect(
      (
        await send({
          csv: `${header}\n${DAY},SHOP,-1.00\n`,
          confirmToken: preview.confirmToken,
        })
      ).status,
    ).toBe(200);
    expect(count(ctx.db, "SELECT COUNT(*) AS n FROM transactions")).toBe(2);
  });

  test("a file just under 2 MB full of quotes fits into the request", async () => {
    const { call, ctx } = testApp(ledger().ctx);
    const auth = await login(call);
    const text = `date,description,amount,note\n${`${DAY},SHOP,-1.00,"${'""'.repeat(490)}"\n`.repeat(1980)}`;
    expect(text.length).toBeGreaterThan(1_980_000);
    expect(text.length).toBeLessThanOrEqual(2_000_000);
    const accountId = idOf(ctx.db, "accounts", "vellumfield-card");
    const body = { accountId, sourceName: "f.csv", csv: text };
    const res = await call("/api/imports", mutation(auth, "POST", body));
    expect(res.status).toBe(200);
  });
});

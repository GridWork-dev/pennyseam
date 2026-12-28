# Pennyseam

A local spending ledger that runs on invented data. It imports CSV files, splits charges between personal and business, keeps every correction in a history and finds recurring charges.

**Status:** Demo · Built in December 2026.

> **Invented data only.** Seeded with fictional accounts, merchants, projects and amounts. Not financial, tax or legal advice.

**[Try it in your browser](https://gridwork-dev.github.io/pennyseam/)**. Nothing to install, nothing leaves the tab.

![Overview screen of Pennyseam in light theme showing 12 months of personal and business spending, category breakdown and top merchants on invented data](docs/media/overview.png)

## Build the browser version yourself

The app builds to a self-contained static page (`dist/static/`, about 1.3 MB uncompressed including SQLite compiled to WebAssembly via `sql.js`) that runs completely inside one browser tab:

```sh
bun install --frozen-lockfile
bun run build:static
```

Serve `dist/static/` from any static HTTP server, including a subfolder or plain `http://`. It makes no requests to other hosts and keeps ledger data only in tab memory (only the Personal/Business/Combined scope choice is stored in `localStorage`).

## One codebase on a server and in a tab

Both the local Bun server and the static browser build run the exact same SQLite schema, `STRICT` tables, immutability triggers, deterministic seed generator, classification rules, subscription detector, API router and React UI. A 27-line synchronous adapter interface (`src/shared/db.ts`) sits underneath: `bun:sqlite` implements it on the server, and `sql.js` (WebAssembly) implements it in the browser tab.

## Run locally

Requires [Bun](https://bun.sh) 1.4.5 (pinned in `.bun-version`). Running the full test suite also requires `sqlite3` on `PATH` (used by `tests/backup-restore.test.ts`).

```sh
bun install --frozen-lockfile
bun run start
```

Open `http://127.0.0.1:4317/` (or `http://localhost:4317/`). Tested in Chrome and Firefox. On WebKit (the engine of Safari), the local server starts, but the page does not because WebKit drops the loopback session cookie.

On first start the server creates `data/pennyseam.sqlite` (directory mode `0700`, file mode `0600`) and seeds 649 invented transactions (Nov 2025 – Dec 2026) across five fictional accounts:

| Account             | Institution (fictional)    | Kind        | Default  |
| ------------------- | -------------------------- | ----------- | -------- |
| Reedsluice Checking | Reedsluice Credit Union    | checking    | personal |
| Vellumfield Card    | Vellumfield Card Co.       | credit card | personal |
| Pebbleknot Wallet   | Pebbleknot Pay             | wallet      | personal |
| Workshop Operating  | Lintelhook Commercial Bank | checking    | business |
| Workshop Card       | Lintelhook Commercial Bank | credit card | business |

## Who it is for

Anyone who wants to try or inspect a single-user spending ledger that keeps imported rows immutable, separates personal and business lines to the cent, records every edit in an append-only history, and runs on one machine or inside one browser tab with no outside services.

## What it does

- **Overview:** Personal, business or combined spending, income and net totals by month, top categories and merchants (drilling down with exact category or merchant filters and the same date window), and active recurring run rate.
- **Transactions:** Filter by account, category, exact merchant, project, date range or classification source. Open any row to see its read-only original fields, override classification, split across up to 20 personal/business lines and projects, inspect the append-only correction history, or revert to automatic classification.
- **Rules:** Remembered merchant rules (per account or across all accounts). Hand-edited or split charges are never overwritten by a rule. Precedence: split → manual edit → rule → account default.
- **Subscriptions and alerts:** Detects fixed monthly, annual and usage-based recurring charges, keeps established series attached across brief gaps or late postings, marks overdue series as no longer seen so they drop out of the total, computes exact annual totals without rounding drift, tracks price steps on established fixed plans, and raises in-app alerts for new recurring charges, fixed-plan price increases, annual renewals or charges after a cancellation date.
- **Dev spend:** Business-only spending on developer tools by service and project, optional equal spread of shared overhead across active projects, and a downloadable monthly JSON summary (`byService` and `byProject` slugs and integer cents only).
- **Settings:** Rename, recolour, add or archive projects; change account defaults; import CSV statements; reset the database back to the initial invented seed.

### CSV import format

```csv
date,description,amount,category,reference
2026-11-03,BORAGEFIELD GROCERS #0412,-158.84,Groceries,VC-121068
```

- `date` is `YYYY-MM-DD`. `amount` is in US dollars, negative for money out. `category` and `reference` are optional. Rows land in one of the five invented accounts.
- **A file should hold whole days.** A day with nothing stored is added. If the file has every row already stored for a day, only its extra rows are added, so importing a file twice adds nothing. If the file has new rows for a day but lacks some that are stored, the app writes nothing, says what it would add and asks: add the rows that are not there yet, or cancel. An import never removes a row. If the file lacks stored rows, the receipt names the days, and the totals still count those rows.
- Two rows are the same when date, amount, description (in any case) and reference match.
- A currency column must say `USD` in every row. That is any column whose name contains `currency` or has the word `ccy` or `curr`. Columns for amounts and rates, such as `Original Currency Amount` or `Currency Rate`, are fine if no cell in them has a letter. In doubt the file is refused. Without a currency column, amounts are taken as US dollars.
- One bad header or row refuses the whole file. Limits: UTF-8, 5,000 rows, 2 MB, 64 columns, 1,024 characters per field, dates from 2000 to 2099 and at most 7 days ahead (UTC).
- `examples/` holds three November 2026 statements from the same seed.

### How totals stay exact

- **Integer cents only:** Every amount is parsed as integer cents and stored in `STRICT` SQLite tables. Even splits and shared overhead use largest-remainder allocation so parts always sum to the exact whole.
- **Immutable originals:** `BEFORE UPDATE` and `BEFORE DELETE` triggers on `transactions` and `classification_events`, with `PRAGMA recursive_triggers = ON` so `INSERT OR REPLACE` cannot bypass them, keep imported rows and history read-only.
- **Transfers and money in:** Moves between your own accounts (card payments, wallet transfers, owner draws) count as neither spending nor income, and the Overview reports the larger of transfer-in and transfer-out rather than adding both sides. Refunds in an expense category reduce spending; money in without a known category counts as Other income rather than negative spending.
- **Line-level sums:** Spending, income, net and recurring totals sum allocation lines, so personal plus business equals combined to the cent. Transfers are the exception: each scope shows the larger of transfers in or out rather than adding both sides. Subscription detection looks at whole charges.

See [docs/schema.md](docs/schema.md) for the schema and WAL-safe backup and restore steps.

## One bug found and fixed

The first import compared only the `reference`. A $50 purchase and its refund shared one, so the refund was dropped as a duplicate and the $50 still counted as spent. Later versions tried to work out which row of a new file was the same payment as a stored row. That is a guess, and each version was wrong for some order of files.

Now the import compares whole days and asks when a day does not match. A test cuts random histories into overlapping files, imports them in random order and compares the total with a separate sum each time.

## Commands and settings

| Command                | What it does                                                                       |
| ---------------------- | ---------------------------------------------------------------------------------- |
| `bun run start`        | Start the local server on `127.0.0.1` (client bundled in memory at startup)        |
| `bun run dev`          | Start with file watching and inline source maps                                    |
| `bun run seed`         | Wipe the local SQLite file (including any imports) and regenerate the seed         |
| `bun run check`        | Lint, typecheck, tests, example CSV drift check, production build and static build |
| `bun run examples`     | Regenerate `examples/*.synthetic.csv` from the deterministic seed generator        |
| `bun run build`        | Verify minified browser and Bun server bundles in `dist/web` and `dist/server`     |
| `bun run build:static` | Build the in-tab WebAssembly static demo to `dist/static/`                         |

Optional environment variables (generic names such as `PORT` or `DATABASE_URL` are ignored):

| Variable         | Default                 | Meaning                                                 |
| ---------------- | ----------------------- | ------------------------------------------------------- |
| `PENNYSEAM_PORT` | `4317`                  | Port on `127.0.0.1` (`1024`–`65535`)                    |
| `PENNYSEAM_DB`   | `data/pennyseam.sqlite` | SQLite file path (`:memory:` for an in-memory session)  |
| `PENNYSEAM_DEV`  | unset                   | Set to `1` for unminified client assets and source maps |

## Limits

- **No bank connections:** Talks to no bank, card issuer, payment app or external service.
- **One user, no login:** There is no password: any program or user account on the same computer can open the page and read or change the ledger. The server binds `127.0.0.1` only and enforces loopback `Host` and `Origin`, CSRF tokens and a strict CSP.
- **Browser support:** Tested in Chrome and Firefox, not on real phones. On WebKit (the engine of Safari), the local server starts, but the page does not because WebKit drops the loopback cookie (the browser version needs no cookie and works there too).
- **Payments the import cannot tell apart:** Two payments that look exactly alike, in two files that each hold only part of the same day, count once. A payment that a bank moves to another date can count twice if the new file has no row for its old day.
- **One subscription per merchant per account:** Two separate plans billed under the same merchant name on the same card are not tracked as separate subscriptions, and a second plan on the same card can prevent either from being detected. Overdue detection uses the newest transaction across all accounts, so an account imported months behind other accounts can show older plans as no longer seen until updated.
- **Opening charges and month-end dates:** A bill that posts late among its first three charges can hide a usage-based series until three on-cadence charges appear. A price change right at the start can be shown as varying or start a new series, without an alert. After February the next date of a last-day plan can show the 28th or 29th until the next charge arrives.
- **Merchant names with `*`:** Months and billing words such as `INVOICE` or `PLAN` are dropped, but after a spaced `*` a billing word needs a number: `X * INVOICE 42` is X, `X * TEAM` is a shop called TEAM. Reference codes with digits are dropped too. A word with one or two digits, such as `ABC12`, or a code made only of letters can be taken for a shop name.
- **Fixed demo accounts:** Imports land in one of the five invented accounts; there is no empty-start mode or account creator.
- **Not financial advice:** Demonstration software only.

## How it was built

I picked the problem, set the rules and made the design calls. AI agents wrote most of the code.

AI agents ran the tests (`bun run check`) and clicked through imports, bad CSV inputs, splits, reverts and subscriptions in Chrome.

## Licence

MIT License — see [LICENSE](LICENSE), [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md), and [ASSETS.json](ASSETS.json). Self-hosted font files are installed from npm (`@fontsource-variable/inter`, `@fontsource-variable/geist-mono`, OFL-1.1) and bundled at build time; `bun run build:static` copies their licence texts to `dist/static/FONTS-LICENSE.txt`.

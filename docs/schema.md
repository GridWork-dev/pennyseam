# Schema and backups

The server creates the SQLite database automatically on first start using the single v1 schema in `src/server/db/ddl.ts`. A build refuses to open a database whose `schema_version` is newer than itself or that contains unrecognised tables.

## Tables and invariants

Every table uses `STRICT` mode, `PRAGMA foreign_keys = ON` and `PRAGMA recursive_triggers = ON`.

- **Integer cents only.** Monetary amounts (`transactions.amount_cents`, `allocations.amount_cents`, `subscriptions.current_amount_cents`, `subscription_prices.amount_cents`, `alerts.amount_cents`) are `INTEGER` cents, never floats.
- **Immutable imports.** `BEFORE UPDATE` and `BEFORE DELETE` triggers on `transactions` (with `recursive_triggers = ON` so `INSERT OR REPLACE` cannot bypass them) block changes to imported rows. Each row has `UNIQUE (account_id, source_key)`. The key is a hash of date, amount, description, reference and a counter for equal rows of one day in one file. An import adds to a day only if the file holds every row stored for it. Otherwise it writes nothing until the user says to add the missing rows.
- **Append-only audit trail.** `BEFORE UPDATE` and `BEFORE DELETE` triggers on `classification_events` keep the full correction history intact.
- **Scope rules.** Database `CHECK` constraints enforce that personal lines and rules carry no project (`project_id IS NULL`) and business lines and rules always carry a project (`project_id IS NOT NULL`).
- **Retained user choices.** `subscriptions.detected` and `alerts.active` hide recurring series or alerts that temporarily stop applying (for example, while charges are reclassified as transfers) instead of deleting them, so cancellation dates and dismissals survive.

## Backups and restore

The database runs in WAL mode: committed changes can live in `pennyseam.sqlite-wal` until SQLite checkpoints them. **Copying only the `.sqlite` file while the server is running can miss committed transactions.** Always use SQLite's `.backup` command with `-bail`.

Stop the server before comparing counts. SIGINT and SIGTERM drain in-flight requests and run `PRAGMA wal_checkpoint(TRUNCATE)`.

```sh
finance_copy_verified() (
  set -eu
  src=$1
  dest=$2
  case "$dest" in *[!a-zA-Z0-9_./-]*) exit 1 ;; esac
  [ -s "$src" ] || { echo "Missing database: $src" >&2; exit 1; }
  for candidate in "$dest" "$dest-wal" "$dest-shm" "$dest-journal"; do
    if [ -e "$candidate" ] || [ -L "$candidate" ]; then
      echo "Refusing existing path: $candidate" >&2
      exit 1
    fi
  done
  sqlite3 -bail "$src" ".backup '$dest'" || exit 1
  result=$(sqlite3 -bail "$dest" 'PRAGMA integrity_check; PRAGMA foreign_key_check;') || exit 1
  [ "$result" = ok ] || exit 1
  for t in transactions classification_events rules subscriptions alerts; do
    before=$(sqlite3 -bail "$src" "SELECT COUNT(*) FROM $t") || exit 1
    after=$(sqlite3 -bail "$dest" "SELECT COUNT(*) FROM $t") || exit 1
    [ "$before" = "$after" ] || { echo "Count mismatch: $t" >&2; exit 1; }
  done
  echo "Verified $dest"
)

backup=data/backups/pennyseam-backup.sqlite
mkdir -p data/backups && finance_copy_verified data/pennyseam.sqlite "$backup"
```

To restore, copy the verified backup to a fresh path so stale WAL files cannot replay:

```sh
finance_copy_verified "$backup" data/restored.sqlite &&
  PENNYSEAM_DB=data/restored.sqlite bun run start
```

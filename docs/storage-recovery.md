# SQLite recovery and storage port conformance

## Run the local checks

From a checkout with the lockfile dependencies installed, run

```sh
npm run build:test
node --disable-warning=ExperimentalWarning --test dist-test/tests/storage-recovery.test.js dist-test/tests/storage-conformance.test.js
```

All fixtures use synthetic data. The recovery tests create disposable SQLite files and deliberately terminate **only their own writer child processes**.

## Recovering an interrupted operation

1. Stop other writers. Keep a separate verified copy of the database before attempting a migration or repair. The fixtures use SQLite `VACUUM INTO` with a fresh destination and open the copy read-only to check the previous schema, data, `PRAGMA integrity_check` and `PRAGMA foreign_key_check`. Keep any original WAL files with the original database.
2. Reopen using a compatible build. The store rejects a gap or future version in `schema_migrations` with `SCHEMA_VERSION_UNSUPPORTED` before changing the persistent journal mode. This check compares version numbers only. It cannot authenticate a database or verify an arbitrary schema. Existing v1 scopes start with a dirty FTS revision on upgrade so the first search rebuilds candidates from the canonical rows.
3. For a **single adapter command**, retry the exact input, including `scopeId`, `commandId`, `now` and any `receiptId`. If the transaction never committed, the adapter can apply it. If it committed, a fresh adapter checks the saved receipt and current effect before returning the result. On `COMMAND_RECEIPT_INVALID` or `COMMAND_NOT_APPLIED`, inspect the current projection and the original request. Avoid issuing a new command ID just to force a write.
4. A committed edit can still be `needs_review`. Check the current sources before explicit confirmation. A receipt alone cannot certify that the statement is correct. Higher-level review operations have their own transaction and retry contract.
5. If an otherwise valid store has a missing derived index, use `store.rebuildSearchIndex(scopeId)` and recheck expected hits and hidden IDs. A rebuild never repairs canonical data. For a damaged receipt or failed integrity check, protect the original and inspect a verified copy in isolation.

### Historical replacements

Before v4, a superseded claim kept the replacement ID only in its command receipt. The v5 data migration also handles stores already opened with v4. It fills an empty link only when one well-formed persisted supersede command matches the claim, scope, command key and update timestamp. The replacement must be a distinct claim in the same scope. Hidden claims, missing targets and conflicting links are skipped. The migration preserves receipts and review history. The usual eligibility checks still run on retry. Verify the links on a restored copy before upgrading the live database.

### What the recovery suite measures

- The writer stops inside an SQLite trigger after inserting the command receipt, or immediately after the native commit before returning its result. Both boundaries are exercised for `edit`, `confirm` and `delete`. The parent opens a fresh connection, checks row and index effects, retries with writes disabled where a receipt exists, and verifies the other scope.
- Frozen synthetic version 1, 2 and 3 fixtures exercise forward migration, repeated reopen and historical reference preservation. Version 1 represents a partial migration. The fixtures also force a DDL failure and check that a subsequent retry can succeed after resolving the synthetic conflict.
- Lifecycle receipts reserve deleting, trashed and purged targets. Attempting to overwrite one rejects the transaction, including a source-sync batch. A restored receipt allows normal writes. A malformed or dangling deletion receipt fails closed before candidate filtering. This adds work proportional to receipt targets, with ID-only lookups in batches for non-candidate rows. Their contents are never loaded by these checks.
- The tests cover competing creates and deletes on one connection. They do not establish general multi-writer safety, hardware power-loss durability, worktree identity, physical erasure or automatic downgrade compatibility. Keep a single writer. Deletion receipts hide rows from normal retrieval while canonical rows and derived candidates may remain on disk. The benchmark-only `gateMode: 'off'` deliberately bypasses the gate and is unsuitable for user data.

## Check an independent storage port

The reusable suite **writes synthetic commands**. Supply two distinct, empty, active scopes in a disposable store. It leaves the rows and command receipts in place for inspection. Never point it at a production store. Run this example as an ES module from the repository root after `npm run build`.

```js
import { SqliteMemoryStore } from './dist/storage/sqliteStore.js';
import { runStorageConformance } from './dist/storage/conformance.js';

const store = new SqliteMemoryStore(':memory:');
try {
  const scopeIds = ['first', 'second'];
  for (const id of scopeIds) store.ensureScope(id);
  const report = await runStorageConformance(store, { scopeIds });
  console.log(report);
} finally {
  store.close();
}
```

Replace the store with a `MemoryStoragePort` to exercise a host adapter. A successful report lists eight checks, 14 committed commands and 14 retries through fresh adapters. The runner also exercises rejected commands. A failure throws `StorageConformanceError` with a check identifier. Backend messages and row contents are omitted.

| Check | Expected behavior |
| --- | --- |
| `empty-scopes` | Both scopes are empty, active, distinct and free of collisions with the fixture command IDs. |
| `strict-and-grounded` | Strict starts pending. A grounded proposal with valid refs can enter retrieval. |
| `scope-and-receipt-isolation` | Same IDs across scopes stay separate. A retry with different input fails without writing. |
| `historical-refs-and-redacted-drift` | Source changes preserve prior references, block the outdated hit and produce only the specified diagnostic fields. |
| `reconcile-edit-and-confirm` | Reconciliation and editing keep the claim pending until explicit confirmation. |
| `supersede-and-archive` | A retired claim stops appearing in normal hits. |
| `delete-rebuild-and-retry` | An adapter index rebuild keeps the deleted claim hidden and the sibling scope usable. |
| `deleted-id-reservation` | A failed attempt to reuse a hidden ID leaves the canonical rows and command table untouched for that request. |

The same checks run against native SQLite and an independent asynchronous JSON-file fixture. The JSON implementation is a test reference for these cases only. It has no production concurrency or migration guarantees. Negative controls include a missing retry lookup, a writer that rewrites historical references and a writer that reports failure after changing hidden data. Passing this finite suite alone does not establish FTS ranking quality, recovery, MCP interoperability or task benefit.

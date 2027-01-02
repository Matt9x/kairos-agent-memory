# Worktree isolation and first use of existing databases

## Choose a store

Each local checkout normally has its own `.kairos/memory.db`. Add `.kairos/` to that checkout's ignore rules and keep the database out of Git. For two linked worktrees using one explicit SQLite file, choose a distinct `--scope` for each worktree. Use the same `--repo`, `--db` and `--scope` in each CLI and MCP client for that tree.

The workspace service binds a persistent scope to the canonical root directory on first use. A matching commit, branch or file digest cannot authorize a second location. The binding uses a digest of the canonical path and filesystem device and directory IDs. The `workspace_root_v1` metadata entry contains no plaintext path or file IDs. This deterministic value can still be correlated across copies. Treat it as local metadata.

| Situation | Action |
| --- | --- |
| New or empty scope | Opens and records the binding automatically. |
| Existing populated scope with no binding | `WORKSPACE_SCOPE_UNBOUND`. Verify ownership and back up the complete file before one-time adoption. |
| Different physical root, damaged marker or marker changed while running | `WORKSPACE_SCOPE_MISMATCH`. Stop that client. Open the original root, or use a different database or a fresh scope. Adoption cannot override a recorded identity. |
| Missing or inaccessible directory | `WORKSPACE_ROOT_UNAVAILABLE`. Restore the expected root or correct the configured path. |
| Failed binding verification | `WORKSPACE_SCOPE_UNVERIFIED`. Inspect the database and retry on a verified copy. |
| Branch switch in the same directory | A normal recall synchronizes the sources again. A stored projection, including `--no-sync`, may still reflect the previous branch. Use separate scopes for separate branch histories. |

## Adopt a legacy scope

1. Stop all writers, including older CLI and MCP processes. Confirm the original checkout and scope from your own records. An unbound database cannot identify its rightful owner. If the origin is uncertain, preserve the file and start with a new database.
2. Keep a verified backup of **the entire SQLite database** outside the repository. Upgrades apply to the whole file, including other scopes. A live WAL can contain committed changes absent from the main file. Use SQLite's backup facilities and a fresh private destination. Preserve the original files until recovery is verified.
3. Rehearse on a separate restored copy. Check the schema version, all scopes, source references, history, command receipts and hidden claims before and after opening the copy. The test fixture below compares the complete v3 application tables and checks that a deleted claim stays hidden.
4. After verification, run the explicit adoption once from the original worktree. For the default file and scope, use `kairos init --repo . --adopt-unbound-scope`. For an external file, also provide `--db <file> --scope <id>`. The equivalent TypeScript constructor option is `adoptUnboundScope: true`. Omit the option on subsequent opens. The MCP server never infers consent from a failed launch.
5. Reopen with the normal client configuration and perform a synchronized recall. Keep the backup until all needed records and scopes have been checked.

The following optional Node.js example creates a new backup from a read-only connection. Save it as `backup.mjs` and run `node backup.mjs <source-db> <new-backup-file>` after stopping all writers. Both file locations must be local and private. It checks SQLite integrity and compares application table counts. Match your expected records separately before adoption.

```js
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const [source, destination] = process.argv.slice(2);
if (!source || !destination || existsSync(destination)) throw new Error('Supply a source and a fresh destination');
function inspect(db) {
  assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  const tables = new Set(db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").all().map(row => row.name));
  const names = ['schema_migrations', 'scopes', 'sources', 'claims', 'commands', 'receipts',
    'workspace_meta', 'claim_reviews', 'search_index_state', 'claims_fts'];
  return names.filter(name => tables.has(name)).map(name =>
    [name, db.prepare('SELECT COUNT(*) AS n FROM ' + name).get().n]);
}
const original = new DatabaseSync(source, { readOnly: true });
try {
  const counts = inspect(original);
  original.prepare('VACUUM INTO ?').run(destination);
  const backup = new DatabaseSync(destination, { readOnly: true });
  try { assert.deepEqual(inspect(backup), counts); } finally { backup.close(); }
} finally {
  original.close();
}
```

### Restore or move a checkout

Restore a verified backup into a **new file** while no other clients are using that copy. Keep the old file and its sidecars separate. A bound backup can reopen under its original physical directory with its original scope. The database filename itself is outside the identity. A restored unbound legacy copy still requires explicit adoption.

Moving or recreating the checkout, or remounting storage, can change the physical identity. If the original directory still exists, restore its previous canonical location before reopening. If that identity cannot be recovered, start a new scope or database and revalidate the necessary facts from current sources. There is no automatic rebinding or force-adoption path. Do not edit or remove the binding to bypass this check.

## Coverage and limits

The CLI, MCP server and `WorkspaceMemoryService` enforce this rule on open and at the start of workspace operations. The service uses a read-only preflight before opening an existing file for migration. First-use binding is checked again in a SQLite writer transaction. Long-lived services recheck the root and a single indexed metadata row. Aliases resolve to the physical directory at startup. `:memory:` instances are private to their connections.

The check covers accidental scope reuse. Direct SQL, the low-level storage and sync APIs, and older clients can bypass it. It cannot distinguish an in-place replacement of repository contents under an unchanged directory identity. Some filesystems reuse or omit physical IDs. A directory can also change during an operation. These tests establish neither general concurrent-writer safety nor an access-control boundary.

Run `npm run build`, `npm run build:test`, then `node --disable-warning=ExperimentalWarning --test dist-test/tests/worktree-isolation.test.js`. The suite uses temporary Git repositories, an actual linked worktree, CLI/MCP processes and synthetic legacy data. A host that prohibits symlinks or junctions reports a separate skip for the alias test. See [storage recovery](storage-recovery.md) for transaction interruption and migration tests.

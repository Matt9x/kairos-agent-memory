import { DatabaseSync } from 'node:sqlite';
import type { MemoryCommand } from '../../src/core/types.js';

// Frozen synthetic schema, independent of the current migration runner. Version 1
// models a partial upgrade, version 2 the M2/M3 store, and version 3 the M4 store.
export function seedLegacyDatabase(path: string, version: 1 | 2 | 3, deletion: MemoryCommand): void {
  if (deletion.kind !== 'delete') throw new Error('Expected a delete fixture');
  const db = new DatabaseSync(path);
  try {
    db.exec(`
      CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL);
      CREATE TABLE scopes (id TEXT PRIMARY KEY, state TEXT NOT NULL);
      CREATE TABLE sources (
        scope_id TEXT NOT NULL, id TEXT NOT NULL, content TEXT NOT NULL,
        source_version TEXT NOT NULL, source_digest TEXT, valid_from TEXT, valid_until TEXT, invalidated_at TEXT,
        PRIMARY KEY (scope_id, id), FOREIGN KEY (scope_id) REFERENCES scopes(id) ON DELETE CASCADE
      );
      CREATE TABLE claims (
        row_id INTEGER PRIMARY KEY AUTOINCREMENT, scope_id TEXT NOT NULL, id TEXT NOT NULL,
        statement TEXT NOT NULL, status TEXT NOT NULL, source_version TEXT NOT NULL, source_digest TEXT,
        source_refs_json TEXT NOT NULL, valid_from TEXT, valid_until TEXT, invalidated_at TEXT,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        UNIQUE (scope_id, id), FOREIGN KEY (scope_id) REFERENCES scopes(id) ON DELETE CASCADE
      );
      CREATE INDEX idx_claims_scope_status ON claims (scope_id, status);
      CREATE TABLE commands (scope_id TEXT NOT NULL, id TEXT NOT NULL, result TEXT NOT NULL, PRIMARY KEY (scope_id,id));
      CREATE TABLE receipts (
        scope_id TEXT NOT NULL, id TEXT NOT NULL, status TEXT NOT NULL, targets_json TEXT NOT NULL,
        PRIMARY KEY (scope_id,id)
      );
      CREATE VIRTUAL TABLE claims_fts USING fts5(scope_id UNINDEXED, claim_id UNINDEXED, tokens, tokenize='unicode61');
    `);
    const { scopeId, now, claimId, receiptId, commandId } = deletion;
    const migration = db.prepare('INSERT INTO schema_migrations VALUES (?, ?, ?)');
    migration.run(1, 'v2_canonical_tables_and_fts5', now);
    if (version >= 2) {
      db.exec(`
        CREATE TABLE search_index_state (
          scope_id TEXT PRIMARY KEY, canonical_rev INTEGER NOT NULL DEFAULT 0, indexed_rev INTEGER NOT NULL DEFAULT 0,
          FOREIGN KEY (scope_id) REFERENCES scopes(id) ON DELETE CASCADE
        );
        CREATE TRIGGER scopes_ai AFTER INSERT ON scopes BEGIN
          INSERT OR IGNORE INTO search_index_state VALUES (NEW.id, 0, 0);
        END;
        CREATE TRIGGER scopes_ad AFTER DELETE ON scopes BEGIN
          DELETE FROM search_index_state WHERE scope_id = OLD.id;
        END;
      `);
      for (const table of ['claims', 'sources']) {
        for (const [action, condition] of [
          ['INSERT', '= NEW.scope_id'], ['UPDATE', 'IN (OLD.scope_id, NEW.scope_id)'], ['DELETE', '= OLD.scope_id'],
        ]) {
          db.exec(`
            CREATE TRIGGER ${table}_a${action[0].toLowerCase()} AFTER ${action} ON ${table} BEGIN
              UPDATE search_index_state SET canonical_rev = canonical_rev + 1 WHERE scope_id ${condition};
            END;
          `);
        }
      }
      migration.run(2, 'canonical_revision_triggers_for_derived_fts', now);
    }
    if (version >= 3) {
      db.exec(`
        ALTER TABLE claims ADD COLUMN transitions_json TEXT NOT NULL DEFAULT '[]';
        CREATE TABLE workspace_meta (
          scope_id TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, updated_at TEXT NOT NULL,
          PRIMARY KEY (scope_id, key), FOREIGN KEY (scope_id) REFERENCES scopes(id) ON DELETE CASCADE
        );
      `);
      migration.run(3, 'claim_transitions_and_workspace_meta', now);
    }

    // No FTS rows. An unfinished v1 store has no revisions; v2 and later detect
    // these direct inserts via their revision triggers.
    db.prepare("INSERT INTO scopes VALUES (?, 'active')").run(scopeId);
    db.prepare("INSERT INTO sources VALUES (?, 'src', 'legacy source', 'v1', NULL, NULL, NULL, NULL)").run(scopeId);
    const refs = JSON.stringify([{ sourceId: 'src', sourceVersion: 'v1', sourceDigest: null }]);
    const insert = db.prepare(`
      INSERT INTO claims (scope_id, id, statement, status, source_version, source_digest,
                          source_refs_json, created_at, updated_at)
      VALUES (?, ?, 'legacy memory', 'confirmed', 'v1', NULL, ?, ?, ?)
    `);
    for (const id of [claimId, 'survivor']) insert.run(scopeId, id, refs, now, now);
    db.prepare("INSERT INTO receipts VALUES (?, ?, 'trashed', ?)").run(
      scopeId, receiptId, JSON.stringify([{ table: 'claims', id: claimId }]),
    );
    db.prepare('INSERT INTO commands VALUES (?, ?, ?)').run(
      scopeId, commandId, JSON.stringify({ command: deletion, status: 'trashed' }),
    );
    if (version === 3) {
      db.prepare("INSERT INTO workspace_meta VALUES (?, 'fixture', 'retained', ?)").run(scopeId, now);
      db.prepare("UPDATE claims SET transitions_json = ? WHERE id = 'survivor'")
        .run(JSON.stringify([{ from: 'candidate', to: 'confirmed', at: now }]));
    }
  } finally {
    db.close();
  }
}

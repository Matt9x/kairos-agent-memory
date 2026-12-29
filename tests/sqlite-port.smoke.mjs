// Optional integration fixture. Only the commands exercised below are implemented.
import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { createMemoryPersistenceAdapter } from '../src/features/memory/memoryPersistenceAdapter.mjs';

const now = '2026-09-15T00:00:00.000Z';
const refs = [
  { sourceId: 's1', sourceVersion: 'v1', sourceDigest: null },
  { sourceId: 's2', sourceVersion: 'v1', sourceDigest: 'd1' },
];

function seed(db) {
  db.exec(`
    CREATE TABLE relationships (id TEXT PRIMARY KEY, state TEXT);
    CREATE TABLE evidence_items (
      relationship_id TEXT, id TEXT, content TEXT, source_version TEXT, source_digest TEXT,
      PRIMARY KEY (relationship_id, id)
    );
    CREATE TABLE memory_claims (
      relationship_id TEXT, id TEXT, statement TEXT, status TEXT, source_version TEXT,
      source_digest TEXT, source_refs_json TEXT, created_at TEXT, updated_at TEXT, invalidated_at TEXT,
      PRIMARY KEY (relationship_id, id)
    );
    CREATE TABLE commands (scope TEXT, id TEXT, result TEXT, PRIMARY KEY (scope, id));
    CREATE TABLE receipts (scope TEXT, id TEXT, target TEXT, PRIMARY KEY (scope, id));
    INSERT INTO relationships VALUES ('a', 'active'), ('b', 'active');
    INSERT INTO evidence_items VALUES
      ('a', 's1', 'Afternoon', 'v1', NULL), ('a', 's2', 'Tea', 'v1', 'd1'),
      ('b', 's1', 'Foreign canary', 'v1', NULL);
  `);
  const insert = db.prepare("INSERT INTO memory_claims VALUES (?, 'c', ?, ?, 'v1', NULL, ?, ?, ?, NULL)");
  insert.run('a', 'Tea', 'candidate', JSON.stringify(refs), now, now);
  insert.run('b', 'Foreign canary', 'confirmed', JSON.stringify([refs[0]]), now, now);
}

function sqlitePort(db) {
  function write(command, status, apply) {
    const result = { command, status };
    db.exec('BEGIN');
    try {
      assert.equal(apply().changes, 1);
      db.prepare('INSERT INTO commands VALUES (?, ?, ?)').run(command.relationshipId, command.commandId, JSON.stringify(result));
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  return {
    readMemoryScope({ relationshipId }) {
      return {
        relationship: db.prepare('SELECT * FROM relationships WHERE id = ?').get(relationshipId),
        evidenceItems: db.prepare('SELECT * FROM evidence_items WHERE relationship_id = ?').all(relationshipId),
        memoryClaims: db.prepare('SELECT * FROM memory_claims WHERE relationship_id = ?').all(relationshipId),
        receipts: db.prepare('SELECT * FROM receipts WHERE scope = ?').all(relationshipId).map(({ id, target }) => ({
          id, relationshipId, status: 'trashed', targets: [{ table: 'memory_claims', id: target }],
        })),
      };
    },
    lookupMemoryCommand({ relationshipId, commandId }) {
      const row = db.prepare('SELECT result FROM commands WHERE scope = ? AND id = ?').get(relationshipId, commandId);
      return row && JSON.parse(row.result);
    },
    persistMemoryCommand({ command, desiredClaim: claim }) {
      const update = db.prepare(`UPDATE memory_claims SET statement = ?, status = ?, source_version = ?,
        source_digest = ?, source_refs_json = ?, updated_at = ?, invalidated_at = ?
        WHERE relationship_id = ? AND id = ?`);
      return write(command, 'persisted', () => update.run(
        claim.statement, claim.status, claim.sourceVersion, claim.sourceDigest, JSON.stringify(claim.sources),
        claim.updatedAt, claim.invalidatedAt, claim.relationshipId, claim.id,
      ));
    },
    trash({ command, relationshipId, receiptId, artifactId }) {
      return write(command, 'trashed', () => db.prepare('INSERT INTO receipts VALUES (?, ?, ?)').run(relationshipId, receiptId, artifactId));
    },
  };
}

test('SQLite round trip preserves historical refs, scoped decisions and retry receipts', async (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  seed(db);
  const connect = () => createMemoryPersistenceAdapter(sqlitePort(db));
  const scope = { relationshipId: 'a', now };
  const input = { ...scope, claimId: 'c' };
  const confirm = { ...input, kind: 'confirm', commandId: 'confirm-1' };
  const receipt = await connect().execute(confirm);
  const adapter = connect();
  assert.deepEqual(await adapter.execute(confirm), receipt);
  assert.equal((await adapter.searchMemory({ ...scope, query: 'tea' })).length, 1);

  db.exec("UPDATE evidence_items SET content = 'Water', source_digest = 'd2' WHERE relationship_id = 'a' AND id = 's2'");
  db.exec('PRAGMA query_only = ON');
  const blockers = [{ code: 'source-digest-mismatch', sourceId: 's2' }];
  assert.deepEqual(await adapter.explainMemoryEligibility(input), { claimId: 'c', eligible: false, blockers });
  assert.deepEqual(await adapter.previewMemoryReconciliation(scope), [{ claimId: 'c', from: 'confirmed', to: 'needs_review', blockers }]);
  assert.deepEqual(await adapter.searchMemory({ ...scope, query: 'tea' }), []);
  assert.deepEqual((await connect().readScopedMemory(scope)).claims[0].sources, refs);
  db.exec('PRAGMA query_only = OFF');

  const edit = {
    ...input, now: '2026-09-15T00:00:01.000Z', kind: 'edit', commandId: 'edit',
    statement: 'Water', sourceVersion: 'v2', sourceDigest: 'claim-2', sources: [refs[0], { ...refs[1], sourceDigest: 'd2' }],
  };
  await assert.rejects(adapter.execute({ ...edit, sources: [refs[0], refs[0]] }), { code: 'COMMAND_INVALID' });
  await adapter.execute(edit);
  assert.deepEqual(await adapter.searchMemory({ ...edit, query: 'water' }), []);
  const refresh = { ...confirm, commandId: 'confirm-2', now: '2026-09-15T00:00:02.000Z' };
  await adapter.execute(refresh);
  assert.equal((await connect().searchMemory({ ...refresh, query: 'water' })).length, 1);
  assert.deepEqual(await adapter.searchMemory({ ...refresh, query: 'tea' }), []);
  await assert.rejects(adapter.execute(confirm), { code: 'COMMAND_NOT_APPLIED' });

  const hide = { ...input, now: '2026-09-15T00:00:03.000Z', kind: 'delete', receiptId: 'hide-c', commandId: 'delete' };
  assert.deepEqual(await adapter.execute(hide), await connect().execute(hide));
  assert.deepEqual((await adapter.explainMemoryEligibility(hide)).blockers, [{ code: 'claim-unavailable' }]);
  assert.deepEqual(await adapter.previewMemoryReconciliation(hide), []);
  assert.equal((await adapter.searchMemory({ ...hide, relationshipId: 'b', query: 'canary' })).length, 1);
  assert.equal(db.prepare('SELECT count(*) AS n FROM commands').get().n, 4);
  assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
});

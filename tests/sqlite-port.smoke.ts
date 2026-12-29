// Optional integration fixture. Only the commands exercised below are implemented.
import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { createMemoryPersistenceAdapter } from '../src/core/persistenceAdapter.js';
import type { MemoryCommand, MemoryCommandReceipt } from '../src/core/types.js';

/* eslint-disable @typescript-eslint/no-explicit-any */
type AnyRecord = Record<string, any>;

const now = '2026-09-15T00:00:00.000Z';
const refs = [
  { sourceId: 's1', sourceVersion: 'v1', sourceDigest: null },
  { sourceId: 's2', sourceVersion: 'v1', sourceDigest: 'd1' },
];

function seed(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE scopes (id TEXT PRIMARY KEY, state TEXT);
    CREATE TABLE sources (
      scope_id TEXT, id TEXT, content TEXT, source_version TEXT, source_digest TEXT,
      valid_from TEXT, valid_until TEXT, invalidated_at TEXT,
      PRIMARY KEY (scope_id, id)
    );
    CREATE TABLE claims (
      scope_id TEXT, id TEXT, statement TEXT, status TEXT, source_version TEXT,
      source_digest TEXT, source_refs_json TEXT, valid_from TEXT, valid_until TEXT,
      invalidated_at TEXT, created_at TEXT, updated_at TEXT,
      PRIMARY KEY (scope_id, id)
    );
    CREATE TABLE commands (scope TEXT, id TEXT, result TEXT, PRIMARY KEY (scope, id));
    CREATE TABLE receipts (scope TEXT, id TEXT, target TEXT, PRIMARY KEY (scope, id));
    INSERT INTO scopes VALUES ('a', 'active'), ('b', 'active');
    INSERT INTO sources VALUES
      ('a', 's1', 'Afternoon', 'v1', NULL, NULL, NULL, NULL),
      ('a', 's2', 'Tea', 'v1', 'd1', NULL, NULL, NULL),
      ('b', 's1', 'Foreign canary', 'v1', NULL, NULL, NULL, NULL);
  `);
  const insert = db.prepare(`INSERT INTO claims
    (scope_id, id, statement, status, source_version, source_digest, source_refs_json,
     valid_from, valid_until, invalidated_at, created_at, updated_at)
    VALUES (?, 'c', ?, ?, 'v1', NULL, ?, NULL, NULL, NULL, ?, ?)`);
  insert.run('a', 'Tea', 'candidate', JSON.stringify(refs), now, now);
  insert.run('b', 'Foreign canary', 'confirmed', JSON.stringify([refs[0]!]), now, now);
}

function sqlitePort(db: DatabaseSync): AnyRecord {
  function write(command: AnyRecord, status: string, apply: () => void): AnyRecord {
    const result = { command, status };
    db.exec('BEGIN');
    try {
      apply();
      db.prepare('INSERT INTO commands VALUES (?, ?, ?)').run(command.scopeId, command.commandId, JSON.stringify(result));
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  const upsertSource = db.prepare(`INSERT INTO sources
    (scope_id, id, content, source_version, source_digest, valid_from, valid_until, invalidated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(scope_id, id) DO UPDATE SET
      content = excluded.content, source_version = excluded.source_version, source_digest = excluded.source_digest,
      valid_from = excluded.valid_from, valid_until = excluded.valid_until, invalidated_at = excluded.invalidated_at`);
  const upsertClaim = db.prepare(`INSERT INTO claims
    (scope_id, id, statement, status, source_version, source_digest, source_refs_json,
     valid_from, valid_until, invalidated_at, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(scope_id, id) DO UPDATE SET
      statement = excluded.statement, status = excluded.status, source_version = excluded.source_version,
      source_digest = excluded.source_digest, source_refs_json = excluded.source_refs_json,
      valid_from = excluded.valid_from, valid_until = excluded.valid_until,
      invalidated_at = excluded.invalidated_at, updated_at = excluded.updated_at`);

  return {
    readMemoryScope({ scopeId }: AnyRecord) {
      const receipts = (db.prepare('SELECT * FROM receipts WHERE scope = ?').all(scopeId) as AnyRecord[]).map(({ id, target }) => ({
        id, scopeId, status: 'trashed', targets: [{ table: 'claims', id: target }],
      }));
      return {
        scope: db.prepare('SELECT * FROM scopes WHERE id = ?').get(scopeId) as AnyRecord | undefined,
        sources: db.prepare('SELECT * FROM sources WHERE scope_id = ?').all(scopeId) as AnyRecord[],
        claims: db.prepare('SELECT * FROM claims WHERE scope_id = ?').all(scopeId) as AnyRecord[],
        receipts,
      };
    },
    lookupMemoryCommand({ scopeId, commandId }: AnyRecord) {
      const row = db.prepare('SELECT result FROM commands WHERE scope = ? AND id = ?').get(scopeId, commandId) as AnyRecord | undefined;
      return row && JSON.parse(row.result);
    },
    persistMemoryCommand({
      commandId, scopeId, command, desiredClaims = [], desiredSources = [],
    }: AnyRecord) {
      return write(command, 'persisted', () => {
        for (const source of desiredSources) {
          upsertSource.run(
            scopeId, source.id, source.content, source.sourceVersion, source.sourceDigest,
            source.validFrom ?? null, source.validUntil ?? null, source.invalidatedAt ?? null,
          );
        }
        for (const claim of desiredClaims) {
          upsertClaim.run(
            scopeId, claim.id, claim.statement, claim.status, claim.sourceVersion, claim.sourceDigest,
            JSON.stringify(claim.sources), claim.validFrom ?? null, claim.validUntil ?? null,
            claim.invalidatedAt ?? null, claim.createdAt, claim.updatedAt,
          );
        }
      });
    },
    trash({ command, scopeId, receiptId, claimId }: AnyRecord) {
      return write(command, 'trashed', () => {
        db.prepare('INSERT INTO receipts VALUES (?, ?, ?)').run(scopeId, receiptId, claimId);
      });
    },
  };
}

test('SQLite round trip preserves historical refs, scoped decisions, stale hints and retry receipts', async (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  seed(db);
  const connect = () => createMemoryPersistenceAdapter(sqlitePort(db) as any);
  const scope = { scopeId: 'a', now };
  const input = { ...scope, claimId: 'c' };
  const confirm: MemoryCommand = { ...input, kind: 'confirm', commandId: 'confirm-1' };
  const receipt: MemoryCommandReceipt = await connect().execute(confirm);
  const adapter = connect();
  assert.deepEqual(await adapter.execute(confirm), receipt);
  assert.equal((await adapter.searchMemory({ ...scope, query: 'tea' })).hits.length, 1);

  db.exec("UPDATE sources SET content = 'Water', source_digest = 'd2' WHERE scope_id = 'a' AND id = 's2'");
  db.exec('PRAGMA query_only = ON');
  const blockers = [{ code: 'source-digest-mismatch', sourceId: 's2' }];
  assert.deepEqual(await adapter.explainMemoryEligibility(input), { claimId: 'c', eligible: false, blockers });
  assert.deepEqual(await adapter.previewMemoryReconciliation(scope), [{ claimId: 'c', from: 'confirmed', to: 'needs_review', blockers }]);
  const stale = await adapter.searchMemory({ ...scope, query: 'tea' });
  assert.deepEqual(stale.hits, []);
  assert.deepEqual(stale.staleHints, [{ claimId: 'c', status: 'confirmed', blockers }]);
  assert.deepEqual((await connect().readScopedMemory(scope)).claims[0]!.sources, refs);
  db.exec('PRAGMA query_only = OFF');

  const edit: MemoryCommand = {
    ...input,
    now: '2026-09-15T00:00:01.000Z',
    kind: 'edit',
    commandId: 'edit',
    statement: 'Water',
    sourceVersion: 'v2',
    sourceDigest: 'claim-2',
    sources: [refs[0]!, { ...refs[1]!, sourceDigest: 'd2' }],
  };
  await assert.rejects(adapter.execute({ ...edit, sources: [refs[0]!, refs[0]!] } as MemoryCommand), { code: 'COMMAND_INVALID' });
  await adapter.execute(edit);
  assert.deepEqual((await adapter.searchMemory({ ...edit, query: 'water' })).hits, []);
  const refresh: MemoryCommand = { ...confirm, commandId: 'confirm-2', now: '2026-09-15T00:00:02.000Z' };
  await adapter.execute(refresh);
  assert.equal((await connect().searchMemory({ ...refresh, query: 'water' })).hits.length, 1);
  assert.deepEqual((await adapter.searchMemory({ ...refresh, query: 'tea' })).hits, []);
  await assert.rejects(adapter.execute(confirm), { code: 'COMMAND_NOT_APPLIED' });

  const hide: MemoryCommand = { ...input, now: '2026-09-15T00:00:03.000Z', kind: 'delete', receiptId: 'hide-c', commandId: 'delete' };
  assert.deepEqual(await adapter.execute(hide), await connect().execute(hide));
  assert.deepEqual((await adapter.explainMemoryEligibility(hide)).blockers, [{ code: 'claim-unavailable' }]);
  assert.deepEqual(await adapter.previewMemoryReconciliation(hide), []);
  assert.equal((await adapter.searchMemory({ ...hide, scopeId: 'b', query: 'canary' })).hits.length, 1);
  const commandRow = db.prepare('SELECT count(*) AS n FROM commands').get() as AnyRecord;
  assert.equal(commandRow.n, 4);
  const integrity = db.prepare('PRAGMA integrity_check').get() as AnyRecord;
  assert.equal(integrity.integrity_check, 'ok');
});

test('SQLite supports upsert_source, propose_claim and reconcile with idempotent receipts', async (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  seed(db);
  const connect = () => createMemoryPersistenceAdapter(sqlitePort(db) as any);
  const adapter = connect();
  const base = { scopeId: 'a', now };

  const strict: MemoryCommand = {
    ...base,
    kind: 'propose_claim',
    commandId: 'propose-strict',
    claimId: 'p1',
    statement: 'Tea proposal',
    sourceVersion: 'v1',
    sourceDigest: 'p1-digest',
    sources: refs,
  };
  const strictReceipt = await adapter.execute(strict);
  assert.deepEqual(await adapter.execute(strict), strictReceipt);
  assert.equal((db.prepare("SELECT status FROM claims WHERE scope_id = 'a' AND id = 'p1'").get() as AnyRecord).status, 'candidate');

  const grounded: MemoryCommand = {
    ...base,
    kind: 'propose_claim',
    commandId: 'propose-grounded',
    claimId: 'p2',
    statement: 'Grounded tea',
    sourceVersion: 'v1',
    sourceDigest: 'p2-digest',
    sources: refs,
    confirmationPolicy: 'grounded',
  };
  await adapter.execute(grounded);
  assert.equal((db.prepare("SELECT status FROM claims WHERE scope_id = 'a' AND id = 'p2'").get() as AnyRecord).status, 'confirmed');
  assert.equal((await connect().searchMemory({ ...base, query: 'grounded' })).hits[0]!.claimId, 'p2');

  const upsert: MemoryCommand = {
    ...base,
    kind: 'upsert_source',
    commandId: 'upsert-s2',
    source: { id: 's2', content: 'Coffee', sourceVersion: 'v2', sourceDigest: 'd2' },
  };
  const upsertReceipt = await adapter.execute(upsert);
  assert.deepEqual(await adapter.execute(upsert), upsertReceipt);
  const historical = (db.prepare("SELECT source_refs_json FROM claims WHERE scope_id = 'a' AND id = 'p2'").get() as AnyRecord).source_refs_json;
  assert.deepEqual(JSON.parse(historical), refs);
  const stale = await connect().searchMemory({ ...base, query: 'grounded' });
  assert.deepEqual(stale.hits, []);
  assert.deepEqual(stale.staleHints, [{
    claimId: 'p2',
    status: 'confirmed',
    blockers: [
      { code: 'source-version-mismatch', sourceId: 's2' },
      { code: 'source-digest-mismatch', sourceId: 's2' },
    ],
  }]);

  // Grounded proposals cannot bypass the live gate after drift, and failed attempts leave no receipt.
  const commandsBefore = (db.prepare('SELECT count(*) AS n FROM commands').get() as AnyRecord).n;
  const blocked: MemoryCommand = {
    ...base,
    kind: 'propose_claim',
    commandId: 'propose-blocked',
    claimId: 'p3',
    statement: 'Blocked tea',
    sourceVersion: 'v1',
    sourceDigest: 'p3-digest',
    sources: refs,
    confirmationPolicy: 'grounded',
  };
  await assert.rejects(adapter.execute(blocked), /Grounded/);
  assert.equal((db.prepare('SELECT count(*) AS n FROM commands').get() as AnyRecord).n, commandsBefore);

  const reconcile: MemoryCommand = { ...base, kind: 'reconcile', commandId: 'reconcile-1' };
  const reconcileReceipt = await adapter.execute(reconcile);
  assert.deepEqual(await adapter.execute(reconcile), reconcileReceipt);
  const rows = db.prepare("SELECT id, status, invalidated_at, source_refs_json FROM claims WHERE scope_id = 'a' ORDER BY id").all() as AnyRecord[];
  assert.deepEqual(rows.map((row) => [row.id, row.status, row.invalidated_at]), [
    ['c', 'needs_review', now],
    ['p1', 'needs_review', now],
    ['p2', 'needs_review', now],
  ]);
  for (const row of rows) assert.deepEqual(JSON.parse(row.source_refs_json), refs);
  assert.deepEqual(await adapter.searchMemory({ ...base, query: 'tea' }), {
    hits: [],
    staleHints: ['c', 'p1', 'p2'].map((claimId) => ({
      claimId,
      status: 'needs_review',
      blockers: [
        { code: 'claim-not-confirmed' },
        { code: 'claim-invalidated' },
        { code: 'source-version-mismatch', sourceId: 's2' },
        { code: 'source-digest-mismatch', sourceId: 's2' },
      ],
    })),
  });
  const integrity = db.prepare('PRAGMA integrity_check').get() as AnyRecord;
  assert.equal(integrity.integrity_check, 'ok');
});

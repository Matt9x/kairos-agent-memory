import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, readdirSync, rmdirSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteMemoryStore } from '../src/storage/sqliteStore.js';
import { HybridRetriever } from '../src/storage/retrieverPort.js';
import { createMemoryPersistenceAdapter } from '../src/core/persistenceAdapter.js';
import type { MemoryCommand, MemoryCommandReceipt } from '../src/core/types.js';

const now = '2026-09-15T00:00:00.000Z';

function cleanupDir(dir: string): void {
  try {
    for (const file of readdirSync(dir)) {
      try { unlinkSync(join(dir, file)); } catch { /* best effort */ }
    }
    rmdirSync(dir);
  } catch {
    // best effort test cleanup
  }
}

test('disk-backed store persists historical refs, receipts, FTS5 and reconciliation across reopen', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'kairos-m2-store-'));
  const dbPath = join(dir, 'kairos.sqlite');

  let store: SqliteMemoryStore | undefined;
  let reopened: SqliteMemoryStore | undefined;
  t.after(() => {
    try { reopened?.close(); } catch { /* already closed */ }
    try { store?.close(); } catch { /* already closed */ }
    cleanupDir(dir);
  });
  store = new SqliteMemoryStore(dbPath);
  const pragmaValue = (database: SqliteMemoryStore, pragma: string): unknown =>
    Object.values(database.db.prepare(`PRAGMA ${pragma}`).get() ?? {})[0];
  assert.equal(pragmaValue(store, 'journal_mode'), 'wal');
  assert.equal(Number(pragmaValue(store, 'foreign_keys')), 1);
  assert.equal(Number(pragmaValue(store, 'busy_timeout')), 5000);
  assert.equal(store.getSchemaVersion(), 5);
  const migrations = store.db.prepare('SELECT version, name FROM schema_migrations ORDER BY version').all() as Array<{ version: number; name: string }>;
  assert.deepEqual(migrations.map((row) => row.version), [1, 2, 3, 4, 5]);

  store.db.prepare('INSERT INTO scopes (id, state) VALUES (?, ?)').run('a', 'active');
  const adapter = createMemoryPersistenceAdapter(store);
  const execute = (command: MemoryCommand): Promise<MemoryCommandReceipt> => adapter.execute(command);

  const refs = [
    { sourceId: 's1', sourceVersion: 'v1', sourceDigest: 'd1' },
    { sourceId: 's2', sourceVersion: 'v1', sourceDigest: 'd2' },
  ];
  await execute({
    kind: 'upsert_source', scopeId: 'a', now, commandId: 'up-s1',
    source: { id: 's1', content: 'Tea source for morning', sourceVersion: 'v1', sourceDigest: 'd1' },
  });
  await execute({
    kind: 'upsert_source', scopeId: 'a', now, commandId: 'up-s2',
    source: { id: 's2', content: 'Water source for afternoon', sourceVersion: 'v1', sourceDigest: 'd2' },
  });

  const confirmC1 = await execute({
    kind: 'propose_claim', scopeId: 'a', now, commandId: 'propose-c1', claimId: 'c1',
    statement: 'Tea is preferred', sourceVersion: 'v1', sourceDigest: 'c1-d', sources: refs,
  });
  const confirmC1Command: MemoryCommand = { kind: 'confirm', scopeId: 'a', now, commandId: 'confirm-c1', claimId: 'c1' };
  const confirmC1Receipt = await execute(confirmC1Command);
  assert.equal(confirmC1.status, 'persisted');

  await execute({
    kind: 'propose_claim', scopeId: 'a', now, commandId: 'propose-c3', claimId: 'c3',
    statement: 'Tea fresh and healthy', sourceVersion: 'v1', sourceDigest: 'c3-d',
    sources: [refs[0]!],
  });
  await execute({ kind: 'confirm', scopeId: 'a', now, commandId: 'confirm-c3', claimId: 'c3' });

  await execute({
    kind: 'propose_claim', scopeId: 'a', now, commandId: 'propose-c2', claimId: 'c2',
    statement: 'Tea extra to delete', sourceVersion: 'v1', sourceDigest: 'c2-d',
    sources: [refs[0]!],
  });
  await execute({ kind: 'confirm', scopeId: 'a', now, commandId: 'confirm-c2', claimId: 'c2' });
  const deleteC2: MemoryCommand = {
    kind: 'delete', scopeId: 'a', now, commandId: 'delete-c2', claimId: 'c2', receiptId: 'receipt-delete-c2',
  };
  const deleteC2Receipt = await execute(deleteC2);
  assert.equal(deleteC2Receipt.status, 'trashed');

  // Source drift: s2 moves to v2/d2b, leaving c1's persisted historical refs untouched.
  await execute({
    kind: 'upsert_source', scopeId: 'a', now, commandId: 'up-s2-v2',
    source: { id: 's2', content: 'Coffee source for afternoon', sourceVersion: 'v2', sourceDigest: 'd2b' },
  });

  const retrieverBefore = new HybridRetriever({ store, flags: { retrievalMode: 'fts5', gateMode: 'fail-closed-with-hints' } });
  const beforeReconcile = await retrieverBefore.search({ scopeId: 'a', now, query: 'Tea' });
  assert.deepEqual(beforeReconcile.hits.map((hit) => hit.claimId), ['c3']);
  assert.deepEqual(beforeReconcile.staleHints, [{
    claimId: 'c1',
    status: 'confirmed',
    blockers: [
      { code: 'source-version-mismatch', sourceId: 's2' },
      { code: 'source-digest-mismatch', sourceId: 's2' },
    ],
  }]);

  // Source content changes are reflected in the derived FTS index in the same write transaction.
  const coffee = await retrieverBefore.search({ scopeId: 'a', now, query: 'Coffee' });
  assert.deepEqual(coffee.hits, []);
  assert.deepEqual(coffee.staleHints, [{
    claimId: 'c1',
    status: 'confirmed',
    blockers: [
      { code: 'source-version-mismatch', sourceId: 's2' },
      { code: 'source-digest-mismatch', sourceId: 's2' },
    ],
  }]);

  const reconcileCommand: MemoryCommand = { kind: 'reconcile', scopeId: 'a', now, commandId: 'reconcile-1' };
  const reconcileReceipt = await execute(reconcileCommand);
  const afterReconcile = await retrieverBefore.search({ scopeId: 'a', now, query: 'Tea' });
  assert.deepEqual(afterReconcile.hits.map((hit) => hit.claimId), ['c3']);
  assert.equal(afterReconcile.staleHints[0]!.claimId, 'c1');
  assert.equal(afterReconcile.staleHints[0]!.status, 'needs_review');

  store.close();

  // Reopen the same on-disk database in a fresh store/adapter.
  reopened = new SqliteMemoryStore(dbPath);
  assert.equal(pragmaValue(reopened, 'journal_mode'), 'wal');
  assert.equal(Number(pragmaValue(reopened, 'foreign_keys')), 1);
  assert.equal(Number(pragmaValue(reopened, 'busy_timeout')), 5000);
  assert.equal(reopened.getSchemaVersion(), 5);
  const adapter2 = createMemoryPersistenceAdapter(reopened);

  const snapshot = await adapter2.readScopedMemory({ scopeId: 'a', now });
  assert.deepEqual(snapshot.claims.map((claim) => claim.id), ['c1', 'c3']);
  const c1 = snapshot.claims.find((claim) => claim.id === 'c1')!;
  assert.equal(c1.status, 'needs_review');
  assert.equal(c1.invalidatedAt, now);
  assert.deepEqual(c1.sources, refs);
  assert.equal(snapshot.sources.find((source) => source.id === 's2')!.sourceVersion, 'v2');
  assert.equal(snapshot.sources.find((source) => source.id === 's2')!.sourceDigest, 'd2b');

  // Deletion receipt preserved: c2 stays hidden and diagnostics treat it as unavailable.
  assert.equal(snapshot.claims.some((claim) => claim.id === 'c2'), false);
  assert.deepEqual(
    await adapter2.explainMemoryEligibility({ scopeId: 'a', now, claimId: 'c2' }),
    { claimId: 'c2', eligible: false, blockers: [{ code: 'claim-unavailable' }] },
  );

  // Command receipts persisted: lookups and idempotent retries do not write again.
  assert.deepEqual(
    reopened.lookupMemoryCommand({ scopeId: 'a', commandId: 'confirm-c1' }),
    confirmC1Receipt,
  );
  assert.deepEqual(await adapter2.execute(reconcileCommand), reconcileReceipt);
  assert.deepEqual(await adapter2.execute(deleteC2), deleteC2Receipt);
  const commandsAfterRetry = reopened.db.prepare('SELECT count(*) AS n FROM commands').get() as { n: number };
  assert.equal(commandsAfterRetry.n, 11);
  const c1AfterRetry = await adapter2.readScopedMemory({ scopeId: 'a', now });
  assert.equal(c1AfterRetry.claims.find((claim) => claim.id === 'c1')!.status, 'needs_review');

  // FTS5 index itself persists across restart: no rebuild was needed for these results.
  const retrieverAfter = new HybridRetriever({ store: reopened, flags: { retrievalMode: 'fts5', gateMode: 'fail-closed-with-hints' } });
  const afterReopen = await retrieverAfter.search({ scopeId: 'a', now, query: 'Tea' });
  assert.deepEqual(afterReopen.hits.map((hit) => hit.claimId), ['c3']);
  assert.deepEqual(afterReopen.staleHints, [{
    claimId: 'c1',
    status: 'needs_review',
    blockers: [
      { code: 'claim-not-confirmed' },
      { code: 'claim-invalidated' },
      { code: 'source-version-mismatch', sourceId: 's2' },
      { code: 'source-digest-mismatch', sourceId: 's2' },
    ],
  }]);

  // Explicit rebuild recovers a tampered/empty derived index from canonical rows.
  reopened.db.exec('DELETE FROM claims_fts');
  assert.deepEqual((await retrieverAfter.search({ scopeId: 'a', now, query: 'Tea' })).hits, []);
  reopened.rebuildSearchIndex('a');
  const rebuilt = await retrieverAfter.search({ scopeId: 'a', now, query: 'Tea' });
  assert.deepEqual(rebuilt.hits.map((hit) => hit.claimId), ['c3']);
  assert.equal(rebuilt.staleHints[0]!.claimId, 'c1');
});

test('FTS5 tokenizer supports code identifiers, two-character Chinese and BM25 relevance order', () => {
  const store = new SqliteMemoryStore(':memory:');
  try {
    store.db.prepare('INSERT INTO scopes (id, state) VALUES (?, ?)').run('z', 'active');
    store.db.prepare(`
      INSERT INTO sources (scope_id, id, content, source_version, source_digest, valid_from, valid_until, invalidated_at)
      VALUES ('z', 'sz', 'shared baseline', 'v1', 'dz', NULL, NULL, NULL)
    `).run();
    const refs = JSON.stringify([{ sourceId: 'sz', sourceVersion: 'v1', sourceDigest: 'dz' }]);
    const insertClaim = store.db.prepare(`
      INSERT INTO claims (scope_id, id, statement, status, source_version, source_digest, source_refs_json,
                          valid_from, valid_until, invalidated_at, created_at, updated_at)
      VALUES ('z', ?, ?, 'confirmed', 'v1', ?, ?, NULL, NULL, NULL, ?, ?)
    `);
    const rows: Array<[string, string]> = [
      ['a-long', 'alpha filler filler filler filler filler'],
      ['m-short', 'alpha'],
      ['z-mid', 'alpha filler filler'],
      ['code-one', 'verifyToken auth_middleware src/auth.ts'],
      ['cn', '周末一起散步喝茶'],
    ];
    for (const [id, statement] of rows) insertClaim.run(id, statement, `d-${id}`, refs, now, now);
    store.rebuildSearchIndex('z');

    const search = (query: string) => store.searchMemory({ scopeId: 'z', now, query, limit: 10 }).hits.map((hit) => hit.claimId);
    assert.deepEqual(search('alpha'), ['m-short', 'z-mid', 'a-long']); // BM25, not claimId order
    for (const query of ['verifyToken', 'auth_middleware', 'src/auth.ts', 'src/auth']) {
      assert.deepEqual(search(query), ['code-one'], query);
    }
    for (const query of ['喝茶', '散步', '茶', '周末']) {
      assert.deepEqual(search(query), ['cn'], query);
    }
    assert.deepEqual(search('alpha filler').sort(), ['a-long', 'z-mid']);
    assert.deepEqual(search('no-such-token'), []);
  } finally {
    store.close();
  }
});

test('FTS5 candidate backfill finds eligible memory behind blocked higher-ranked rows', () => {
  const store = new SqliteMemoryStore(':memory:');
  try {
    store.db.prepare('INSERT INTO scopes (id, state) VALUES (?, ?)').run('s', 'active');
    store.db.prepare(`
      INSERT INTO sources (scope_id, id, content, source_version, source_digest, valid_from, valid_until, invalidated_at)
      VALUES ('s', 'src', 'shared baseline', 'v1', 'ds', NULL, NULL, NULL)
    `).run();
    const refs = JSON.stringify([{ sourceId: 'src', sourceVersion: 'v1', sourceDigest: 'ds' }]);
    const insert = store.db.prepare(`
      INSERT INTO claims (scope_id, id, statement, status, source_version, source_digest, source_refs_json,
                          valid_from, valid_until, invalidated_at, created_at, updated_at)
      VALUES ('s', ?, ?, ?, 'v1', ?, ?, NULL, NULL, NULL, ?, ?)
    `);
    // 80 candidate claims (never retrievable) outrank and outnumber the initial window.
    for (let i = 0; i < 80; i += 1) {
      insert.run(`candidate-${String(i).padStart(2, '0')}`, 'needle '.repeat(8).trim(), 'candidate', `dc-${i}`, refs, now, now);
    }
    // The sole confirmed memory is much longer / lower BM25 relevance for the same token.
    insert.run(
      'eligible',
      'needle alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron pi rho sigma tau',
      'confirmed', 'de', refs, now, now,
    );
    store.rebuildSearchIndex('s');

    const result = store.searchMemory({ scopeId: 's', now, query: 'needle', limit: 1 });
    assert.deepEqual(result.hits.map((hit) => hit.claimId), ['eligible'], 'eligible hit must not be starved by blocked FTS5 rows');
    assert.deepEqual(result.staleHints, []);
  } finally {
    store.close();
  }
});

test('multi-target deletion receipt validates sibling targets in candidate-local projection', () => {
  const store = new SqliteMemoryStore(':memory:');
  try {
    store.db.prepare('INSERT INTO scopes (id, state) VALUES (?, ?)').run('z', 'active');
    store.db.prepare(`
      INSERT INTO sources (scope_id, id, content, source_version, source_digest, valid_from, valid_until, invalidated_at)
      VALUES ('z', 's1', 'alpha shared', 'v1', 'd1', NULL, NULL, NULL)
    `).run();
    const refs = JSON.stringify([{ sourceId: 's1', sourceVersion: 'v1', sourceDigest: 'd1' }]);
    const insertClaim = store.db.prepare(`
      INSERT INTO claims (scope_id, id, statement, status, source_version, source_digest, source_refs_json,
                          valid_from, valid_until, invalidated_at, created_at, updated_at)
      VALUES ('z', ?, ?, 'confirmed', 'v1', ?, ?, NULL, NULL, NULL, ?, ?)
    `);
    insertClaim.run('c1', 'alpha one', 'dc1', refs, now, now);
    insertClaim.run('c2', 'alpha two', 'dc2', refs, now, now);
    store.db.prepare('INSERT INTO receipts (scope_id, id, status, targets_json) VALUES (?, ?, ?, ?)').run(
      'z',
      'delete-multi',
      'deleting',
      JSON.stringify([
        { table: 'sources', id: 's1' },
        { table: 'claims', id: 'c1' },
        { table: 'claims', id: 'c2' },
      ]),
    );
    store.rebuildSearchIndex('z');

    const snapshot = store.readLocalSnapshot('z', ['c1']);
    assert.deepEqual(snapshot.claims, []);
    assert.deepEqual(snapshot.sources, []);

    const gated = store.gateCandidates('z', ['c1'], { now, query: 'alpha', limit: 10 });
    assert.deepEqual(gated.hits, []);
    assert.deepEqual(gated.staleHints, []);

    // A receipt target that is genuinely missing still fails closed.
    store.db.prepare('DELETE FROM claims WHERE scope_id = ? AND id = ?').run('z', 'c2');
    assert.throws(() => store.readLocalSnapshot('z', ['c1']), /CANONICAL_PROJECTION_INVALID/);
  } finally {
    store.close();
  }
});

test('applySourceSync rejects empty source content and updates derived FTS incrementally', () => {
  const store = new SqliteMemoryStore(':memory:');
  try {
    store.db.prepare('INSERT INTO scopes (id, state) VALUES (?, ?)').run('y', 'active');
    store.db.prepare(`
      INSERT INTO sources (scope_id, id, content, source_version, source_digest, valid_from, valid_until, invalidated_at)
      VALUES ('y', 's1', 'oldtoken source', 'v1', 'd1', NULL, NULL, NULL)
    `).run();
    const refs = JSON.stringify([{ sourceId: 's1', sourceVersion: 'v1', sourceDigest: 'd1' }]);
    store.db.prepare(`
      INSERT INTO claims (scope_id, id, statement, status, source_version, source_digest, source_refs_json,
                          valid_from, valid_until, invalidated_at, created_at, updated_at)
      VALUES ('y', 'c1', 'alpha statement', 'confirmed', 'v1', 'dc1', ?, NULL, NULL, NULL, ?, ?)
    `).run(refs, now, now);
    store.rebuildSearchIndex('y');

    store.applySourceSync(
      'y',
      [{ id: 's1', content: 'newtoken source', sourceVersion: 'v2', sourceDigest: 'd2' }],
      [],
      now,
    );
    const state = store.db.prepare('SELECT canonical_rev, indexed_rev FROM search_index_state WHERE scope_id = ?').get('y') as
      { canonical_rev: number; indexed_rev: number };
    assert.equal(state.canonical_rev, state.indexed_rev, 'source sync must leave the derived FTS index fresh');

    const stale = store.searchMemory({ scopeId: 'y', now, query: 'newtoken', limit: 10 });
    assert.deepEqual(stale.hits, []);
    assert.deepEqual(stale.staleHints.map((hint) => hint.claimId), ['c1'], 'updated source tokens must be indexed incrementally');

    const before = store.db.prepare('SELECT content FROM sources WHERE scope_id = ? AND id = ?').get('y', 's1') as { content: string };
    assert.throws(
      () => store.applySourceSync(
        'y',
        [{ id: 's1', content: '   ', sourceVersion: 'v3', sourceDigest: 'd3' }],
        [],
        now,
      ),
      /Invalid source sync entry/,
    );
    const after = store.db.prepare('SELECT content FROM sources WHERE scope_id = ? AND id = ?').get('y', 's1') as { content: string };
    assert.equal(after.content, before.content, 'rejected sync must not mutate sources');
  } finally {
    store.close();
  }
});

test('incremental reindex does not mask an already-dirty derived FTS index', async () => {
  const store = new SqliteMemoryStore(':memory:');
  try {
    const setupScope = (scopeId: string): void => {
      store.db.prepare('INSERT INTO scopes (id, state) VALUES (?, ?)').run(scopeId, 'active');
      const insertSource = store.db.prepare(`
        INSERT INTO sources (scope_id, id, content, source_version, source_digest, valid_from, valid_until, invalidated_at)
        VALUES (?, ?, ?, 'v1', ?, NULL, NULL, NULL)
      `);
      insertSource.run(scopeId, 's1', 'source one baseline', 'd1');
      insertSource.run(scopeId, 's2', 'source two baseline', 'd2');
      const refs = JSON.stringify([{ sourceId: 's1', sourceVersion: 'v1', sourceDigest: 'd1' }]);
      const insertClaim = store.db.prepare(`
        INSERT INTO claims (scope_id, id, statement, status, source_version, source_digest, source_refs_json,
                            valid_from, valid_until, invalidated_at, created_at, updated_at)
        VALUES (?, ?, ?, 'confirmed', 'v1', ?, ?, NULL, NULL, NULL, ?, ?)
      `);
      insertClaim.run(scopeId, 'c1', 'base statement one', 'dc1', refs, now, now);
      insertClaim.run(scopeId, 'c2', 'base statement two', 'dc2', refs, now, now);
      store.rebuildSearchIndex(scopeId);
    };
    const indexState = (scopeId: string): { canonical_rev: number; indexed_rev: number } =>
      store.db.prepare('SELECT canonical_rev, indexed_rev FROM search_index_state WHERE scope_id = ?').get(scopeId) as
        { canonical_rev: number; indexed_rev: number };

    // 1) applySourceSync on a scope with a pre-existing externally-dirty claim.
    setupScope('d1');
    store.db.prepare("UPDATE claims SET statement = 'dirtyneedle one externally edited' WHERE scope_id = 'd1' AND id = 'c2'").run();
    assert.ok(indexState('d1').canonical_rev > indexState('d1').indexed_rev, 'external claim edit must make the FTS index stale');
    store.applySourceSync(
      'd1',
      [{ id: 's2', content: 'source two changed', sourceVersion: 'v2', sourceDigest: 'd2b' }],
      [],
      now,
    );
    assert.ok(indexState('d1').canonical_rev > indexState('d1').indexed_rev, 'incremental source sync must not mark unrelated dirty FTS rows fresh');
    const afterSourceSync = store.searchMemory({ scopeId: 'd1', now, query: 'dirtyneedle', limit: 10 });
    assert.ok(afterSourceSync.hits.some((hit) => hit.claimId === 'c2'), 'next search must rebuild FTS and see the external edit');
    assert.equal(indexState('d1').canonical_rev, indexState('d1').indexed_rev);

    // 2) persistMemoryCommand on a scope with a pre-existing externally-dirty claim.
    setupScope('d2');
    store.db.prepare("UPDATE claims SET statement = 'dirtyneedle two externally edited' WHERE scope_id = 'd2' AND id = 'c2'").run();
    assert.ok(indexState('d2').canonical_rev > indexState('d2').indexed_rev);
    const adapter = createMemoryPersistenceAdapter(store);
    await adapter.execute({
      kind: 'upsert_source',
      scopeId: 'd2',
      now,
      commandId: 'up-s2-d2',
      source: { id: 's2', content: 'source two changed again', sourceVersion: 'v2', sourceDigest: 'd2c' },
    });
    assert.ok(indexState('d2').canonical_rev > indexState('d2').indexed_rev, 'persistMemoryCommand must not mark unrelated dirty FTS rows fresh');
    const afterCommand = store.searchMemory({ scopeId: 'd2', now, query: 'dirtyneedle', limit: 10 });
    assert.ok(afterCommand.hits.some((hit) => hit.claimId === 'c2'), 'next search must rebuild FTS and see the external edit');
    assert.equal(indexState('d2').canonical_rev, indexState('d2').indexed_rev);
  } finally {
    store.close();
  }
});

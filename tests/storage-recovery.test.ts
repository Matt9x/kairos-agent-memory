import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryPersistenceAdapter } from '../src/core/persistenceAdapter.js';
import type { MemoryCommand } from '../src/core/types.js';
import { SqliteMemoryStore } from '../src/storage/sqliteStore.js';

const now = '2026-12-29T00:00:00.000Z';
const source = { id: 'source', content: 'original text', sourceVersion: 'v1', sourceDigest: null };
const shared = { scopeId: 'a', now };
const proposal: MemoryCommand = {
  ...shared, kind: 'propose_claim', commandId: 'create', claimId: 'same',
  statement: 'original memory', sourceVersion: 'v1', sourceDigest: null,
  sources: [{ sourceId: source.id, sourceVersion: 'v1', sourceDigest: null }],
  confirmationPolicy: 'grounded',
};
const deletion: MemoryCommand = {
  ...shared, kind: 'delete', commandId: 'delete', claimId: 'same', receiptId: 'tombstone',
};

async function seed(store: SqliteMemoryStore): Promise<void> {
  const adapter = createMemoryPersistenceAdapter(store);
  for (const scopeId of ['a', 'b']) {
    store.ensureScope(scopeId);
    await adapter.execute({ scopeId, now, kind: 'upsert_source', commandId: 'source', source });
    await adapter.execute({ ...proposal, scopeId });
  }
}

for (const status of ['deleting', 'trashed', 'purged']) {
  test(`claim id reuse cannot overwrite a ${status} target or leave a failed command receipt`, async (t) => {
    const store = new SqliteMemoryStore();
    t.after(() => store.close());
    await seed(store);
    const adapter = createMemoryPersistenceAdapter(store);
    await adapter.execute(deletion);
    // The public delete creates 'trashed'. Also cover the other two valid host lifecycle states.
    store.db.prepare('UPDATE receipts SET status = ? WHERE scope_id = ?').run(status, 'a');
    if (status === 'purged') store.db.exec("DELETE FROM claims WHERE scope_id = 'a'");
    const before = store.readMemoryScope(shared);
    assert.deepEqual((await adapter.readScopedMemory(shared)).claims, []);
    const commandId = 'reuse';
    await assert.rejects(adapter.execute({ ...proposal, commandId, statement: 'replacement' }), {
      code: 'COMMAND_NOT_APPLIED',
    });
    assert.deepEqual(store.readMemoryScope(shared), before);
    assert.equal(store.lookupMemoryCommand({ scopeId: 'a', commandId }), undefined);
    store.rebuildSearchIndex();
    assert.deepEqual(store.searchMemory({ ...shared, query: 'memory' }), { hits: [], staleHints: [] });
    assert.deepEqual((await adapter.readScopedMemory(shared)).claims, []);
    assert.deepEqual(store.searchMemory({ scopeId: 'b', now, query: 'memory' }).hits.map(hit => hit.claimId), ['same']);
  });

  test(`source update and sync cannot overwrite a ${status} target, including in a batch`, async (t) => {
    const store = new SqliteMemoryStore();
    t.after(() => store.close());
    await seed(store);
    const adapter = createMemoryPersistenceAdapter(store);
    store.db.prepare('INSERT INTO receipts VALUES (?, ?, ?, ?)').run(
      'a', 'hide-source', status, JSON.stringify([{ table: 'sources', id: source.id }]),
    );
    if (status === 'purged') store.db.exec("DELETE FROM sources WHERE scope_id = 'a'");
    const before = store.readMemoryScope(shared);
    const replacement = { ...source, content: 'replacement', sourceVersion: 'v2' };
    const commandId = 'reuse';
    await assert.rejects(adapter.execute({ ...shared, kind: 'upsert_source', commandId, source: replacement }), {
      code: 'COMMAND_NOT_APPLIED',
    });
    assert.equal(store.lookupMemoryCommand({ scopeId: 'a', commandId }), undefined);
    assert.throws(() => store.applySourceSync('a', [{ ...source, id: 'extra' }, replacement], [], now), {
      code: 'COMMAND_NOT_APPLIED',
    });
    assert.deepEqual(store.readMemoryScope(shared), before);
    assert.deepEqual((await adapter.readScopedMemory(shared)).sources, []);
    store.applySourceSync('b', [replacement], [], now);
    assert.equal((await adapter.readScopedMemory({ ...shared, scopeId: 'b' })).sources[0]!.content, 'replacement');
  });
}

test('a restored receipt does not block a normal source update or later deletion', async (t) => {
  const store = new SqliteMemoryStore();
  t.after(() => store.close());
  await seed(store);
  store.db.prepare('INSERT INTO receipts VALUES (?, ?, ?, ?)').run(
    'a', 'old', 'restored',
    JSON.stringify([{ table: 'sources', id: source.id }, { table: 'claims', id: 'same' }]),
  );
  store.applySourceSync('a', [{ ...source, content: 'new', sourceVersion: 'v2' }], [], now);
  const adapter = createMemoryPersistenceAdapter(store);
  assert.equal((await adapter.readScopedMemory(shared)).sources[0]!.content, 'new');
  assert.equal((await adapter.execute(deletion)).status, 'trashed');
});

test('scope initialization and sync cannot silently recreate a purged scope', (t) => {
  const store = new SqliteMemoryStore();
  t.after(() => store.close());
  store.db.prepare('INSERT INTO receipts VALUES (?, ?, ?, ?)').run(
    'a', 'gone', 'purged', JSON.stringify([{ table: 'scopes', id: 'a' }]),
  );
  assert.throws(() => store.ensureScope('a'), { code: 'SCOPE_HIDDEN' });
  assert.throws(() => store.applySourceSync('a', [source], [], now), { code: 'SCOPE_HIDDEN' });
  assert.equal(store.readMemoryScope(shared).scope, null);
});

test('competing creates and deletes cannot both reserve the same target', async (t) => {
  const store = new SqliteMemoryStore();
  t.after(() => store.close());
  store.applySourceSync('a', [source], [], now);
  const adapter = createMemoryPersistenceAdapter(store);
  // Both commands can read the pre-write snapshot before either enters the native transaction.
  const created = await Promise.allSettled(['first', 'second'].map(commandId =>
    adapter.execute({ ...proposal, commandId, statement: commandId })));
  assert.deepEqual(created.map(r => r.status), ['fulfilled', 'rejected']);
  assert.equal(store.lookupMemoryCommand({ ...shared, commandId: 'second' }), undefined);
  assert.equal((await adapter.readScopedMemory(shared)).claims[0]!.statement, 'first');
  const deleted = await Promise.allSettled(['one', 'two'].map(commandId =>
    adapter.execute({ ...deletion, commandId, receiptId: commandId })));
  assert.deepEqual(deleted.map(r => r.status), ['fulfilled', 'rejected']);
  assert.equal(store.lookupMemoryCommand({ ...shared, commandId: 'two' }), undefined);
  assert.equal(store.readMemoryScope(shared).receipts.length, 1);
  assert.deepEqual((await adapter.readScopedMemory(shared)).claims, []);
});

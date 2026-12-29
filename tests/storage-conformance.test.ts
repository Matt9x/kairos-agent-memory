import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmdirSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { runStorageConformance, StorageConformanceError } from '../src/storage/conformance.js';
import { SqliteMemoryStore } from '../src/storage/sqliteStore.js';
import { jsonReferencePort } from './fixtures/storage-reference.js';

const scopes = ['kairos-conformance-a', 'kairos-conformance-b'] as const;
const expected = {
  suite: 'kairos-storage-v2',
  checks: [
    'empty-scopes', 'strict-and-grounded', 'scope-and-receipt-isolation',
    'historical-refs-and-redacted-drift', 'reconcile-edit-and-confirm', 'supersede-and-archive',
    'delete-rebuild-and-retry', 'deleted-id-reservation',
  ],
  committedCommands: 14,
  idempotentRetries: 14,
};
const failsAt = (check: string) => (error: unknown): boolean =>
  error instanceof StorageConformanceError && error.check === check;

function sqlite(): SqliteMemoryStore {
  const store = new SqliteMemoryStore();
  for (const id of scopes) store.ensureScope(id);
  return store;
}

test('conformance runs against native SQLite, checks every write and refuses a nonempty rerun', async (t) => {
  const store = sqlite();
  t.after(() => store.close());
  assert.deepEqual(await runStorageConformance(store), expected);
  const totalChanges = () => store.db.prepare('SELECT total_changes() AS n').get()!.n;
  const total = totalChanges();
  await assert.rejects(runStorageConformance(store), failsAt('empty-scopes'));
  assert.equal(totalChanges(), total);
  assert.equal(store.db.prepare('SELECT count(*) AS n FROM commands').get()!.n, 14);
});

test('the same conformance suite passes an independent async JSON file fixture', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'kairos-port-'));
  t.after(() => {
    for (const name of readdirSync(dir)) unlinkSync(join(dir, name));
    rmdirSync(dir);
  });
  const ids: [string, string] = ['left', 'right'];
  const port = await jsonReferencePort(join(dir, 'fixture.json'), ids);
  const run = runStorageConformance(port, { scopeIds: ids });
  ids[1] = 'not-the-preflight-scope';
  assert.deepEqual(await run, expected);
});

test('preflight rejects absent, repeated, inactive or occupied scopes before writing', async (t) => {
  const store = sqlite();
  t.after(() => store.close());
  const [a, b] = scopes;
  store.ensureScope('a');
  store.ensureScope('b');
  await assert.rejects(runStorageConformance(store, {
    scopeIds: 'ab' as unknown as [string, string],
  }), failsAt('empty-scopes'));
  for (const scopeIds of [[a, a], [a, 'missing']] as const) {
    await assert.rejects(runStorageConformance(store, { scopeIds }), failsAt('empty-scopes'));
  }
  store.db.prepare("UPDATE scopes SET state = 'archived' WHERE id = ?").run(b);
  await assert.rejects(runStorageConformance(store), failsAt('empty-scopes'));
  store.db.prepare("UPDATE scopes SET state = 'active' WHERE id = ?").run(b);
  store.db.prepare("INSERT INTO commands VALUES (?, 'conformance-delete', '{}')").run(b);
  await assert.rejects(runStorageConformance(store), failsAt('empty-scopes'));
  assert.equal(store.db.prepare('SELECT count(*) AS n FROM sources').get()!.n, 0);
  assert.equal(store.db.prepare('SELECT count(*) AS n FROM commands').get()!.n, 1);
});

test('a broken retry lookup is detected even when native writes are idempotent', async (t) => {
  const store = sqlite();
  t.after(() => store.close());
  await assert.rejects(runStorageConformance({
    readMemoryScope: request => store.readMemoryScope(request),
    lookupMemoryCommand: () => undefined,
    persistMemoryCommand: request => store.persistMemoryCommand(request),
    trash: request => store.trash(request),
  }), failsAt('strict-and-grounded'));
});

test('a port silently rewriting history fails the drift check', async (t) => {
  const store = sqlite();
  t.after(() => store.close());
  const persist = store.persistMemoryCommand.bind(store);
  store.persistMemoryCommand = request => {
    const result = persist(request);
    if (request.command.kind === 'upsert_source' && request.command.source.sourceVersion === 'd2') {
      store.db.prepare("UPDATE claims SET source_refs_json = replace(source_refs_json, 'd1', 'd2') WHERE scope_id = ?")
        .run(request.scopeId);
    }
    return result;
  };
  await assert.rejects(runStorageConformance(store), failsAt('historical-refs-and-redacted-drift'));
});

test('reporting rejection after overwriting a deleted row still fails conformance', async (t) => {
  const store = sqlite();
  t.after(() => store.close());
  const persist = store.persistMemoryCommand.bind(store);
  store.persistMemoryCommand = request => {
    if (request.commandId === 'conformance-reuse') {
      store.db.prepare("UPDATE claims SET statement = 'overwritten' WHERE scope_id = ? AND id = 'next'")
        .run(request.scopeId);
      throw new Error('Failure after mutation');
    }
    return persist(request);
  };
  await assert.rejects(runStorageConformance(store), failsAt('deleted-id-reservation'));
});

test('backend errors do not copy their payload into a conformance failure', async (t) => {
  const store = sqlite();
  t.after(() => store.close());
  store.readMemoryScope = () => { throw new Error('synthetic payload'); };
  await assert.rejects(runStorageConformance(store), error => {
    assert.ok(error instanceof StorageConformanceError);
    assert.equal(error.check, 'empty-scopes');
    assert.doesNotMatch(String(error.stack) + JSON.stringify(error), /synthetic payload/);
    return true;
  });
});

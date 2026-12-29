import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmdirSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { createMemoryPersistenceAdapter } from '../src/core/persistenceAdapter.js';
import type { MemoryCommand } from '../src/core/types.js';
import { SqliteMemoryStore } from '../src/storage/sqliteStore.js';
import { seedLegacyDatabase } from './fixtures/storage-legacy.js';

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

test('a damaged deletion receipt cannot disappear during candidate filtering and restore a hit', async (t) => {
  const store = new SqliteMemoryStore();
  t.after(() => store.close());
  await seed(store);
  const adapter = createMemoryPersistenceAdapter(store);
  await adapter.execute(deletion);
  for (const targets of [
    [], [null], [{}], [{ table: 'unknown', id: 'same' }], [{ table: 'claims', id: 'missing' }],
    [{ table: 'sources', id: 'missing' }], [{ table: 'scopes', id: 'b' }],
  ]) {
    store.db.prepare("UPDATE receipts SET targets_json = ? WHERE scope_id = 'a'").run(JSON.stringify(targets));
    store.rebuildSearchIndex('a');
    const search = { ...shared, query: 'memory' };
    const invalid = { code: 'CANONICAL_PROJECTION_INVALID' };
    await assert.rejects(adapter.searchMemory(search), invalid);
    assert.throws(() => store.searchMemory(search), invalid);
    assert.throws(() => store.readLocalSnapshot('a', ['same']), invalid);
    assert.equal(store.searchMemory({ ...search, scopeId: 'b' }).hits.length, 1);
  }
});

test('unrelated valid receipt checks do not expose other targets in a candidate projection', async (t) => {
  const store = new SqliteMemoryStore();
  t.after(() => store.close());
  await seed(store);
  const adapter = createMemoryPersistenceAdapter(store);
  await adapter.execute({ ...proposal, commandId: 'new', claimId: 'visible' });
  await adapter.execute(deletion);
  const projection = store.loadCandidates('a', ['visible']);
  assert.deepEqual(projection.claims.map(c => c.id), ['visible']);
  assert.deepEqual(projection.receipts, []);
  assert.deepEqual(projection.receiptTargets, { scopes: [], claims: [], sources: [] });
  assert.deepEqual(store.searchMemory({ ...shared, query: 'memory' }).hits.map(hit => hit.claimId), ['visible']);
});

test('receipt integrity checks span ID batches without loading sibling payloads', async (t) => {
  const store = new SqliteMemoryStore();
  t.after(() => store.close());
  await seed(store);
  const targets = Array.from({ length: 405 }, (_, i) => ({ table: 'sources', id: 'extra-' + i }));
  store.applySourceSync('a', targets.map(({ id }) => ({ ...source, id })), [], now);
  store.db.prepare('INSERT INTO receipts VALUES (?, ?, ?, ?)').run(
    'a', 'bulk', 'deleting', JSON.stringify([{ table: 'claims', id: 'same' }, ...targets]),
  );
  const projection = store.loadCandidates('a', ['same']);
  assert.deepEqual(projection.sources.map(row => row.id), [source.id]);
  assert.equal(projection.receiptTargets!.sources.length, targets.length);
  assert.deepEqual(store.searchMemory({ ...shared, query: 'memory' }), { hits: [], staleHints: [] });
  store.db.exec("DELETE FROM sources WHERE scope_id = 'a' AND id = 'extra-404'");
  assert.throws(() => store.readLocalSnapshot('a', ['same']), { code: 'CANONICAL_PROJECTION_INVALID' });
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

function temporaryDatabase(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), 'kairos-recovery-'));
  t.after(() => {
    for (const name of readdirSync(dir)) unlinkSync(join(dir, name));
    rmdirSync(dir);
  });
  return join(dir, 'synthetic.sqlite');
}

function assertIntegrity(db: DatabaseSync): void {
  assert.equal(db.prepare('PRAGMA integrity_check').get()!.integrity_check, 'ok');
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
}

const edit: MemoryCommand = {
  ...shared, kind: 'edit', claimId: 'same', commandId: 'edit', now: '2026-12-29T00:00:01.000Z',
  statement: 'revised memory', sourceVersion: 'v2', sourceDigest: null,
};
const confirm: MemoryCommand = {
  ...shared, kind: 'confirm', claimId: 'same', commandId: 'confirm', now: '2026-12-29T00:00:02.000Z',
};

for (const command of [edit, confirm, deletion]) {
  for (const boundary of ['before-commit', 'after-commit']) {
    test(`WAL: interrupt ${command.kind} ${boundary}, reopen, retry and rebuild`, async (t) => {
      const path = temporaryDatabase(t);
      const prepared = new SqliteMemoryStore(path);
      try {
        await seed(prepared);
        if (command.kind === 'confirm') await createMemoryPersistenceAdapter(prepared).execute(edit);
      } finally {
        prepared.close();
      }

      const writer = fileURLToPath(new URL('./fixtures/storage-writer.js', import.meta.url));
      const child = spawnSync(process.execPath, [
        '--disable-warning=ExperimentalWarning', writer, '--synthetic-writer', path, boundary,
      ], { input: JSON.stringify(command), encoding: 'utf8', timeout: 15_000 });
      assert.ifError(child.error);
      assert.equal(child.stdout, boundary, child.stderr);
      // Windows reports a terminated process exit code, POSIX reports SIGKILL.
      if (process.platform === 'win32') assert.notEqual(child.status, 0);
      else assert.equal(child.signal, 'SIGKILL');
      assert.equal(child.stderr, '');

      const store = new SqliteMemoryStore(path);
      try {
        const adapter = createMemoryPersistenceAdapter(store);
        const committed = boundary === 'after-commit';
        const saved = store.lookupMemoryCommand(command);
        const read = { scopeId: 'a', now: confirm.now };
        const beforeRetry = (await adapter.readScopedMemory(read)).claims[0];
        const revised = command.kind === 'confirm' || (command.kind === 'edit' && committed);
        const deleted = command.kind === 'delete' && committed;
        const pending = revised && !(command.kind === 'confirm' && committed);
        assert.equal(saved !== undefined, committed);
        assert.equal(beforeRetry?.statement, deleted ? undefined : revised ? 'revised memory' : 'original memory');
        assert.equal(beforeRetry?.status, deleted ? undefined : pending ? 'needs_review' : 'confirmed');
        assert.equal(store.readMemoryScope(shared).receipts.length, deleted ? 1 : 0);
        assert.deepEqual(store.searchFtsCandidates('a', 'revised').map(c => c.claimId), revised ? ['same'] : []);
        assert.equal(store.searchMemory({ ...read, query: 'memory' }).hits.length, pending || deleted ? 0 : 1);
        assertIntegrity(store.db);

        // If commit won, a retry must work even with SQLite writes forbidden.
        if (committed) store.db.exec('PRAGMA query_only = ON');
        const result = await adapter.execute(command);
        assert.equal(result.status, command.kind === 'delete' ? 'trashed' : 'persisted');
        if (committed) assert.deepEqual(result, saved);
        store.db.exec('PRAGMA query_only = ON');
        assert.deepEqual(await adapter.execute(command), result);
        store.db.exec('PRAGMA query_only = OFF');
        store.rebuildSearchIndex();
        const recovered = store.searchMemory({ ...read, query: 'memory' });
        assert.deepEqual(recovered.hits.map(hit => hit.statement), command.kind === 'confirm' ? ['revised memory'] : []);
        assert.deepEqual(recovered.staleHints, []);
        const sibling = store.searchMemory({ scopeId: 'b', now, query: 'memory' });
        assert.deepEqual(sibling.hits.map(hit => hit.statement), ['original memory']);
        assertIntegrity(store.db);
      } finally {
        store.close();
      }
    });
  }
}

for (const version of [1, 2, 3] as const) {
  test(`schema v${version}: migrate and reopen, preserving historical refs, deletion and backup`, async (t) => {
    const path = temporaryDatabase(t);
    const backupPath = path + '.backup';
    seedLegacyDatabase(path, version, deletion);
    const old = new DatabaseSync(path);
    try {
      old.prepare('VACUUM INTO ?').run(backupPath);
    } finally {
      old.close();
    }
    const reference = new SqliteMemoryStore();
    const expected = reference.getSchemaVersion();
    reference.close();
    for (let attempt = 1; attempt <= 2; attempt++) {
      const store = new SqliteMemoryStore(path);
      try {
        assert.equal(store.getSchemaVersion(), expected);
        const adapter = createMemoryPersistenceAdapter(store);
        const snapshot = await adapter.readScopedMemory(shared);
        assert.deepEqual(snapshot.claims.map(c => c.id), ['survivor']);
        assert.deepEqual(snapshot.claims[0]!.sources, [{ sourceId: 'src', sourceVersion: 'v1', sourceDigest: null }]);
        const history = version === 3 ? [{ from: 'candidate', to: 'confirmed', at: now }] : [];
        assert.deepEqual(snapshot.claims[0]!.transitions, history);
        if (version === 3) assert.equal(store.getMeta('a', 'fixture')?.value, 'retained');
        const search = store.searchMemory({ ...shared, query: 'legacy' });
        assert.deepEqual(search.hits.map(hit => hit.claimId), ['survivor']);
        assert.deepEqual(search.staleHints, []);
        store.db.exec('PRAGMA query_only = ON');
        assert.equal((await adapter.execute(deletion)).status, 'trashed');
        assertIntegrity(store.db);
      } finally {
        store.close();
      }
    }
    const restored = new DatabaseSync(backupPath, { readOnly: true });
    try {
      assert.equal(restored.prepare('SELECT MAX(version) AS v FROM schema_migrations').get()!.v, version);
      assert.equal(restored.prepare('SELECT count(*) AS n FROM claims').get()!.n, 2);
      assert.equal(restored.prepare('SELECT count(*) AS n FROM receipts').get()!.n, 1);
      assertIntegrity(restored);
    } finally {
      restored.close();
    }
  });
}

for (const direction of ['future', 'gap']) {
  test(`refuse a ${direction} migration history before changing the file's journal mode`, (t) => {
    const path = temporaryDatabase(t);
    seedLegacyDatabase(path, 3, deletion);
    const original = new DatabaseSync(path);
    try {
      original.exec('PRAGMA journal_mode = DELETE');
      if (direction === 'future') {
        original.prepare("INSERT INTO schema_migrations VALUES (9999, 'unknown', ?)").run(now);
      } else {
        original.exec('DELETE FROM schema_migrations WHERE version = 2');
      }
    } finally {
      original.close();
    }
    assert.throws(() => new SqliteMemoryStore(path).close(), { code: 'SCHEMA_VERSION_UNSUPPORTED' });
    const unchanged = new DatabaseSync(path, { readOnly: true });
    try {
      assert.equal(unchanged.prepare('PRAGMA journal_mode').get()!.journal_mode, 'delete');
      assert.deepEqual(unchanged.prepare('SELECT version FROM schema_migrations ORDER BY version').all()
        .map(row => row.version), direction === 'future' ? [1, 2, 3, 9999] : [1, 3]);
      assertIntegrity(unchanged);
    } finally {
      unchanged.close();
    }
  });
}

test('a failed migration rolls back schema changes and can be retried after the conflict is resolved', (t) => {
  const path = temporaryDatabase(t);
  seedLegacyDatabase(path, 2, deletion);
  const fixture = new DatabaseSync(path);
  // Force v3's second DDL statement to fail after ALTER TABLE has run.
  fixture.exec('CREATE TABLE workspace_meta (fixture_only TEXT)');
  fixture.close();
  assert.throws(() => new SqliteMemoryStore(path).close(), { code: 'ERR_SQLITE_ERROR' });
  const failed = new DatabaseSync(path);
  try {
    assert.equal(failed.prepare('SELECT MAX(version) AS v FROM schema_migrations').get()!.v, 2);
    assert.ok(!failed.prepare('PRAGMA table_info(claims)').all().some(row => row.name === 'transitions_json'));
    assertIntegrity(failed);
    failed.exec('DROP TABLE workspace_meta');
  } finally {
    failed.close();
  }
  const migrated = new SqliteMemoryStore(path);
  try {
    assert.ok(migrated.getSchemaVersion() >= 3);
    assert.deepEqual(migrated.searchMemory({ ...shared, query: 'legacy' }).hits.map(hit => hit.claimId), ['survivor']);
    assertIntegrity(migrated.db);
  } finally {
    migrated.close();
  }
});

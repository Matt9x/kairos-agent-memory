import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  constants, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync,
  renameSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { startMcpClient } from '../examples/clients/mcp.js';
import { SqliteMemoryStore } from '../src/storage/sqliteStore.js';
import { WorkspaceMemoryService, type WorkspaceMemoryServiceOptions } from '../src/workspace/memoryService.js';
import { seedLegacyDatabase } from './fixtures/storage-legacy.js';

const fact = { claimId: 'fact', statement: 'quota returns three', sources: ['file:quota.ts'] };
const query = { query: 'quota' };
const binding = 'workspace_root_v1';

function fixture(t: TestContext) {
  const parent = realpathSync.native(tmpdir());
  const prefix = 'kairos-worktrees-';
  const dir = mkdtempSync(join(parent, prefix));
  const main = join(dir, 'main');
  const linked = join(dir, 'linked');
  const dbPath = join(dir, 'shared.db');
  const sessions: WorkspaceMemoryService[] = [];
  t.after(() => {
    for (const session of sessions) session.close();
    if (dirname(dir) !== parent || !basename(dir).startsWith(prefix) || realpathSync.native(dir) !== dir) {
      throw new Error('Unexpected test directory');
    }
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  });
  mkdirSync(main);
  const open = (repoRoot: string, options: Omit<WorkspaceMemoryServiceOptions, 'repoRoot'> = {}) => {
    const service = new WorkspaceMemoryService({ ...options, repoRoot });
    sessions.push(service);
    return service;
  };

  const env = { ...process.env };
  for (const key of Object.keys(env)) if (/^(KAIROS_|GIT_)/i.test(key)) delete env[key];
  const git = (...args: string[]) => execFileSync('git', [
    '-c', 'core.hooksPath=' + join(dir, 'no-hooks'), '-c', 'core.autocrlf=false',
    '-c', 'commit.gpgsign=false', '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', ...args,
  ], { cwd: main, env, stdio: 'pipe' });
  const trees = () => {
    git('init', '-q', '-b', 'primary');
    writeFileSync(join(main, '.gitignore'), '.kairos/\n');
    writeFileSync(join(main, 'quota.ts'), 'export const quota = 3;\n');
    git('add', '.gitignore', 'quota.ts');
    git('commit', '-qm', 'initial');
    git('worktree', 'add', '-q', '-b', 'other', linked, 'HEAD');
  };
  return { dir, main, linked, dbPath, open, git, trees, env };
}

test('linked worktrees use distinct default files and a branch switch rechecks the original sources', async t => {
  const { main, linked, open, git, trees } = fixture(t);
  trees();
  const a = open(main);
  const b = open(linked);
  assert.notEqual(realpathSync.native(a.dbPath), realpathSync.native(b.dbPath));
  await a.remember(fact);
  assert.equal(b.inspect(fact.claimId).found, false);
  assert.deepEqual((await b.recall(query)).hits, []);
  await b.remember({ ...fact, statement: 'quota in linked checkout' });
  assert.equal(a.inspect(fact.claimId).claim?.statement, fact.statement);
  const before = a.store.getMeta(a.scopeId, binding);

  git('switch', '-q', '-c', 'changed');
  writeFileSync(join(main, 'quota.ts'), 'export const quota = 5;\n');
  git('add', 'quota.ts');
  git('commit', '-qm', 'change quota');
  const stale = await a.recall(query);
  assert.deepEqual(stale.hits, []);
  assert.deepEqual(stale.staleHints.map(h => h.claimId), ['fact']);
  assert.equal((await b.recall(query)).hits[0]?.statement, 'quota in linked checkout');
  git('switch', '-q', 'primary');
  assert.deepEqual((await a.recall(query)).hits.map(h => h.statement), [fact.statement]);
  assert.deepEqual(a.store.getMeta(a.scopeId, binding), before);
});

test('identical commits cannot reuse a shared scope, while different scopes can share the file', async t => {
  const { main, linked, open, trees, dbPath } = fixture(t);
  trees();
  const options = { dbPath, scopeId: 'one' };
  const first = open(main, options);
  await first.remember(fact);
  const before = first.store.getMeta(first.scopeId, binding)!;
  assert.match(before.value, /^[0-9a-f]{64}$/);
  assert.equal(JSON.stringify(first.store.listMeta(first.scopeId)).includes(main), false);
  for (const adoptUnboundScope of [false, true]) {
    assert.throws(() => open(linked, { ...options, adoptUnboundScope }), { code: 'WORKSPACE_SCOPE_MISMATCH' });
  }
  const second = open(linked, { dbPath, scopeId: 'two' });
  assert.equal(second.inspect('fact').found, false);
  await second.remember({ ...fact, statement: 'quota in second scope' });
  assert.notEqual(second.store.getMeta(second.scopeId, binding)?.value, before.value);
  assert.equal((await first.recall(query)).hits[0]?.statement, fact.statement);
  first.close();
  const reopened = open(main, options);
  assert.equal(reopened.inspect('fact').claim?.statement, fact.statement);
  assert.deepEqual(reopened.store.getMeta('one', binding), before);
  assert.equal(second.inspect('fact').claim?.statement, 'quota in second scope');
});

test('realpath aliases stay bound to their canonical root even if the alias is redirected', async t => {
  const { dir, main, linked, open, trees, dbPath } = fixture(t);
  trees();
  const alias = join(dir, 'alias');
  const link = (to: string) => symlinkSync(to, alias, process.platform === 'win32' ? 'junction' : 'dir');
  try {
    link(main);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (!['EPERM', 'EACCES', 'ENOTSUP'].includes(code ?? '')) throw error;
    t.skip('The host denied creating the temporary test junction or symlink');
    return;
  }
  try {
    const s = open(alias, { dbPath });
    await s.remember(fact);
    assert.equal(open(main, { dbPath }).inspect('fact').found, true);
    unlinkSync(alias);
    link(linked);
    writeFileSync(join(linked, 'quota.ts'), 'export const quota = 9;\n');
    assert.equal((await s.recall(query)).hits[0]?.statement, fact.statement);
    assert.throws(() => open(alias, { dbPath }), { code: 'WORKSPACE_SCOPE_MISMATCH' });
  } finally {
    if (existsSync(alias)) unlinkSync(alias);
  }
});

test('moving the root or replacing a directory at the same path does not reassign a binding', t => {
  const { main, linked, open, dbPath } = fixture(t);
  const original = statSync(main, { bigint: true });
  open(main, { dbPath }).close();
  renameSync(main, linked);
  assert.throws(() => open(linked, { dbPath, adoptUnboundScope: true }), { code: 'WORKSPACE_SCOPE_MISMATCH' });
  mkdirSync(main);
  const replacement = statSync(main, { bigint: true });
  if (original.dev === replacement.dev && original.ino === replacement.ino) {
    t.skip('The filesystem did not distinguish the two physical directories');
    return;
  }
  assert.throws(() => open(main, { dbPath }), { code: 'WORKSPACE_SCOPE_MISMATCH' });
});

test('a resident service refuses reads and writes after physical root replacement without touching its store', async t => {
  const { main, linked, open, dbPath } = fixture(t);
  writeFileSync(join(main, 'quota.ts'), 'export const quota = 3;\n');
  const service = open(main, { dbPath });
  await service.remember(fact);
  const before = service.store.readMemoryScope({ scopeId: service.scopeId });
  const changes = () => service.store.db.prepare('SELECT total_changes() AS n').get()!.n;
  const total = changes();
  renameSync(main, linked);
  assert.throws(() => service.inspect('fact'), { code: 'WORKSPACE_ROOT_UNAVAILABLE' });
  mkdirSync(main);
  writeFileSync(join(main, 'quota.ts'), 'export const quota = 5;\n');
  const first = statSync(linked, { bigint: true });
  const next = statSync(main, { bigint: true });
  if (first.dev === next.dev && first.ino === next.ino) {
    t.skip('The filesystem did not distinguish the two physical directories');
    return;
  }
  const refused = { code: 'WORKSPACE_SCOPE_MISMATCH' };
  assert.throws(() => service.status(), refused);
  assert.throws(() => service.inspect('fact', { history: true }), refused);
  assert.throws(() => service.explain('fact'), refused);
  assert.throws(() => service.doctor({ sync: false }), refused);
  assert.throws(() => service.sync({ now: '2026-12-29T00:00:00.000Z' }), refused);
  await assert.rejects(service.recall(query), refused);
  await assert.rejects(service.recall({ ...query, autoSync: false }), refused);
  await assert.rejects(service.remember({ ...fact, claimId: 'replacement' }), refused);
  await assert.rejects(service.reconcile({ mode: 'delete', claimId: 'fact' }), refused);
  assert.equal(changes(), total);
  assert.deepEqual(service.store.readMemoryScope({ scopeId: service.scopeId }), before);
});

test('a resident service detects a changed binding and inactive scopes cannot be silently adopted', t => {
  const { main, open, dbPath } = fixture(t);
  const service = open(main, { dbPath });
  service.store.setMeta(service.scopeId, binding, 'changed', '2026-12-29T00:00:00.000Z');
  assert.throws(() => service.status(), { code: 'WORKSPACE_SCOPE_MISMATCH' });
  service.store.ensureScope('inactive', 'archived');
  assert.throws(() => open(main, { dbPath, scopeId: 'inactive', adoptUnboundScope: true }), { code: 'SCOPE_HIDDEN' });
  assert.equal(service.store.getMeta('inactive', binding), null);
});

test('real CLI and MCP share a binding and reject another worktree without exposing its contents', async t => {
  const { dir, main, linked, trees, dbPath, env } = fixture(t);
  trees();
  const scopeId = 'bound';
  const run = (entry: string, repo: string, ...args: string[]) => {
    const file = fileURLToPath(new URL('../../dist/' + entry + '.js', import.meta.url));
    const child = spawnSync(process.execPath, [
      '--disable-warning=ExperimentalWarning', file, '--repo', repo, '--db', dbPath, '--scope', scopeId, ...args,
    ], { cwd: repo, env, encoding: 'utf8', timeout: 20_000, stdio: ['ignore', 'pipe', 'pipe'] });
    assert.ifError(child.error);
    return child;
  };
  const write = run('cli/index', main, 'remember', fact.statement, '--source', 'file:quota.ts', '--claim-id', 'fact', '--json');
  assert.equal(write.status, 0);
  assert.equal(JSON.parse(write.stdout).eligible, true);
  const client = await startMcpClient({ repoRoot: main, dbPath, scopeId });
  try {
    assert.equal((await client.call('memory_recall', query)).hits[0]?.statement, fact.statement);
    for (const child of [
      run('cli/index', linked, 'recall', 'quota', '--no-sync', '--json'),
      run('mcp/server', linked),
    ]) {
      assert.equal(child.status, 1);
      assert.equal(child.stdout, '');
      assert.match(child.stderr, /WORKSPACE_SCOPE_MISMATCH/);
      assert.equal(child.stderr.includes(dir), false);
      assert.doesNotMatch(child.stderr, /quota|[0-9a-f]{64}/);
    }
    // Simulate a host replacing the binding while this server is still running.
    const host = new SqliteMemoryStore(dbPath);
    try {
      host.setMeta(scopeId, binding, 'changed', '2026-12-29T00:00:00.000Z');
    } finally {
      host.close();
    }
    const refused = { code: 'WORKSPACE_SCOPE_MISMATCH' };
    await assert.rejects(client.call('memory_status'), refused);
    await assert.rejects(client.call('memory_remember', { ...fact, claimId: 'replacement' }), refused);
  } finally {
    await client.close();
  }
});

function backupState(db: DatabaseSync) {
  assert.equal(db.prepare('PRAGMA integrity_check').get()!.integrity_check, 'ok');
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  const tables = ['schema_migrations', 'scopes', 'sources', 'claims', 'commands', 'receipts',
    'workspace_meta', 'search_index_state', 'claims_fts'];
  return tables.map(table => db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all());
}

test('unbound v3 default store stays unchanged until explicit adoption, and a full backup restores separately', async t => {
  const { dir, main, linked, open } = fixture(t);
  mkdirSync(linked);
  mkdirSync(join(main, '.kairos'));
  const dbPath = join(main, '.kairos', 'memory.db');
  const scopeId = 'workspace';
  const deletion = {
    scopeId, now: '2026-12-29T00:00:00.000Z', kind: 'delete', commandId: 'remove', claimId: 'hidden', receiptId: 'gone',
  } as const;
  seedLegacyDatabase(dbPath, 3, deletion);
  const bytes = readFileSync(dbPath);
  for (const repoRoot of [main, linked]) {
    assert.throws(() => open(repoRoot, { dbPath }), { code: 'WORKSPACE_SCOPE_UNBOUND' });
  }
  assert.throws(() => open(main), { code: 'WORKSPACE_SCOPE_UNBOUND' });
  assert.ok(bytes.equals(readFileSync(dbPath)));
  const original = new DatabaseSync(dbPath, { readOnly: true });
  const backup = join(dir, 'backup.sqlite');
  const restored = join(dir, 'restored.sqlite');
  const state = backupState(original);
  try {
    assert.equal(original.prepare('PRAGMA journal_mode').get()!.journal_mode, 'delete');
    original.prepare('VACUUM INTO ?').run(backup);
  } finally {
    original.close();
  }
  copyFileSync(backup, restored, constants.COPYFILE_EXCL);
  for (const file of [backup, restored]) {
    const copy = new DatabaseSync(file, { readOnly: true });
    try { assert.deepEqual(backupState(copy), state); } finally { copy.close(); }
  }
  for (const path of [dbPath, restored]) {
    const service = open(main, { dbPath: path, adoptUnboundScope: true });
    assert.equal(service.inspect('hidden').found, false);
    assert.equal(service.inspect('survivor').claim?.statement, 'legacy memory');
    assert.equal(service.store.getMeta(scopeId, 'fixture')?.value, 'retained');
    assert.equal((await service.adapter.execute(deletion)).status, 'trashed');
    service.close();
    assert.equal(open(main, { dbPath: path }).inspect('survivor').found, true);
    assert.throws(() => open(linked, { dbPath: path, adoptUnboundScope: true }), { code: 'WORKSPACE_SCOPE_MISMATCH' });
  }
  const copy = new DatabaseSync(backup, { readOnly: true });
  try { assert.deepEqual(backupState(copy), state); } finally { copy.close(); }
});

test('an empty scope binds automatically, initialization failure rolls back, and ephemeral stores never share', t => {
  const { main, linked, open, dbPath } = fixture(t);
  mkdirSync(linked);
  const setup = new SqliteMemoryStore(dbPath);
  setup.ensureScope('empty');
  setup.db.exec(`
    CREATE TRIGGER ignore_root BEFORE INSERT ON workspace_meta WHEN NEW.key = 'workspace_root_v1'
    BEGIN SELECT RAISE(IGNORE); END;
  `);
  setup.close();
  const close = t.mock.method(SqliteMemoryStore.prototype, 'close');
  assert.throws(() => open(main, { dbPath, scopeId: 'new' }), { code: 'WORKSPACE_SCOPE_UNVERIFIED' });
  assert.equal(close.mock.callCount(), 1);
  close.mock.restore();
  const recovered = new SqliteMemoryStore(dbPath);
  try {
    assert.equal(recovered.readMemoryScope({ scopeId: 'new' }).scope, null);
    recovered.db.exec('DROP TRIGGER ignore_root');
  } finally {
    recovered.close();
  }
  assert.ok(open(main, { dbPath, scopeId: 'empty' }).store.getMeta('empty', binding));
  const a = open(main, { dbPath: ':memory:' });
  const b = open(linked, { dbPath: ':memory:' });
  assert.equal(a.store.getMeta(a.scopeId, binding), null);
  assert.equal(b.store.getMeta(b.scopeId, binding), null);
  assert.notEqual(a.store, b.store);
});

test('metadata-only and command-only scopes require explicit adoption, and malformed bindings cannot be replaced', t => {
  const { main, open, dbPath } = fixture(t);
  const setup = new SqliteMemoryStore(dbPath);
  const at = '2026-12-29T00:00:00.000Z';
  try {
    setup.setMeta('legacy-meta', 'last_sync_at', at, at);
    setup.setMeta('malformed', binding, 'invalid', at);
    setup.ensureScope('legacy-command');
    setup.db.exec("INSERT INTO commands VALUES ('legacy-command', 'previous', '{}')");
  } finally {
    setup.close();
  }
  for (const scopeId of ['legacy-meta', 'legacy-command']) {
    assert.throws(() => open(main, { scopeId, dbPath }), { code: 'WORKSPACE_SCOPE_UNBOUND' });
    assert.throws(() => open(main, { scopeId, dbPath, adoptUnboundScope: 'true' as unknown as boolean }),
      { code: 'WORKSPACE_SCOPE_UNBOUND' });
  }
  assert.throws(() => open(main, { scopeId: 'malformed', dbPath, adoptUnboundScope: true }),
    { code: 'WORKSPACE_SCOPE_MISMATCH' });
});

test('a trace created through a worktree alias stays out of discovery and explicit tracking', async t => {
  const { dir, main, open, git } = fixture(t);
  git('init', '-q');
  const alias = join(dir, 'alias');
  try { symlinkSync(main, alias, process.platform === 'win32' ? 'junction' : 'dir'); }
  catch (e) {
    if (['EPERM', 'EACCES', 'ENOSYS', 'ENOTSUP'].includes((e as NodeJS.ErrnoException).code ?? '')) {
      t.skip('This filesystem disallows directory links');
      return;
    }
    throw e;
  }
  const traceFile = join(alias, 'events.jsonl');
  assert.equal(existsSync(traceFile), false);
  const service = open(alias, { traceFile });
  service.trace({ type: 'synthetic-trace-marker' });
  assert.ok(existsSync(join(main, 'events.jsonl')));
  writeFileSync(join(main, 'other.jsonl'), '{}');
  service.sync();
  const id = 'file:events.jsonl';
  const { sources } = service.store.readMemoryScope({ scopeId: service.scopeId });
  assert.ok(sources.some(row => row.id === 'file:other.jsonl'));
  assert.ok(!sources.some(row => row.id === id));
  assert.deepEqual(service.syncer.observeSources([id]), [null]);
  await assert.rejects(service.remember({ statement: 'internal event', sources: [id] }), { code: 'SOURCE_UNAVAILABLE' });
});

test('a dangling trace symlink excludes its destination once the first event creates it', async t => {
  const { main, open, git } = fixture(t);
  git('init', '-q');
  const traceFile = join(main, 'current.jsonl');
  try { symlinkSync('events.jsonl', traceFile, 'file'); }
  catch (e) {
    if (['EPERM', 'EACCES', 'ENOSYS', 'ENOTSUP'].includes((e as NodeJS.ErrnoException).code ?? '')) {
      t.skip('This filesystem disallows file links');
      return;
    }
    throw e;
  }
  const service = open(main, { traceFile });
  service.trace({ type: 'synthetic-trace-marker' });
  assert.ok(existsSync(join(main, 'events.jsonl')));
  service.sync({ sources: ['file:events.jsonl'] });
  const { sources } = service.store.readMemoryScope({ scopeId: service.scopeId });
  assert.ok(!sources.some(row => row.id === 'file:events.jsonl' || row.id === 'file:current.jsonl'));
  await assert.rejects(service.remember({ statement: 'internal event', sources: ['file:events.jsonl'] }),
    { code: 'SOURCE_UNAVAILABLE' });
});

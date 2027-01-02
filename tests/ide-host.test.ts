import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  linkSync, mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, unlinkSync, utimesSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { DeliveryHost as Host } from '../src/host/delivery.js';
import type { Inspector } from '../src/host/inspector.js';
import { CALL_HOST_SCOPE, WorkspaceMemoryService } from '../src/workspace/memoryService.js';

// Exercise the real build, including the packaged helper path relative to dist/host/.
const dist = new URL('../../dist/', import.meta.url);
const { DeliveryHost } = await import(new URL('host/delivery.js', dist).href) as typeof import('../src/host/delivery.js');
const { PythonInspector } = await import(new URL('host/inspector.js', dist).href) as typeof import('../src/host/inspector.js');
const scopeId = CALL_HOST_SCOPE;
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) =>
  /^(SYSTEMROOT|WINDIR|SYSTEMDRIVE|TEMP|TMP|LANG|LC_ALL|PATH|PATHEXT|COMSPEC)$/i.test(k)));

function pythonExecutable(): string {
  const configured = process.env.KAIROS_TEST_PYTHON;
  const candidates = configured ? [configured] : process.platform === 'win32' ? ['python', 'python3'] : ['python3', 'python'];
  for (const exe of candidates) {
    const result = spawnSync(exe, ['-I', '-B', '-S', '-X', 'utf8', '-c',
      'import sys; print(sys.executable if sys.version_info >= (3, 10) else "")'],
    { env, encoding: 'utf8', windowsHide: true, timeout: 10_000 });
    if (result.status === 0 && isAbsolute(result.stdout.trim())) return result.stdout.trim();
  }
  throw new Error('IDE host tests require a working Python 3.10+ interpreter. Set KAIROS_TEST_PYTHON to its absolute path.');
}

const python = pythonExecutable();
const record = { key: 'quota', sourceId: 'symbol:api.py#quota', example: 'api(local_batch, cap=old_marker)' };
const original = "def quota(items, cap, *, factor=2, theme='private_literal'):\n    return items[:cap] * factor\n";
const drift = original.replaceAll('cap', 'max');
const noPayload = /old_marker|local_batch|private_literal|proposed_secret|raw_body|defaultsId|projection|sourceDigest|sourceVersion|[a-f0-9]{64}/;

function fixture(t: TestContext) {
  const parent = realpathSync.native(tmpdir());
  const dir = mkdtempSync(join(parent, 'kairos-ide-host-'));
  const repoRoot = join(dir, 'sample project');
  const dbPath = join(dir, 'calls.db');
  const source = join(repoRoot, 'api.py');
  const hosts: Host[] = [];
  t.after(() => {
    for (const h of hosts) h.close();
    if (dirname(dir) !== parent || !basename(dir).startsWith('kairos-ide-host-') || realpathSync.native(dir) !== dir) {
      throw new Error('Unexpected test directory');
    }
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  });
  mkdirSync(repoRoot);
  const write = (content: string | Buffer) => writeFileSync(source, content);
  write(original);
  const open = (inspector?: Inspector) => {
    const host = new DeliveryHost({ repoRoot, dbPath, python }, inspector);
    hosts.push(host);
    return host;
  };
  const command = (entry: string, args: string[], input = '') => {
    const file = fileURLToPath(new URL(entry, dist));
    const child = spawnSync(process.execPath, [
      '--disable-warning=ExperimentalWarning', file, '--repo', repoRoot, '--db', dbPath, ...args,
    ], { cwd: repoRoot, env, input, encoding: 'utf8', windowsHide: true, timeout: 30_000 });
    assert.ifError(child.error);
    return child;
  };
  function session(...requests: Array<Record<string, unknown> | string>) {
    const input = requests.map((r, i) => typeof r === 'string' ? r : JSON.stringify({ id: i + 1, ...r })).join('\n');
    const child = command('host/bin.js', ['--python', python], input + '\n');
    assert.equal(child.status, 0, 'The stdio host exited without a clean shutdown');
    assert.equal(child.stderr, '');
    const lines = child.stdout.trim().split(/\r?\n/);
    assert.equal(lines.length, requests.length);
    return lines.map((line, i) => {
      const result = JSON.parse(line);
      if (typeof requests[i] !== 'string') assert.equal(result.id, i + 1);
      return result;
    });
  }
  return { dir, repoRoot, dbPath, source, write, open, command, session };
}

// TEMP triggers on the writer connection let us interrupt an exact SQL boundary.
function dbOf(host: Host): DatabaseSync {
  return (host as unknown as { service: { store: { db: DatabaseSync } } }).service.store.db;
}
function rows(db: DatabaseSync) {
  return Object.fromEntries(['sources', 'claims', 'claims_fts', 'commands', 'receipts'].map(table => [
    table, db.prepare('SELECT count(*) AS n FROM ' + table + ' WHERE scope_id=?').get(scopeId)!.n,
  ]).concat([['keys', db.prepare("SELECT count(*) AS n FROM workspace_meta WHERE scope_id=? AND key LIKE 'call-v1/%'").get(scopeId)!.n]]));
}
const empty = { sources: 0, claims: 0, claims_fts: 0, commands: 0, receipts: 0, keys: 0 };
const recorded = { sources: 1, claims: 1, claims_fts: 1, commands: 2, receipts: 0, keys: 1 };
const lookup = { method: 'deliver', params: { key: record.key } };
const insert = { method: 'remember', params: record };

test('preview validates the current declaration without registering, refreshing or disclosing a call', async t => {
  const { session, write, open } = fixture(t);
  const host = open();
  const check = (example: string) => ({ method: 'checkCall', params: { sourceId: record.sourceId, example } });
  const tests = [record.example, 'api(x)', 'api(x, y, cap=z)', 'api(x, y, z)', 'api(x, max=y)'];
  const results = session(...tests.map(check));
  assert.deepEqual(results.map(r => r.result?.binds), [true, false, false, false, false]);
  assert.doesNotMatch(JSON.stringify(results), noPayload);
  assert.deepEqual(rows(dbOf(host)), empty);
  write('def quota(items, max, /, *, scale): pass\n');
  const next = session(check(record.example), check('api(items=x, max=y, scale=z)'),
    check('api(x, y, scale=z)'), check('other(x, y, scale=z)'));
  assert.deepEqual(next.slice(0,3).map(r => r.result.binds), [false, false, true]);
  assert.equal(next[3].error.code, 'INVALID_EXAMPLE');
  assert.deepEqual(rows(dbOf(host)), empty);
});

test('a real host process reopens a record and supplies a fresh declaration after same-size drift', t => {
  const { session, write, source } = fixture(t);
  const [a] = session(insert);
  assert.equal(a.result.status, 'recorded');
  assert.doesNotMatch(JSON.stringify(a), noPayload);
  const [repeat, adapt] = session(lookup, { method: 'deliver', params: { key: record.key, intent: 'adapt' } });
  assert.equal(repeat.result.status, 'eligible');
  assert.equal(repeat.result.example, record.example);
  assert.equal(repeat.result.evidence, undefined);
  assert.equal(adapt.result.example, record.example);
  assert.equal(adapt.result.evidence.signature, 'api(items, cap, *, factor=..., theme=...)');
  const before = statSync(source);
  write(drift);
  utimesSync(source, before.atime, before.mtime);
  assert.equal(statSync(source).size, before.size);
  const [after, current] = session(lookup, { method: 'current', params: { sourceId: record.sourceId } });
  assert.equal(after.result.status, 'changed');
  assert.deepEqual(after.result.evidence, current.result.evidence);
  assert.equal(after.result.evidence.signature, 'api(items, max, *, factor=..., theme=...)');
  assert.doesNotMatch(JSON.stringify([after, current]), noPayload);
  write(original);
  assert.equal(session(lookup)[0].result.status, 'changed', 'restoring a file must not silently renew invalidated evidence');
});

test('body edits separate binding from symbol mode and a default change surfaces a warning', async t => {
  const { open, write } = fixture(t);
  const host = open();
  await host.remember(record);
  await host.remember({ ...record, key: 'whole', mode: 'symbol' });
  write(original.replace('items[:cap]', 'items[-cap:]'));
  assert.equal((await host.deliver(record.key)).status, 'eligible');
  const symbol = await host.deliver('whole');
  assert.equal(symbol.status, 'changed');
  assert.ok(symbol.evidence);
  assert.doesNotMatch(JSON.stringify(symbol), noPayload);
  write(original.replace('factor=2', 'factor=3'));
  const now = await host.deliver(record.key);
  assert.equal(now.status, 'eligible');
  assert.ok(now.flags.includes('defaults-changed'));
  assert.equal(now.evidence?.signature, 'api(items, cap, *, factor=..., theme=...)');
  assert.doesNotMatch(JSON.stringify(now), /factor=3|private_literal/);
  write(original.replace('    return', "    warnings.warn('raw_body', DeprecationWarning)\n    return"));
  const warning = await host.deliver(record.key);
  assert.equal(warning.status, 'eligible');
  assert.ok(warning.flags.includes('deprecated'));
  assert.ok(warning.evidence);
  assert.doesNotMatch(JSON.stringify(warning), /raw_body|private_literal/);
});

test('invalid, deleted, ambiguous, oversized and binary sources suppress both example and evidence', async t => {
  const { open, write, source } = fixture(t);
  const host = open();
  await host.remember(record);
  const unavailable = { key: record.key, status: 'unavailable', flags: [] };
  unlinkSync(source);
  assert.deepEqual(await host.deliver(record.key), unavailable);
  for (const text of [
    'def quota(', original + original, original.replace('quota', 'missing'), Buffer.from([0xc3, 0x28]),
    Buffer.from([97, 0, 98]), ' '.repeat(2 * 1024 * 1024 + 1),
  ]) {
    write(text);
    assert.deepEqual(await host.deliver(record.key), unavailable);
  }
  write(original);
  assert.equal((await host.deliver(record.key)).status, 'changed');
});

test('retirement survives a real process restart; explicit reuse of the key cannot restore an old example', t => {
  const { session } = fixture(t);
  const retire = { method: 'retire', params: lookup.params };
  assert.equal(session(insert, retire)[1].result.status, 'retired');
  const next = session(lookup, retire, lookup);
  assert.ok(next.every(r => r.result.status === 'retired'));
  assert.doesNotMatch(JSON.stringify(next), noPayload);
  const example = 'api(batch, cap=new_limit)';
  const [saved, fresh] = session({ method: 'remember', params: { ...record, example } }, lookup);
  assert.equal(saved.result.status, 'recorded');
  assert.equal(fresh.result.example, example);
  assert.doesNotMatch(JSON.stringify([saved, fresh]), noPayload);
});

test('ordinary service, CLI and MCP clients cannot open the private call scope', async t => {
  const { open, repoRoot, dbPath, command } = fixture(t);
  const h = open();
  await h.remember(record);
  h.close();
  assert.throws(() => new WorkspaceMemoryService({ repoRoot, dbPath, scopeId }), { code: 'SCOPE_RESERVED' });
  const cli = command('cli/index.js', ['recall', 'old_marker', '--scope', scopeId, '--json']);
  assert.equal(cli.status, 1);
  assert.equal(cli.stdout, '');
  assert.equal(JSON.parse(cli.stderr).error.code, 'SCOPE_RESERVED');
  const mcp = command('mcp/server.js', ['--scope', scopeId]);
  assert.equal(mcp.status, 1);
  assert.equal(mcp.stdout, '');
  assert.match(mcp.stderr, /private call scope|SCOPE_RESERVED/i);
  assert.doesNotMatch(cli.stderr + mcp.stderr, noPayload);
  const sibling = new WorkspaceMemoryService({ repoRoot, dbPath, scopeId: 'ordinary' });
  try { assert.equal(sibling.status().counts.total, 0); } finally { sibling.close(); }
  assert.equal((await open().deliver(record.key)).status, 'eligible');
});

test('another physical workspace cannot borrow the registry even with identical disk content', async t => {
  const { open, dir, dbPath } = fixture(t);
  const host = open();
  await host.remember(record);
  const repoRoot = join(dir, 'second');
  mkdirSync(repoRoot);
  writeFileSync(join(repoRoot, 'api.py'), original);
  assert.throws(() => new DeliveryHost({ repoRoot, dbPath, python }), { code: 'WORKSPACE_SCOPE_MISMATCH' });
  assert.equal((await host.deliver(record.key)).example, record.example);
});

test('stdio rejects invalid methods, malformed records and sensitive path aliases without raw text', t => {
  const { session, repoRoot } = fixture(t);
  for (const file of ['.env.py', 'secrets.py']) writeFileSync(join(repoRoot, file), original);
  const [malformed, invalid, unknown, hidden, secret, extra, status] = session(
    '{"id":1,"proposed_secret":', { method: 'remember', params: { ...record, example: "api('proposed_secret')" } },
    { method: 'proposed_secret' }, { method: 'current', params: { sourceId: 'symbol:.env.py#quota' } },
    { method: 'remember', params: { ...record, sourceId: 'symbol:secrets.py#quota' } },
    { method: 'deliver', params: { ...lookup.params, extra: 'proposed_secret' } }, { method: 'status' });
  const failures = [malformed, invalid, unknown, hidden, secret, extra];
  assert.deepEqual(failures.map(r => r.error.code),
    ['INVALID_REQUEST', 'INVALID_EXAMPLE', 'UNKNOWN_METHOD', 'INVALID_SOURCE', 'INVALID_SOURCE', 'INVALID_REQUEST']);
  assert.ok(failures.every(r => !r.ok && r.result === undefined));
  assert.doesNotMatch(JSON.stringify(failures), noPayload);
  assert.equal(status.result.ready, true);
});

test('a second link to the source suppresses a prior hit even without a content change', async t => {
  const { open, source, dir } = fixture(t);
  const host = open();
  await host.remember(record);
  try {
    linkSync(source, join(dir, 'alias.py'));
  } catch (err) {
    if (!['EPERM', 'EACCES', 'ENOTSUP'].includes((err as NodeJS.ErrnoException).code ?? '')) throw err;
    t.skip('Temporary hard link unavailable on this host');
    return;
  }
  assert.deepEqual(await host.deliver(record.key), { key: record.key, status: 'unavailable', flags: [] });
});

test('missing Python never falls back to the previous eligible example', async t => {
  const { open, repoRoot, dbPath, dir } = fixture(t);
  await open().remember(record);
  const unavailable = new DeliveryHost({ python: join(dir, 'missing-python.exe'), repoRoot, dbPath });
  try {
    assert.deepEqual(await unavailable.deliver(record.key), { key: record.key, status: 'unavailable', flags: [] });
  } finally { unavailable.close(); }
  assert.equal((await open().deliver(record.key)).status, 'eligible', 'interpreter failure does not invalidate good evidence');
});

test('data mismatch blocks the affected record without echoing or suppressing an independent key', async t => {
  const { open, session } = fixture(t);
  const host = open();
  await host.remember(record);
  await host.remember({ ...record, key: 'sibling', example: 'api(batch, cap=total)' });
  const db = dbOf(host);
  db.prepare("UPDATE claims SET statement='api(proposed_secret)' WHERE statement=?").run(record.example);
  host.close();
  const [broken, intact] = session(lookup, { method: 'deliver', params: { key: 'sibling' } });
  assert.equal(broken.error.code, 'CORRUPT_RECORD');
  assert.doesNotMatch(JSON.stringify(broken), noPayload);
  assert.equal(intact.result.example, 'api(batch, cap=total)');
});

test('withdrawal between reading the file and finishing inspection suppresses the in-flight result', async t => {
  const { open } = fixture(t);
  const owner = open();
  await owner.remember(record);
  const inspector = new PythonInspector(python);
  const waiting = open({
    async inspect(input) {
      const result = await inspector.inspect(input);
      await owner.retire(record.key);
      await owner.remember({ ...record, example: 'api(fresh, cap=new_length)' });
      return result;
    },
    close: () => inspector.close(),
  });
  const result = await waiting.deliver(record.key);
  assert.equal(result.status, 'unavailable');
  assert.doesNotMatch(JSON.stringify(result), /old_marker|new_length|signature/);
  assert.equal((await owner.deliver(record.key)).example, 'api(fresh, cap=new_length)');
});

for (const reuse of [false, true]) {
  test('CAS protects ' + (reuse ? 'retired' : 'new') + ' keys against a competing host', async t => {
    const { open } = fixture(t);
    const other = open();
    if (reuse) {
      await other.remember(record);
      await other.retire(record.key);
    }
    const inspector = new PythonInspector(python);
    const winner = { ...record, example: 'api(winner, cap=amount)' };
    const waiting = open({
      async inspect(input) {
        const result = await inspector.inspect(input);
        if (input.example !== undefined) await other.remember(winner);
        return result;
      },
      close: () => inspector.close(),
    });
    await assert.rejects(waiting.remember({ ...record, example: 'api(loser, cap=amount)' }),
      { code: 'REGISTRATION_CONFLICT' });
    const db = dbOf(other);
    assert.deepEqual(rows(db), reuse
      ? { sources: 2, claims: 2, claims_fts: 2, commands: 5, receipts: 1, keys: 1 } : recorded);
    assert.equal(db.prepare("SELECT count(*) AS n FROM claims WHERE statement LIKE '%loser%'").get()!.n, 0);
    assert.equal((await waiting.deliver(record.key)).example, winner.example);
    await other.retire(record.key);
    assert.equal((await waiting.deliver(record.key)).status, 'retired');
  });
}

test('a source mutation while publishing the pointer rolls back every related row', async t => {
  const { open, write } = fixture(t);
  const host = open();
  const db = dbOf(host);
  let edits = 0;
  db.function('edit_source', () => { edits++; write(drift); return 1; });
  db.exec(`CREATE TEMP TRIGGER alter_during_publish AFTER INSERT ON main.workspace_meta
    WHEN NEW.key LIKE 'call-v1/%' BEGIN SELECT edit_source(); END`);
  await assert.rejects(host.remember(record), { code: 'SOURCE_CHANGED' });
  assert.equal(edits, 1);
  assert.deepEqual(rows(db), empty);
  assert.equal((await open().deliver(record.key)).status, 'not_found');
  db.exec('DROP TRIGGER alter_during_publish');
  write(original);
  assert.equal((await host.remember(record)).status, 'recorded');
  assert.deepEqual(rows(db), recorded);
});

for (const [name, instruction] of [
  ['lost receipt', 'DELETE FROM commands WHERE scope_id=NEW.scope_id;'],
  ['lost FTS row', 'DELETE FROM claims_fts WHERE scope_id=NEW.scope_id;'],
  ['corrupted FTS tokens', "UPDATE claims_fts SET tokens='wrong' WHERE scope_id=NEW.scope_id;"],
  ['pointer silently removed', 'DELETE FROM workspace_meta WHERE scope_id=NEW.scope_id AND key=NEW.key;'],
]) {
  test('registration verifies durable rows before commit: ' + name, async t => {
    const { open } = fixture(t);
    const host = open();
    const db = dbOf(host);
    let activated = 0;
    db.function('mark_event', () => ++activated);
    db.exec(`CREATE TEMP TRIGGER publication_fault AFTER INSERT ON main.workspace_meta
      WHEN NEW.key LIKE 'call-v1/%' BEGIN SELECT mark_event(); ${instruction} END`);
    await assert.rejects(host.remember(record));
    assert.equal(activated, 1, 'the injected failure must occur after pointer publication');
    assert.deepEqual(rows(db), empty);
    assert.equal((await open().deliver(record.key)).status, 'not_found');
    db.exec('DROP TRIGGER publication_fault');
    assert.equal((await host.remember(record)).status, 'recorded');
    assert.deepEqual(rows(db), recorded);
    assert.equal((await open().deliver(record.key)).example, record.example);
  });
}

for (const table of ['commands', 'receipts']) {
  test('silent loss of the ' + table + ' insert cannot partially commit retirement', async t => {
    const { open } = fixture(t);
    const host = open();
    await host.remember(record);
    const db = dbOf(host);
    let activated = 0;
    db.function('mark_event', () => ++activated);
    db.exec(`CREATE TEMP TRIGGER suppress_retire BEFORE INSERT ON main.${table}
      BEGIN SELECT mark_event(); SELECT RAISE(IGNORE); END`);
    await assert.rejects(host.retire(record.key));
    assert.equal(activated, 1);
    assert.deepEqual(rows(db), recorded);
    assert.equal((await open().deliver(record.key)).status, 'eligible');
    db.exec('DROP TRIGGER suppress_retire');
    assert.equal((await host.retire(record.key)).status, 'retired');
    assert.equal((await open().deliver(record.key)).status, 'retired');
    assert.equal(rows(db).commands, 3);
    assert.equal(rows(db).receipts, 1);
  });
}

test('a pattern capture can take over the registered Python binding', async t => {
  const { open, write } = fixture(t);
  const host = open();
  await host.remember(record);
  assert.equal((await host.deliver(record.key, 'repeat')).status, 'eligible');
  write(original + '\nmatch 42:\n    case quota: pass\n');
  const delivered = await host.deliver(record.key, 'repeat');
  const binds = await host.checkCall(record.sourceId, record.example)
    .then(result => result.binds, (error: unknown) => {
      if ((error as { code?: string }).code !== 'AMBIGUOUS_SYMBOL') throw error;
      return false;
    });
  assert.deepEqual({ status: delivered.status, hasExample: !!delivered.example, binds },
    { status: 'unavailable', hasExample: false, binds: false });
});

test('symbol mode observes changes inside a multiline decorator', async t => {
  const { open, write } = fixture(t);
  const decorated = (n: number) => 'from functools import lru_cache\n@lru_cache(\n    maxsize=' + n + ',\n)\n' + original;
  write(decorated(0));
  const host = open();
  await host.remember({ ...record, mode: 'symbol' });
  assert.equal((await host.deliver(record.key, 'repeat')).status, 'eligible');
  write(decorated(10));
  const result = await host.deliver(record.key, 'repeat');
  assert.equal(result.example, undefined);
  assert.notEqual(result.status, 'eligible');
});

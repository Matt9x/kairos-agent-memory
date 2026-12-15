import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { processFailure } from '../evaluation/reproduce.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const name = 'evaluation/reproduction-baseline.json';
const entry = 'evaluation/reproduce.mjs';
const file = 'dist/kairos-lab.html';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const frozen = readFileSync(join(root, name));
const reference = JSON.parse(frozen);
const exec = (workspace, args, cwd = workspace) => spawnSync(process.execPath, [join(workspace, args[0]), ...args.slice(1)], {
  cwd, encoding: 'utf8', timeout: 45000, maxBuffer: 3 * 1024 * 1024,
});
const json = (workspace, ...args) => exec(workspace, [entry, '--json', ...args], tmpdir());
function fixture(t, paths) {
  const dir = mkdtempSync(join(tmpdir(), 'Kairos 临时 克隆 '));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const path of paths) {
    const dest = join(dir, path);
    mkdirSync(dirname(dest), { recursive: true });
    cpSync(join(root, path), dest, { recursive: true });
  }
  return dir;
}

test('the offline entry point checks exact bytes and identifies seven independent origins', () => {
  const artifact = join(root, file);
  const before = existsSync(artifact) ? hash(readFileSync(artifact)) : null;
  const out = json(root);
  assert.equal(out.status, 0, out.stderr);
  const result = JSON.parse(out.stdout);
  assert.equal(result.schema, reference.schema);
  assert.equal(result.matched, 7);
  assert.equal(result.total, 7);
  for (const [i, row] of result.checks.entries()) {
    assert.deepEqual([row.id, row.revision, row.actual, row.expected, row.status], [
      reference.checks[i].id, reference.checks[i].revision, reference.checks[i].sha256,
      reference.checks[i].sha256, 'match',
    ]);
    assert.ok(row.bytes > 0);
  }
  assert.deepEqual(result.checks[1].command, ['node', 'examples/external-caller.mjs']);
  assert.deepEqual(result.checks[4].command, ['node', 'examples/recovery/build.mjs', '--lab']);
  assert.equal(result.checks[4].output, file);
  assert.equal(existsSync(artifact) ? hash(readFileSync(artifact)) : null, before);
  assert.deepEqual(readFileSync(join(root, name)), frozen);
  assert.ok(readFileSync(join(root, 'README.md'), 'utf8').includes('node ' + entry));
});

test('one changed field, a failed runner, a missing fresh artifact and a missing runner stay distinct', t => {
  const dir = fixture(t, ['LICENSE', 'src', 'examples', 'evaluation']);
  const artifact = join(dir, file);
  const build = exec(dir, ['examples/recovery/build.mjs', '--lab']);
  assert.equal(build.status, 0, build.stderr);
  const stale = readFileSync(artifact);
  assert.equal(hash(stale), reference.checks.find(x => x.id === 'lab').sha256);

  const good = exec(dir, ['evaluation/handoff.mjs', '--json']);
  assert.equal(good.status, 0, good.stderr);
  assert.equal(hash(good.stdout), reference.checks[0].sha256);
  const altered = JSON.parse(good.stdout);
  altered.rows[0].recheck.status = 'unchecked';
  const changedBytes = JSON.stringify(altered, null, 2) + '\n';
  const original = changedBytes.replace('"recheck": {\n        "status": "unchecked"', '"recheck": {\n        "status": "checked"');
  assert.equal(original, good.stdout, 'Change exactly one decision field');
  writeFileSync(join(dir, 'evaluation/handoff.mjs'), 'process.stdout.write(' + JSON.stringify(changedBytes) + ');');
  // Matching stdout does not rescue a command which exited nonzero.
  const external = exec(dir,['examples/external-caller.mjs']);
  assert.equal(external.status,0,external.stderr);
  assert.equal(hash(external.stdout),reference.checks[1].sha256);
  writeFileSync(join(dir, 'examples/external-caller.mjs'), 'process.stdout.write('
    + JSON.stringify(external.stdout) + '); process.exitCode = 17;');
  // Even a successful build which prints a valid stale path cannot pass.
  writeFileSync(join(dir, 'examples/recovery/build.mjs'), 'console.log(' + JSON.stringify(artifact) + ');');
  unlinkSync(join(dir, 'evaluation/ranking-stability.mjs'));

  const result = json(dir);
  assert.equal(result.status, 1, result.stderr);
  const { checks, matched, total } = JSON.parse(result.stdout);
  assert.equal(total, 7);
  assert.equal(matched, 3);
  t.diagnostic('isolated faults: exit=' + result.status + ', passed=' + matched + '/' + total + ', ' + checks.map(x => x.id + '=' + x.status).join(', '));
  assert.deepEqual(checks.map(x => x.status), ['digest-mismatch', 'runner-failed', 'match', 'match',
    'missing-artifact', 'match', 'missing-runner']);
  assert.equal(checks[0].actual, hash(changedBytes));
  assert.notEqual(checks[0].actual, checks[0].expected);
  assert.equal(checks[1].exit, 17);
  assert.equal(checks[1].actual, undefined);
  assert.equal(checks[4].actual, undefined);
  assert.deepEqual(readFileSync(artifact), stale);
  assert.deepEqual(readFileSync(join(dir, name)), frozen);
});

test('missing or altered manifest and unsupported flags fail before executing any plan', t => {
  const dir = fixture(t, [entry, name]);
  assert.equal(json(dir, '--update').status, 2);
  const manifest = join(dir, name);
  const bad = [
    reference.checks.slice(1),
    [reference.checks[1], ...reference.checks.slice(1)],
    [{ ...reference.checks[0], command: ['not-a-script'] }, ...reference.checks.slice(1)],
    [{ ...reference.checks[0], sha256: 'unknown' }, ...reference.checks.slice(1)],
  ];
  for (const checks of bad) {
    writeFileSync(manifest, JSON.stringify({ ...reference, checks }));
    const result = json(dir);
    assert.equal(result.status, 2);
    assert.match(JSON.parse(result.stdout).error, /reproduction-baseline/);
    assert.equal(JSON.parse(result.stdout).checks, undefined);
  }
  unlinkSync(manifest);
  assert.equal(json(dir).status, 2);
});

test('an actual timed-out or over-budget child is never treated as a matched output', t => {
  const paused = spawnSync(process.execPath, ['-e', 'setTimeout(() => {}, 5000)'], {
    timeout: 90, killSignal: 'SIGKILL',
  });
  assert.deepEqual(processFailure(paused), { status: 'timeout', code: 'ETIMEDOUT' });
  const large = spawnSync(process.execPath, ['-e', 'process.stdout.write("x".repeat(4096))'], {
    timeout: 3000, maxBuffer: 64,
  });
  assert.deepEqual(processFailure(large), { status: 'output-limit', code: 'ENOBUFS' });
  t.diagnostic('actual child timeout=' + paused.error.code + ' and output limit=' + large.error.code);
});

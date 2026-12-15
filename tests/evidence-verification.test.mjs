import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const name = 'evidence-baseline.json';
const manifest = readFileSync(join(root, 'evaluation', name), 'utf8');
const baseline = JSON.parse(manifest);
const run = (dir, ...extra) => spawnSync(process.execPath, [join(dir, 'verify.mjs'), '--json', ...extra], {
  cwd: tmpdir(), encoding: 'utf8', timeout: 70000,
});
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'kairos-evidence-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const path of ['examples', 'src', 'evaluation']) cpSync(join(root, path), join(dir, path), { recursive: true });
  return join(dir, 'evaluation');
}

test('the offline entry point matches the six independent report digests from another working directory', () => {
  const dir = join(root, 'evaluation');
  const result = run(dir);
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.reference, baseline.reference);
  assert.equal(report.total, 6);
  assert.equal(report.matched, 6);
  assert.ok(readFileSync(join(root, 'README.md'), 'utf8').includes('node evaluation/verify.mjs'));
  for (const [i, { id, protocol, sha256 }] of baseline.checks.entries()) {
    const doc = id === 'source-drift' ? 'REPORT.md' : id.toUpperCase() + '.md';
    assert.ok(readFileSync(join(dir, doc), 'utf8').includes(sha256), doc);
    const { summary, ...row } = report.checks[i];
    assert.deepEqual(row, { id, protocol, expected: sha256, actual: sha256, status: 'match' });
    assert.ok(Object.keys(summary).length);
  }
  const [drift, , window, pairs, edits, index] = report.checks.map(row => row.summary);
  assert.deepEqual(drift['live stale'], { count: 0, total: 11 });
  assert.deepEqual(drift['valid rejected'], { count: 0, total: 17 });
  assert.deepEqual([window['gate3 positions'], window['gate6 positions']], [12, 21]);
  assert.deepEqual(pairs['front empty'], { count: 16, total: 28 });
  assert.deepEqual(edits['live useful missed'], { count: 3, total: 3 });
  assert.deepEqual(index['rechecked new missed'], { count: 1, total: 1 });
  assert.equal(readFileSync(join(dir, name), 'utf8'), manifest);
});

test('one changed decision with unchanged totals fails; later protocols still run and failures expose no summary', t => {
  const dir = fixture(t);
  const script = id => join(dir, id + '.mjs');
  const trace = JSON.parse(execFileSync(process.execPath, [script('source-drift'), '--json']));
  assert.ok(trace.rows[0].returned.kairos.length);
  trace.rows[0].returned.kairos = [];
  writeFileSync(script('source-drift'), 'console.log(' + JSON.stringify(JSON.stringify(trace, null, 2)) + ');');
  writeFileSync(script('reconciliation'), 'console.log("not JSON");');
  writeFileSync(script('ranked-window'), 'console.log(JSON.stringify({protocol:"other/v1"}));');
  unlinkSync(script('paired-budget'));
  writeFileSync(script('neutral-edit'), 'process.exitCode = 17;');
  const result = run(dir);
  assert.equal(result.status, 1);
  const { checks, matched } = JSON.parse(result.stdout);
  assert.equal(matched, 1);
  assert.deepEqual(checks.map(c => c.status),
    ['output-drift', 'invalid-json', 'wrong-protocol', 'missing-runner', 'runner-failed', 'match']);
  assert.notEqual(checks[0].actual, checks[0].expected);
  assert.equal(checks[4].exit, 17);
  assert.ok(checks.slice(0, -1).every(c => !Object.hasOwn(c, 'summary')));
  assert.equal(readFileSync(join(dir, name), 'utf8'), manifest);
});

test('missing, duplicate and unknown entries cannot reduce the suite; there is no baseline update flag', t => {
  const dir = fixture(t);
  const file = join(dir, name);
  assert.equal(run(dir, '--update').status, 2);
  assert.equal(readFileSync(file, 'utf8'), manifest);
  const list = baseline.checks;
  for (const checks of [[], list.slice(1), [list[1], ...list.slice(1)], [{ ...list[0], id: 'unknown' }, ...list.slice(1)]]) {
    writeFileSync(file, JSON.stringify({ ...baseline, checks }));
    const result = run(dir);
    assert.equal(result.status, 2);
    assert.match(JSON.parse(result.stdout).error, /evidence-baseline/);
  }
  unlinkSync(file);
  assert.equal(run(dir).status, 2);
});

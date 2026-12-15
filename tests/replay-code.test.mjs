import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const root = new URL('../', import.meta.url);
const read = path => readFileSync(new URL(path, root), 'utf8');
const script = 'examples/replay-code.mjs';
const run = (...args) => spawnSync(process.execPath, [script, ...args], {
  cwd: root, encoding: 'utf8', timeout: 5000,
});

test('the CLI reproduces all 25 traces captured from the offline page before the CLI existed', () => {
  const { traceSHA256, htmlSha256 } = JSON.parse(read('tests/fixtures/visual-traces.json'));
  assert.equal(Object.keys(traceSHA256).length, 25);
  assert.match(htmlSha256, /^[a-f0-9]{64}$/);
  assert.ok(read('README.md').includes(`node ${script} '#port/2'`));
  for (const [code, captured] of Object.entries(traceSHA256)) {
    const child = run(code);
    assert.equal(child.status, 0, code + ': ' + child.stderr);
    assert.equal(child.stderr, '');
    const result = JSON.parse(child.stdout);
    assert.equal(result.code, code);
    const actual = createHash('sha256').update(JSON.stringify(result.trace)).digest('hex');
    assert.equal(result.traceSHA256, actual, code);
    assert.equal(actual, captured, code);
  }
});

test('the documented example is stable and preserves the separate relevance labels', () => {
  const code = '#relevance/3';
  const guide = read('examples/visual/README.md');
  assert.ok(guide.includes(`node ${script} '${code}'`));
  assert.ok(guide.includes('](../../tests/fixtures/visual-traces.json)'));
  const { stdout } = run(code);
  assert.equal(run(code).stdout, stdout);
  const { trace } = JSON.parse(stdout);
  assert.deepEqual(trace.result.items.map(item => item.id), ['room', 'report']);
  assert.deepEqual(trace.manual.returned, [
    { id: 'room', label: 'unrelated' }, { id: 'report', label: 'relevant' },
  ]);
});

test('noncanonical codes and extra arguments fail without a default trace or input echo', () => {
  for (const args of [
    [], [''], ['#port/02'], ['#port/0'], ['#port/6'], ['#port/1\n'], ['#approval/7'],
    ['#rank/5/4'], ['#rank/4/6'], ['#empty/4'], ['#relevance/5'], ['#%70ort/2'],
    ['#port/1?SECRET'], ['#port/1', '#approval/1'], ['#rank/0/3', '--out', 'SECRET'],
    ['../SECRET'], ['file:///SECRET#port/2'], ['https://example.invalid/SECRET#port/2'],
  ]) {
    const child = run(...args);
    assert.equal(child.status, 1);
    assert.equal(child.stdout, '');
    assert.equal(child.stderr, 'Usage: node examples/replay-code.mjs "<replay-code>"\n');
  }
});

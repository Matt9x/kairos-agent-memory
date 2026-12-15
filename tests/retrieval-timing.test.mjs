import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { testConcurrency } from '../evaluation/retrieval-timing.mjs';

const fixture = fileURLToPath(new URL('fixtures/retrieval-timing-control.mjs', import.meta.url));
function injected(name, status) {
  const child = spawnSync(process.execPath, [fixture, name], { encoding: 'utf8', timeout: 10000 });
  assert.equal(child.status, status, child.stderr);
  const r = JSON.parse(child.stdout);
  assert.equal(r.schema, 'kairos-desktop-timing/v1');
  assert.equal(r.source, 'injected');
  assert.equal(r.runner, 'control');
  assert.equal(r.node, process.version);
  assert.ok(r.availableParallelism >= 1);
  assert.deepEqual(r.belowMs, { p95Ms: 300, rebuildMs: 30000 });
  assert.deepEqual([r.cases, r.iterations, r.samplesPerCell, r.rank95], [16, 3, 48, 46]);
  assert.equal(r.withinBudget, status === 0);
  assert.deepEqual(r.rows.map(row => [row.size, row.mode]),
    [1000, 10000, 50000].flatMap(size => ['lexical', 'device-dense', 'union'].map(mode => [size, mode])));
  assert.ok(r.rows.slice(0, -1).every(row => row.missed.length === 0));
  if (status) assert.match(child.stderr, /desktop synthetic (search|rebuild) budget: 50000 union/);
  return r;
}

test('a slow control exits nonzero and still emits all nine timing cells', () => {
  const fast = injected('fast', 0);
  const slow = injected('slow', 1);
  assert.deepEqual(Object.keys(fast), Object.keys(slow));
  assert.deepEqual(fast.rows.slice(0, -1), slow.rows.slice(0, -1));
  assert.deepEqual(slow.rows.at(-1), {
    size: 50000, mode: 'union', p95Ms: 321.25, rebuildMs: 45, missed: ['p95Ms'],
  });
});

test('desktop thresholds are exclusive; a non-finite reading is marked even after JSON encoding', () => {
  assert.deepEqual(injected('searchEdge', 1).rows.at(-1).missed, ['p95Ms']);
  assert.deepEqual(injected('rebuildEdge', 1).rows.at(-1).missed, ['rebuildMs']);
  const bad = injected('invalid', 1).rows.at(-1);
  assert.equal(bad.p95Ms, null);
  assert.deepEqual(bad.missed, ['p95Ms']);
});

test('runner reports the configured file limit without inferring actual parallel activity', () => {
  assert.equal(testConcurrency([]), 'unknown');
  assert.equal(testConcurrency(['--test-concurrency=0']), 'default');
  assert.equal(testConcurrency(['--test', '--test-concurrency=1']), 1);
  assert.equal(testConcurrency(['--test-concurrency=3']), 3);
});

test('the timing entry rejects unknown options without running a benchmark', () => {
  const cli = fileURLToPath(new URL('../evaluation/retrieval-timing.mjs', import.meta.url));
  const child = spawnSync(process.execPath, [cli, '--json', '--replace'], { encoding: 'utf8', timeout: 5000 });
  assert.equal(child.status, 1);
  assert.equal(child.stdout, '');
  assert.match(child.stderr, /^Usage:/);
});

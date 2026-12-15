import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { read } from '../evaluation/ranked-window-cases.mjs';
import { currentSnapshot } from '../evaluation/ranked-window-snapshot.mjs';
import { replayIds } from '../examples/ranked-input.mjs';
import { recallRanked } from '../examples/ranked-recall.mjs';

const root = new URL('../', import.meta.url);
const script = 'examples/ranked-quickstart.mjs';
const cli = (input, args = ['--stdin']) => spawnSync(process.execPath, [script, ...args], {
  input, cwd: root, encoding: 'utf8', timeout: 5000,
});

function run(ids) {
  const child = cli(JSON.stringify(ids) + '\n');
  assert.equal(child.status, 0, child.stderr);
  assert.equal(child.stderr, '');
  const report = JSON.parse(child.stdout);
  const hits = ids.map(claimId => ({ metadata: { claimId } }));
  const actual = recallRanked(currentSnapshot(), hits, { ...read, limit: 3, candidateBudget: 6 });
  assert.deepEqual(report.result, actual);
  assert.equal(report.fixture, 'synthetic-ranked-window');
  assert.equal(report.supplied, ids.length);
  assert.equal(report.positions.length, actual.examined);
  assert.equal(report.unexamined, ids.length - actual.examined);
  return report;
}

test('the opt-in README order pays for all six positions and keeps first-hit order', () => {
  const ids = ['qa-a', 'missing', 'tests', 'tests', 'report', 'coverage', 'room'];
  const guide = readFileSync(new URL('README.md', root), 'utf8');
  assert.ok(guide.includes(`echo '${JSON.stringify(ids)}' | node ${script} --stdin`));
  const { positions, result } = run(ids);
  assert.deepEqual(positions, ['stale_reference', 'missing', 'returned', 'duplicate', 'returned', 'returned']);
  assert.deepEqual(result.items.map(item => item.id), ['tests', 'report', 'coverage']);
  assert.ok(guide.includes(result.items.map(item => item.id).join(' → ')));
  const moved = run(['room', ...ids.slice(0, -1)]);
  assert.deepEqual(moved.result.items.map(item => item.id), ['room', 'tests', 'report']);
  assert.equal(moved.unexamined, 1);
  const original = cli('not JSON', []);
  assert.equal(original.status, 0);
  assert.equal(original.stdout.trimEnd().split('\n').length, 3);
  assert.ok(guide.includes(original.stdout.trimEnd()));
});

test('empty, exhausted, capped and partial results are distinct, with no tail refill', () => {
  assert.equal(run([]).result.outcome, 'upstream_empty');
  const empty = run(['qa-a', 'qa-a', 'unknown', 'unknown', 'neutral', 'qa-b', 'tests']);
  assert.equal(empty.result.outcome, 'no_eligible_in_window');
  assert.deepEqual(empty.positions, [
    'stale_reference', 'duplicate', 'missing', 'duplicate', 'stale_reference', 'stale_reference',
  ]);
  assert.equal(empty.unexamined, 1);
  const capped = run(['room', 'coverage', 'tests', 'report', 'qa-f', 'report']);
  assert.deepEqual(capped.positions.slice(3), ['over_limit', 'stale_reference', 'duplicate']);
  assert.equal(capped.result.outcome, 'filled');
  const partial = run(['tests', 'tests']);
  assert.equal(partial.result.outcome, 'partial');
  assert.equal(partial.result.examined, 2);
  assert.deepEqual(partial.result.items, [{ id: 'tests', statement: 'Test with Vitest.' }]);
});

test('byte, count and ID length limits are inclusive and apply across chunks', async () => {
  const json = JSON.stringify(['tests', ...Array(15).fill('a'.repeat(32))]);
  const bytes = Buffer.from(json.padEnd(1024));
  const report = await replayIds([bytes.subarray(0, 5), bytes.subarray(5)]);
  assert.equal(report.supplied, 16);
  assert.equal(report.unexamined, 10);
  assert.equal(report.result.examined, 6);
  assert.equal(report.result.items[0].id, 'tests');
  function* oversized() {
    yield bytes;
    yield Buffer.from(' ');
    assert.fail('The reader should stop immediately on overflow');
  }
  await assert.rejects(replayIds(oversized()), /1024 bytes/);
  await assert.rejects(replayIds([Buffer.from(JSON.stringify(Array(17).fill('a')))]), /16 IDs/);
  await assert.rejects(replayIds([Buffer.from(JSON.stringify(['a'.repeat(33)]))]), /short IDs/);
});

test('invalid input, including the unexamined tail, never emits partial results or echoes raw text', () => {
  for (const [input, reason, args] of [
    ['["tests"] SECRET', /JSON array/],
    [Buffer.from([0xff]), /UTF-8/],
    ['{"scope":"SECRET"}', /JSON array/],
    ['["tests","../SECRET"]', /short IDs/],
    ['["tests","do this SECRET"]', /short IDs/],
    ['["tests","room","qa-a","qa-b","qa-c","qa-d",{"approval":"SECRET"}]', /short IDs/],
    [JSON.stringify(Array(17).fill('tests')), /16 IDs/],
    ['["tests"]'.padEnd(1025), /1024 bytes/],
    ['["tests"]', /Usage:/, ['--stdin', 'SECRET.json']],
  ]) {
    const child = cli(input, args);
    assert.equal(child.status, 1);
    assert.equal(child.stdout, '');
    assert.match(child.stderr, reason);
    assert.doesNotMatch(child.stderr, /SECRET|Vitest/);
  }
});

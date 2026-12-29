import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { runDriftReplay, summarizeDrift } from '../examples/drift-replay.js';

const report = runDriftReplay();

test('all arms start with valid hits and run the same eight independent changes', () => {
  const { rows } = report;
  assert.equal(rows.length, 24);
  assert.ok(rows.every(row => row.before === 'hit' && !row.unresolved && row.stable === 'hit'));
  const outcomes = (change: string) => rows.filter(row => row.change === change)
    .map(row => [row.binding, row.truth, row.outcome]);
  const expect = (change: string, truth: string, file: string, single: string, multiple: string) => {
    assert.deepEqual(outcomes(change), [
      ['file', truth, file], ['symbol', truth, single], ['multi', truth, multiple],
    ], change);
  };

  expect('unrelated-edit', 'still-true', 'review', 'hit', 'hit');
  expect('equivalent-refactor', 'still-true', 'review', 'hit', 'review');
  expect('target-change', 'flipped', 'review', 'review', 'review');
  expect('indirect-change', 'flipped', 'review', 'hit', 'review');
  expect('rename', 'flipped', 'review', 'review', 'review');
  expect('old-value-reappears', 'flipped', 'review', 'hit', 'review');
  expect('rollback', 'still-true', 'hit', 'hit', 'hit');
  expect('partial-rule', 'flipped', 'review', 'review', 'review');
  const find = (change: string) => rows.find(row => row.change === change && row.binding === 'multi')!;
  assert.deepEqual(find('rollback').intermediate, ['review']);
  assert.deepEqual(find('old-value-reappears').intermediate, ['review']);
  assert.deepEqual(find('rename').blockers, ['source-invalidated']);
  assert.deepEqual(find('indirect-change').blockers, ['source-digest-mismatch', 'source-version-mismatch']);
});

test('scores distinguish harmful admissions from unnecessary reviews and do not reward silence', () => {
  const { summary } = report;
  assert.deepEqual(summary.map(item => [
    item.binding, item.stalePass.numerator, item.stalePass.denominator,
    item.extraReview.numerator, item.extraReview.denominator, item.silentMisses, item.coverage.rate,
  ]), [
    ['file', 0, 5, 2, 3, 0, 1],
    ['symbol', 2, 5, 0, 3, 0, 1],
    ['multi', 0, 5, 1, 3, 0, 1],
  ]);

  assert.deepEqual(summary.map(item => [item.reviews, item.referencesIfAllRechecked, item.stableRegressions]), [
    [7, 7, 0], [3, 3, 0], [6, 12, 0],
  ]);
  const sparse = summarizeDrift([
    { truth: 'unknown', outcome: 'hit', unresolved: false },
    { truth: 'flipped', outcome: 'review', unresolved: true },
    { truth: 'still-true', outcome: 'miss', unresolved: false },
  ]);
  assert.deepEqual(sparse.coverage, { numerator: 1, denominator: 3, rate: 1 / 3 });
  assert.equal(sparse.unknownTruth, 1);
  assert.equal(sparse.unresolved, 1);
  assert.equal(sparse.silentMisses, 1);
  assert.deepEqual(sparse.stalePass, { numerator: 0, denominator: 0, rate: null });
  assert.equal(summarizeDrift([]).coverage.rate, null);
});

test('controls isolate semantic errors from hidden claims and check a targeted repair', () => {
  const { controls } = report;
  assert.deepEqual(controls.wrongAtWrite, { trueAtWrite: false, grounded: 'hit', strict: 'miss' });
  assert.deepEqual(controls.unverifiedRefresh, { trueAfter: false, before: 'review', after: 'hit' });
  assert.deepEqual(controls.crossScope, { probes: 3, hits: 0, hints: 0, blockers: ['claim-unavailable'] });
  assert.deepEqual(controls.deleted, { cached: 'miss', rebuilt: 'miss', blockers: ['claim-unavailable'] });
  assert.equal(controls.reconciledRollback, 'review');
  assert.deepEqual(controls.localRepair, { trueAfter: true, after: 'hit', stable: 'hit', stableUnchanged: true });
});

test('CLI JSON is reproducible, with no source payload, statement, path, digest or version token', () => {
  const cli = fileURLToPath(new URL('../examples/drift-replay.js', import.meta.url));
  const raw = execFileSync(process.execPath, [cli, '--json'], { encoding: 'utf8' });
  assert.deepEqual(JSON.parse(raw), report);
  assert.doesNotMatch(raw, /(?:\breturns?\b|function |\.js\b|sourceId|sourceDigest|sourceVersion|[a-f0-9]{64}|maxRetries|quota\b|scopeId|claimId)/);
});

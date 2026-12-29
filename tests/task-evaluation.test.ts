import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { evaluateTasks, type TaskRecord } from '../examples/task-evaluation.js';

// All data are generated fixtures, including the kind labels used to exercise
// the stratification and interval branches. No provider or agent is invoked.
function quartet(base: Partial<TaskRecord> = {}): TaskRecord[] {
  return ['none', 'version', 'm4', 'review'].map((arm) => ({
    kind: 'synthetic', repo: 'fixture-private-repo', task: 'fixture-private-task',
    seed: 1, client: 'test', model: 'fixture', budget: 'small-v1', arm,
    delivered: arm === 'version' || arm === 'm4', adopted: arm === 'version',
    misused: arm === 'version', passed: arm !== 'version',
    toolCalls: 3, tokens: 100, latencyMs: 21.5, ...base,
  }));
}

test('all attempts count towards cost per success and optional ablations stay separate', () => {
  const records = [...quartet(), ...quartet({ seed: 2 })];
  records[3]!.tokens = 80;
  Object.assign(records[7]!, { passed: false, tokens: 120, latencyMs: 40 });
  records.push({ ...records[3]!, arm: 'without-hints', passed: false });
  const report = evaluateTasks({ records });
  const group = report.strata[0]!;
  assert.equal(report.gate, 'not-assessed');
  assert.equal(report.records, 9);
  assert.equal(group.completePairs, 2);
  assert.equal(group.arms['without-hints'].missing, 1);
  assert.equal(group.reviewMinus['without-hints'].passed.pairs, 1);
  assert.equal(group.arms.review.passed.rate, 0.5);
  assert.equal(group.arms.review.tokens.total, 200);
  assert.equal(group.arms.review.tokens.perSuccess, 200);
  assert.equal(group.arms.review.toolCalls.perSuccess, 6);
  assert.equal(group.arms.version.tokens.perSuccess, null);
  assert.equal(group.reviewMinus.version.tokenSavingPerSuccessFraction, null);
  assert.equal(group.reviewMinus.none.tokenSavingPerSuccessFraction, -1);
  assert.equal(group.reviewMinus.version.misused.delta, -1);
  assert.equal(group.arms.none.adoptedGivenDelivery.rate, null);
  assert.equal(group.arms.version.adoptedGivenDelivery.rate, 1);
  assert.equal(group.arms.review.latencyMs.p50, 21.5);
  assert.equal(group.arms.review.latencyMs.p95, 40);
  assert.ok(!JSON.stringify(report).includes('fixture-private'));
});

test('missing arms and unknowns remain distinct from observed zeroes and failures', () => {
  const records = [...quartet(), ...quartet({ seed: 2 }).filter((r) => r.arm !== 'version')];
  Object.assign(records[3]!, {
    delivered: true, adopted: null, misused: null, passed: null,
    toolCalls: 0, tokens: null, latencyMs: null,
  });
  Object.assign(records[6]!, { passed: false, toolCalls: null, tokens: 0, latencyMs: null });
  const group = evaluateTasks({ records }).strata[0]!;
  assert.equal(group.pairs, 2);
  assert.equal(group.completePairs, 1);
  assert.deepEqual(group.arms.review.passed, { yes: 0, known: 1, unknown: 1, rate: 0 });
  assert.equal(group.arms.review.adoptedGivenDelivery.rate, null);
  assert.equal(group.arms.review.latencyMs.p50, null);
  assert.equal(group.arms.review.tokens.total, null);
  assert.equal(group.arms.review.tokens.perSuccess, null);
  assert.equal(group.arms.version.missing, 1);
  assert.equal(group.arms.version.tokens.total, null);
  assert.deepEqual(group.reviewMinus.none.passed, { pairs: 0, excluded: 2, repositories: 0, delta: null, ci95: null });
  assert.equal(group.reviewMinus.none.toolCalls.delta, -3);
  assert.equal(group.reviewMinus.none.toolCalls.pairs, 1);
  const absent = evaluateTasks({ records: [records[0]] }).strata[0]!;
  assert.equal(absent.completePairs, 0);
  assert.equal(absent.arms.review.passed.rate, null);
  assert.equal(absent.arms.review.tokens.total, null);
});

test('budget drift, duplicates, malformed values and contradictory outcomes are rejected', () => {
  assert.throws(() => evaluateTasks({ records: [] }), /nonempty/);
  assert.throws(() => evaluateTasks({ records: quartet(), transcript: 'private' }), /records/);
  const original = quartet();
  assert.throws(() => evaluateTasks({ records: [...original, { ...original[0], seed: '1' }] }), /Duplicate/);
  for (const patch of [
    { budget: 'other' }, { kind: 'unspecified' }, { arm: '' }, { seed: null }, { passed: 1 },
    { tokens: -1 }, { toolCalls: 1.5 }, { latencyMs: Infinity }, { misused: true },
    { delivered: false, adopted: true }, { delivered: true, adopted: false, misused: true },
    { transcript: 'private' }, { tokens: undefined },
  ]) {
    assert.throws(() => evaluateTasks({ records: [...original.slice(0, 3), { ...original[3], ...patch }] }));
  }
  assert.throws(() => evaluateTasks({ records: [{ ...original[0], delivered: true }] }), /none/);
});

test('kind, model, client and budget strata never fill each other’s missing arms', () => {
  const records = [
    ...quartet().slice(0, 1),
    ...quartet({ kind: 'internal-agent' }).slice(1),
    ...quartet({ kind: 'external-agent' }).slice(1),
    ...quartet({ model: 'another-model' }).slice(1),
    ...quartet({ client: 'another-client' }).slice(1),
    ...quartet({ budget: 'large', seed: 2 }).slice(1),
  ];
  const report = evaluateTasks({ records });
  assert.equal(report.strata.length, 6);
  assert.ok(report.strata.every((g) => g.completePairs === 0 && g.reviewMinus.none.passed.delta === null));
});

test('repository means get equal weight even when one repository contributes more seeds', () => {
  const records = [1, 2, 3, 4].flatMap((seed) => quartet({ seed, kind: 'internal-agent', repo: seed === 4 ? 'b' : 'a' }));
  for (const row of records) row.passed = row.repo === 'a' ? row.arm === 'review' : row.arm !== 'review';
  const group = evaluateTasks({ records }).strata[0]!;
  assert.equal(group.arms.review.passed.rate, 0.75);
  assert.equal(group.arms.none.passed.rate, 0.25);
  assert.deepEqual(group.reviewMinus.none.passed, { pairs: 4, excluded: 0, repositories: 2, delta: 0, ci95: null });
});

test('cluster interval requires complete informative observations and cannot authorize a gate', () => {
  const records = Array.from({ length: 21 }, (_, i) => quartet({ repo: 'repo-' + i, kind: 'external-agent' })).flat();
  records.forEach((row, i) => { row.passed = row.arm === 'review' && Math.floor(i / 4) < 10; });
  const report = evaluateTasks({ records });
  assert.deepEqual(evaluateTasks({ records: [...records].reverse() }), report);
  assert.equal(report.gate, 'not-assessed');
  const vsNone = report.strata[0]!.reviewMinus.none;
  assert.ok(vsNone.passed.ci95);
  const [lower, upper] = vsNone.passed.ci95;
  assert.ok(0 <= lower && lower < 10 / 21 && 10 / 21 < upper && upper <= 1);
  assert.equal(vsNone.misused.ci95, null);
  const synthetic = evaluateTasks({ records: records.map((r) => ({ ...r, kind: 'synthetic' })) });
  assert.equal(synthetic.strata[0]!.reviewMinus.none.passed.ci95, null);
  records[0]!.passed = null;
  const incomplete = evaluateTasks({ records }).strata[0]!;
  assert.equal(incomplete.reviewMinus.none.passed.repositories, 20);
  assert.equal(incomplete.reviewMinus.none.passed.ci95, null);
});

test('CLI consumes a JSON file and never echoes malformed input or private paths', () => {
  const dir = mkdtempSync(join(tmpdir(), 'kairos-task-'));
  const path = join(dir, 'private-filename.json');
  const cli = fileURLToPath(new URL('../examples/task-evaluation.js', import.meta.url));
  const run = () => spawnSync(process.execPath, [cli, path], { encoding: 'utf8' });
  try {
    writeFileSync(path, '\uFEFF' + JSON.stringify({ records: quartet() }));
    const success = run();
    assert.equal(success.status, 0, success.stderr);
    assert.deepEqual(JSON.parse(success.stdout), evaluateTasks({ records: quartet() }));
    writeFileSync(path, 'invalid-private-contents');
    const failure = run();
    assert.equal(failure.status, 1);
    assert.equal(failure.stdout, '');
    assert.ok(!failure.stderr.includes('private'));
  } finally {
    unlinkSync(path);
    rmdirSync(dir);
  }
});

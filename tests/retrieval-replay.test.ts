import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { runRetrievalReplay, summarizeRetrieval } from '../examples/retrieval-replay.js';

const report = await runRetrievalReplay();

test('each arm sees the same frozen queries and partitions every final nomination once', () => {
  assert.equal(report.rows.length, 99);
  const keys = report.rows.filter(row => row.arm === 'fts').map(row => row.id);
  assert.equal(new Set(keys).size, 33);
  for (const arm of report.summary) {
    const rows = report.rows.filter(row => row.arm === arm.arm);
    assert.deepEqual(rows.map(row => row.id), keys);
    assert.equal(arm.recallAt10.denominator, 27);
    assert.equal(arm.precisionAt5.denominator, 5 * 33);
    assert.equal(arm.noAnswerHits.denominator, 6);
    for (const row of rows) {
      assert.equal(row.nominated, row.ineligible + row.literalRejected + row.delivered);
      assert.equal(row.relevant, row.notNominated + row.relevantLiteralRejected + row.correctAt10);
    }
  }
});

test('more nominations cannot bypass the original literal check', () => {
  const { summary } = report;
  assert.deepEqual(summary.map(s => [s.arm, s.candidateRecall.numerator, s.relevantLiteralRejected]), [
    ['fts', 14.5, 0], ['aliases', 25, 12], ['external', 27, 14],
  ]);
  for (const arm of summary) {
    assert.equal(arm.recallAt10.numerator, 14.5);
    assert.equal(arm.precisionAt5.numerator, 16);
    assert.equal(arm.noAnswerHits.numerator, 1);
    const zh = arm.families.find(item => item.family === 'chinese')!;
    assert.equal(zh.recallAt10.numerator, 2.5);
    assert.equal(zh.recallAt10.denominator, 9);
  }
  const indirect = report.rows.filter(row => row.id === 'retry-count/chinese');
  assert.deepEqual(indirect.map(row => [row.notNominated, row.relevantLiteralRejected, row.delivered]), [
    [1, 0, 0], [0, 1, 0], [0, 1, 0],
  ]);
});

test('fixed external shortlist forces backfill and exercises all five negative controls', () => {
  const rows = report.rows.filter(row => row.arm === 'external');
  for (const row of rows) {
    assert.ok(row.probes >= 2);
    assert.equal(row.nominated, 14);
    assert.equal(row.ineligible, 5);
    assert.equal(row.notNominated, 0);
  }
  const external = report.summary.find(row => row.arm === 'external')!;
  assert.deepEqual(external.blocked, { expired: 33, stale: 33, pending: 33, deleted: 33, foreign: 33 });
  for (const arm of report.summary) {
    assert.ok(arm.staleHints > 0);
    assert.equal(arm.blocked.deleted > 0, true);
    assert.equal(arm.blocked.foreign > 0, arm.arm === 'external');
  }
});

test('no-answer queries remain in precision and omission rates handle empty denominators', () => {
  const missing = summarizeRetrieval(report.rows.filter(row => row.arm === 'fts' && row.family === 'no-answer'));
  assert.deepEqual(missing.noAnswerHits, { numerator: 1, denominator: 6, rate: 1 / 6 });
  assert.equal(missing.precisionAt5.rate, 0);
  assert.equal(missing.precisionAt5.denominator, 30);
  assert.equal(missing.candidateRecall.rate, null);
  assert.equal(missing.recallAt10.rate, null);
  const empty = summarizeRetrieval([]);
  assert.equal(empty.precisionAt5.rate, null);
  assert.equal(empty.noAnswerHits.rate, null);
});

test('CLI emits reproducible aggregate JSON without raw queries, source data or hidden IDs', () => {
  const cli = fileURLToPath(new URL('../examples/retrieval-replay.js', import.meta.url));
  const raw = execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', cli, '--json'], {
    encoding: 'utf8',
  });
  assert.deepEqual(JSON.parse(raw), report);
  assert.doesNotMatch(raw, /CANARY|x-(?:deleted|foreign|stale)|maxRetries|重试间隔|sourceDigest|sourceVersion|claimId|[a-f0-9]{64}/);
});

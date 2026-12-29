import test from 'node:test';
import assert from 'node:assert/strict';
import { measureRanking, runSyntheticDriftRegression } from '../src/core/metrics.js';

test('measureRanking penalizes empty results, duplicates, leakage and high-harm false positives', () => {
  const result = measureRanking([
    { relevantIds: ['a', 'b'], eligibleIds: ['a', 'b', 'c'], highHarmIds: ['leak'], returnedIds: ['a', 'a', 'c', 'leak'], latencyMs: 12 },
    { relevantIds: [], eligibleIds: [], highHarmIds: [], returnedIds: [], latencyMs: 40 },
  ], 80);
  assert.equal(result.recallAt10, 0.5);
  assert.equal(result.precisionAt5, 0.1);
  assert.equal(result.leakCount, 1);
  assert.equal(result.highHarmCount, 1);
  assert.equal(result.p95Ms, 40);
  assert.equal(result.rebuildMs, 80);
});

test('domain-neutral synthetic drift regression keeps stale claims out of hits and reports hints', () => {
  const report = runSyntheticDriftRegression();
  assert.deepEqual(report.beforeDrift.hits.map((hit) => hit.claimId), ['note-1']);
  assert.deepEqual(report.beforeDrift.staleHints, []);

  for (const result of [report.afterDrift, report.afterRebuild]) {
    assert.deepEqual(result.hits, []);
    assert.deepEqual(result.staleHints, [{
      claimId: 'note-1',
      status: 'confirmed',
      blockers: [
        { code: 'source-version-mismatch', sourceId: 'record-1' },
        { code: 'source-digest-mismatch', sourceId: 'record-1' },
      ],
    }]);
  }

  const reconciledClaim = report.reconciled.claims[0]!;
  assert.equal(reconciledClaim.status, 'needs_review');
  assert.equal(reconciledClaim.invalidatedAt, '2026-01-01T00:00:00.000Z');
  assert.deepEqual(reconciledClaim.sources, [{ sourceId: 'record-1', sourceVersion: 'v1', sourceDigest: 'digest-v1' }]);
  assert.equal(report.refreshed.hits.length, 1);

  const { metrics } = report;
  assert.equal(metrics.leakCount, 0);
  assert.equal(metrics.highHarmCount, 0);
  assert.equal(metrics.recallAt10, 1);
  for (const key of ['recallAt10', 'precisionAt5', 'leakCount', 'highHarmCount', 'p95Ms', 'rebuildMs'] as const) {
    assert.ok(Number.isFinite(metrics[key]), key);
  }
});

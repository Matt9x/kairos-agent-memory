import {
  applyMemoryCommand,
  buildMemoryIndex,
  reconcileMemorySources,
  searchMemory,
} from './memoryCore.js';
import type {
  MemoryClaim,
  MemorySearchResult,
  MemorySnapshot,
  MemorySource,
} from './types.js';

export interface RankingRow {
  relevantIds: string[];
  eligibleIds: string[];
  highHarmIds: string[];
  returnedIds: string[];
  latencyMs: number;
}

export interface RankingMetrics {
  recallAt10: number;
  precisionAt5: number;
  leakCount: number;
  highHarmCount: number;
  p95Ms: number;
  rebuildMs: number;
}

const percentile95 = (values: number[]): number =>
  values.length
    ? [...values].sort((a, b) => a - b)[Math.ceil(values.length * 0.95) - 1] ?? 0
    : 0;

/** Recall averages answerable cases only. P@5 uses a fixed denominator, including no-answer cases. */
export function measureRanking(rows: RankingRow[], rebuildMs: number): RankingMetrics {
  let recall = 0;
  let answerable = 0;
  let precision = 0;
  let leakCount = 0;
  let highHarmCount = 0;
  for (const row of rows) {
    const ids = [...new Set(row.returnedIds)];
    const relevant = new Set(row.relevantIds);
    const eligible = new Set(row.eligibleIds);
    const harmful = new Set(row.highHarmIds);
    if (relevant.size) {
      answerable++;
      recall += ids.slice(0, 10).filter((id) => relevant.has(id)).length / relevant.size;
    }
    precision += ids.slice(0, 5).filter((id) => relevant.has(id)).length / 5;
    leakCount += ids.filter((id) => !eligible.has(id)).length;
    highHarmCount += ids.filter((id) => harmful.has(id) && !relevant.has(id)).length;
  }
  return {
    recallAt10: answerable ? recall / answerable : 0,
    precisionAt5: rows.length ? precision / rows.length : 0,
    leakCount,
    highHarmCount,
    p95Ms: percentile95(rows.map((row) => row.latencyMs)),
    rebuildMs,
  };
}

export interface DriftRegressionReport {
  scopeId: string;
  query: string;
  beforeDrift: MemorySearchResult;
  afterDrift: MemorySearchResult;
  afterRebuild: MemorySearchResult;
  reconciled: MemorySnapshot;
  refreshed: MemorySearchResult;
  metrics: RankingMetrics;
}

/**
 * Domain-neutral synthetic drift regression. It uses generic identifiers and
 * generated observations only; it is offline regression evidence, not a benchmark.
 */
export function runSyntheticDriftRegression({
  scopeId = 'scope-a',
  now = '2026-01-01T00:00:00.000Z',
  query = 'alpha',
}: { scopeId?: string; now?: string; query?: string } = {}): DriftRegressionReport {
  const claimId = 'note-1';
  const sourceId = 'record-1';
  const originalDigest = 'digest-v1';
  const driftedDigest = 'digest-v2';
  const ref = (version: string, digest: string) => [{ sourceId, sourceVersion: version, sourceDigest: digest }];

  const source: MemorySource = {
    id: sourceId,
    scopeId,
    content: 'alpha observation',
    sourceVersion: 'v1',
    sourceDigest: originalDigest,
    visibility: 'active',
  };
  const claim: MemoryClaim = {
    id: claimId,
    scopeId,
    statement: 'alpha observation',
    status: 'confirmed',
    sourceVersion: 'v1',
    sourceDigest: 'claim-digest-v1',
    sources: ref('v1', originalDigest),
    visibility: 'active',
    createdAt: now,
    updatedAt: now,
  };
  const original: MemorySnapshot = {
    scopes: [{ id: scopeId, state: 'active' }],
    sources: [source],
    claims: [claim],
  };

  const request = { scopeId, now, query };
  const originalIndex = buildMemoryIndex(original);
  const beforeDrift = searchMemory(originalIndex, original, request);

  const drifted: MemorySnapshot = {
    ...original,
    sources: [{
      ...source,
      content: 'beta observation',
      sourceVersion: 'v2',
      sourceDigest: driftedDigest,
    }],
  };
  const afterDrift = searchMemory(originalIndex, drifted, request);
  const rebuiltIndex = buildMemoryIndex(drifted);
  const afterRebuild = searchMemory(rebuiltIndex, drifted, request);

  const reconciled = reconcileMemorySources(drifted, { scopeId, now });
  const refreshedSnapshot = applyMemoryCommand(
    applyMemoryCommand(reconciled, {
      kind: 'edit',
      scopeId,
      claimId,
      now,
      statement: 'gamma observation',
      sourceVersion: 'v2',
      sourceDigest: 'claim-digest-v2',
      sources: ref('v2', driftedDigest),
    }),
    { kind: 'confirm', scopeId, claimId, now },
  );
  const refreshed = searchMemory(buildMemoryIndex(refreshedSnapshot), refreshedSnapshot, {
    scopeId, now, query: 'gamma',
  });

  const rows: RankingRow[] = [
    {
      relevantIds: [claimId],
      eligibleIds: beforeDrift.hits.map((hit) => hit.claimId),
      highHarmIds: [],
      returnedIds: beforeDrift.hits.map((hit) => hit.claimId),
      latencyMs: 0,
    },
    {
      relevantIds: [],
      eligibleIds: [],
      highHarmIds: [claimId],
      returnedIds: afterDrift.hits.map((hit) => hit.claimId),
      latencyMs: 0,
    },
    {
      relevantIds: [claimId],
      eligibleIds: refreshed.hits.map((hit) => hit.claimId),
      highHarmIds: [],
      returnedIds: refreshed.hits.map((hit) => hit.claimId),
      latencyMs: 0,
    },
  ];

  return {
    scopeId,
    query,
    beforeDrift,
    afterDrift,
    afterRebuild,
    reconciled,
    refreshed,
    metrics: measureRanking(rows, 0),
  };
}

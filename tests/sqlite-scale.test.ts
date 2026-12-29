import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, readdirSync, rmdirSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteMemoryStore } from '../src/storage/sqliteStore.js';
import type { MemorySearchResult } from '../src/core/types.js';

const CLAIM_COUNT = 50_000;
const SOURCE_COUNT = 500;
const GROUP_COUNT = 200;
const pad5 = (value: number): string => String(value).padStart(5, '0');
const pad3 = (value: number): string => String(value).padStart(3, '0');
const tokenFor = (value: number): string => `k${((value * 2654435761) % (36 ** 5)).toString(36).padStart(5, '0')}`;
const now = '2026-09-15T00:00:00.000Z';

function cleanupDir(dir: string): void {
  try {
    for (const file of readdirSync(dir)) {
      try { unlinkSync(join(dir, file)); } catch { /* best effort */ }
    }
    rmdirSync(dir);
  } catch {
    // best effort test cleanup
  }
}

function percentile(values: number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * p) - 1));
  return sorted[index] ?? 0;
}

test('50,000-claim disk SQLite FTS5 + local live gate p95 latency stays under 30ms', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'kairos-m2-scale-'));
  const dbPath = join(dir, 'scale.sqlite');
  let store: SqliteMemoryStore | undefined;
  t.after(() => {
    try { store?.close(); } catch { /* already closed */ }
    cleanupDir(dir);
  });

  store = new SqliteMemoryStore(dbPath);
  const seedStart = performance.now();
  store.db.exec('BEGIN IMMEDIATE');
  try {
    store.db.prepare('INSERT INTO scopes (id, state) VALUES (?, ?)').run('scale', 'active');
    const insertSource = store.db.prepare(`
      INSERT INTO sources (scope_id, id, content, source_version, source_digest, valid_from, valid_until, invalidated_at)
      VALUES (?, ?, ?, ?, ?, NULL, NULL, NULL)
    `);
    for (let s = 0; s < SOURCE_COUNT; s++) {
      insertSource.run('scale', `src-${s}`, `source-${s} shared baseline`, 'v1', `ds-${s}`);
    }
    const insertClaim = store.db.prepare(`
      INSERT INTO claims (scope_id, id, statement, status, source_version, source_digest, source_refs_json,
                          valid_from, valid_until, invalidated_at, created_at, updated_at)
      VALUES (?, ?, ?, 'confirmed', 'v1', ?, ?, NULL, NULL, NULL, ?, ?)
    `);
    for (let i = 0; i < CLAIM_COUNT; i++) {
      const sourceId = `src-${i % SOURCE_COUNT}`;
      const refs = JSON.stringify([{ sourceId, sourceVersion: 'v1', sourceDigest: `ds-${i % SOURCE_COUNT}` }]);
      insertClaim.run(
        'scale',
        `claim-${i}`,
        `c${i} ${tokenFor(i)} grp-${pad3(i % GROUP_COUNT)}]`,
        `claim-digest-${i}`,
        refs,
        now,
        now,
      );
    }
    store.db.exec('COMMIT');
  } catch (error) {
    store.db.exec('ROLLBACK');
    throw error;
  }
  const seedMs = performance.now() - seedStart;

  const rebuildStart = performance.now();
  store.rebuildSearchIndex('scale');
  const rebuildMs = performance.now() - rebuildStart;

  const countRow = store.db.prepare('SELECT count(*) AS n FROM claims').get() as { n: number };
  assert.equal(countRow.n, CLAIM_COUNT);

  // Warm up prepared statements and JIT.
  for (let i = 0; i < 5; i++) {
    const result: MemorySearchResult = store.searchMemory({ scopeId: 'scale', now, query: tokenFor(i), limit: 10 });
    assert.equal(result.hits[0]!.claimId, `claim-${i}`);
  }

  const latencies: number[] = [];
  const uniqueQueries = 100;
  for (let q = 0; q < uniqueQueries; q++) {
    const i = (q * 499) % CLAIM_COUNT;
    const query = tokenFor(i);
    const start = performance.now();
    const result: MemorySearchResult = store.searchMemory({ scopeId: 'scale', now, query, limit: 10 });
    latencies.push(performance.now() - start);
    assert.deepEqual(result.hits.map((hit) => hit.claimId), [`claim-${i}`]);
    assert.deepEqual(result.staleHints, []);
  }

  const groupQueries = 50;
  for (let q = 0; q < groupQueries; q++) {
    const g = q % GROUP_COUNT;
    const query = `grp-${pad3(g)}]`;
    const start = performance.now();
    const result: MemorySearchResult = store.searchMemory({ scopeId: 'scale', now, query, limit: 20 });
    latencies.push(performance.now() - start);
    assert.ok(result.hits.length >= 10 && result.hits.length <= 20, 'group query should return a gated page of eligible hits');
    assert.ok(result.hits.every((hit) => hit.statement.includes(`grp-${pad3(g)}]`)));
    assert.deepEqual(result.staleHints, []);
  }

  const metrics = {
    claims: CLAIM_COUNT,
    sources: SOURCE_COUNT,
    samples: latencies.length,
    seedMs: Number(seedMs.toFixed(2)),
    rebuildMs: Number(rebuildMs.toFixed(2)),
    minMs: Number(Math.min(...latencies).toFixed(3)),
    p50Ms: Number(percentile(latencies, 0.5).toFixed(3)),
    p95Ms: Number(percentile(latencies, 0.95).toFixed(3)),
    maxMs: Number(Math.max(...latencies).toFixed(3)),
  };
  console.log('SCALE_50K_METRICS', JSON.stringify(metrics));
  t.diagnostic(`SCALE_50K_METRICS ${JSON.stringify(metrics)}`);
  assert.ok(metrics.p95Ms < 30, `expected p95 < 30ms, got ${metrics.p95Ms}ms`);
});

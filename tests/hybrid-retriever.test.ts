import assert from 'node:assert/strict';
import test from 'node:test';
import { SqliteMemoryStore } from '../src/storage/sqliteStore.js';
import {
  HybridRetriever,
  SqliteFtsRetriever,
  reciprocalRankFusion,
  type RetrieverPort,
} from '../src/storage/retrieverPort.js';
import type { RetrievalCandidate, RetrieverQuery } from '../src/core/types.js';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Row = Record<string, any>;

const now = '2026-09-15T00:00:00.000Z';
const before = '2026-09-14T00:00:00.000Z';

class StaticRetriever implements RetrieverPort {
  readonly calls: RetrieverQuery[] = [];
  readonly candidates: RetrievalCandidate[];

  constructor(candidates: RetrievalCandidate[], method = 'vector') {
    this.candidates = candidates.map((candidate) => ({
      ...candidate,
      method: candidate.method || method,
    }));
  }

  async retrieve(request: RetrieverQuery): Promise<RetrievalCandidate[]> {
    this.calls.push(request);
    return this.candidates.slice(0, request.limit).map((candidate) => ({ ...candidate }));
  }
}

function insertScope(store: SqliteMemoryStore, id: string): void {
  store.db.prepare('INSERT INTO scopes (id, state) VALUES (?, ?)').run(id, 'active');
}

function insertSource(store: SqliteMemoryStore, row: Row): void {
  store.db.prepare(`
    INSERT INTO sources (scope_id, id, content, source_version, source_digest, valid_from, valid_until, invalidated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(row.scope_id, row.id, row.content, row.source_version, row.source_digest, row.valid_from ?? null, row.valid_until ?? null, row.invalidated_at ?? null);
}

function insertClaim(store: SqliteMemoryStore, row: Row): void {
  store.db.prepare(`
    INSERT INTO claims (scope_id, id, statement, status, source_version, source_digest, source_refs_json,
                        valid_from, valid_until, invalidated_at, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    row.scope_id, row.id, row.statement, row.status ?? 'confirmed', row.source_version ?? 'v1',
    row.source_digest ?? `claim-${row.id}`, JSON.stringify(row.sources), row.valid_from ?? null,
    row.valid_until ?? null, row.invalidated_at ?? null, row.created_at ?? before, row.updated_at ?? before,
  );
}

function buildFixture(): SqliteMemoryStore {
  const store = new SqliteMemoryStore(':memory:');
  insertScope(store, 'a');
  insertScope(store, 'b');
  insertSource(store, { scope_id: 'a', id: 's1', content: 'alpha tea fts source', source_version: 'v1', source_digest: 'd1' });
  insertSource(store, { scope_id: 'a', id: 's2', content: 'alpha tea drifted source', source_version: 'v1', source_digest: 'd2' });
  insertSource(store, { scope_id: 'b', id: 'sb', content: 'alpha tea foreign canary', source_version: 'v1', source_digest: 'db' });

  const refS1 = [{ sourceId: 's1', sourceVersion: 'v1', sourceDigest: 'd1' }];
  const refS2 = [{ sourceId: 's2', sourceVersion: 'v1', sourceDigest: 'd2' }];
  insertClaim(store, { scope_id: 'a', id: 'c-eligible', statement: 'alpha tea eligible', sources: refS1 });
  insertClaim(store, { scope_id: 'a', id: 'c-fts2', statement: 'alpha tea second', sources: refS1 });
  insertClaim(store, { scope_id: 'a', id: 'c-drift', statement: 'alpha tea drifted', sources: refS2 });
  insertClaim(store, { scope_id: 'a', id: 'c-expired', statement: 'alpha tea expired', sources: refS1, valid_until: before });
  insertClaim(store, { scope_id: 'a', id: 'c-candidate', statement: 'alpha tea candidate', sources: refS1, status: 'candidate' });
  insertClaim(store, { scope_id: 'a', id: 'c-hidden', statement: 'alpha tea hidden', sources: refS1 });
  insertClaim(store, { scope_id: 'b', id: 'c-foreign', statement: 'alpha tea foreign', sources: [{ sourceId: 'sb', sourceVersion: 'v1', sourceDigest: 'db' }] });

  store.db.prepare('INSERT INTO receipts (scope_id, id, status, targets_json) VALUES (?, ?, ?, ?)').run(
    'a', 'hide-c-hidden', 'trashed', JSON.stringify([{ table: 'claims', id: 'c-hidden' }]),
  );

  // Drift source s2 outside the normal write path, then rebuild derived FTS.
  store.db.prepare(`
    UPDATE sources SET content = 'alpha tea coffee source', source_version = 'v2', source_digest = 'd2new'
    WHERE scope_id = 'a' AND id = 's2'
  `).run();
  store.rebuildSearchIndex();
  return store;
}

const externalCandidates: RetrievalCandidate[] = [
  { claimId: 'c-expired', score: 0.99, method: 'vector' },
  { claimId: 'c-foreign', score: 0.98, method: 'vector' },
  { claimId: 'c-drift', score: 0.97, method: 'vector' },
  { claimId: 'c-eligible', score: 0.96, method: 'vector' },
  { claimId: 'c-candidate', score: 0.95, method: 'vector' },
  { claimId: 'c-hidden', score: 0.94, method: 'vector' },
];

test('reciprocal rank fusion computes deterministic RRF scores and order', async () => {
  const store = new SqliteMemoryStore(':memory:');
  try {
    insertScope(store, 'r');
    insertSource(store, { scope_id: 'r', id: 'sr', content: 'rrf', source_version: 'v1', source_digest: 'dr' });
    for (const id of ['a', 'b', 'c', 'd']) {
      insertClaim(store, {
        scope_id: 'r', id, statement: 'rrf alpha', sources: [{ sourceId: 'sr', sourceVersion: 'v1', sourceDigest: 'dr' }],
      });
    }
    store.rebuildSearchIndex();

    const first = new StaticRetriever([
      { claimId: 'a', score: 3, method: 'm1' },
      { claimId: 'b', score: 2, method: 'm1' },
      { claimId: 'c', score: 1, method: 'm1' },
    ]);
    const second = new StaticRetriever([
      { claimId: 'c', score: 0.9, method: 'm2' },
      { claimId: 'b', score: 0.8, method: 'm2' },
      { claimId: 'd', score: 0.7, method: 'm2' },
    ]);
    const k = 60;
    const fused = reciprocalRankFusion([first.candidates, second.candidates], k);
    assert.deepEqual(fused.map((candidate) => candidate.claimId), ['c', 'b', 'a', 'd']);
    const score = (id: string) => fused.find((candidate) => candidate.claimId === id)!.score;
    assert.ok(Math.abs(score('c') - (1 / 63 + 1 / 61)) < 1e-12);
    assert.ok(Math.abs(score('b') - (1 / 62 + 1 / 62)) < 1e-12);
    assert.ok(Math.abs(score('a') - 1 / 61) < 1e-12);
    assert.ok(Math.abs(score('d') - 1 / 63) < 1e-12);

    const hybrid = new HybridRetriever({ store, retrievers: [first, second], rrfK: k });
    const result = await hybrid.search({ scopeId: 'r', now, query: 'alpha', limit: 10, flags: { retrievalMode: 'hybrid' } });
    assert.deepEqual(result.hits.map((hit) => hit.claimId), ['c', 'b', 'a', 'd']);
    assert.deepEqual(result.staleHints, []);
  } finally {
    store.close();
  }
});

test('hybrid FTS5 + external vector retriever fuses by RRF and blocks every illegal candidate', async () => {
  const store = buildFixture();
  try {
    const fts = new SqliteFtsRetriever(store);
    const external = new StaticRetriever(externalCandidates);
    const hybrid = new HybridRetriever({ store, ftsRetriever: fts, externalRetriever: external });
    const query = 'alpha tea';
    const limit = 10;

    const ftsCandidates = await fts.retrieve({ scopeId: 'a', query, limit });
    const fused = reciprocalRankFusion([ftsCandidates, external.candidates], 60);
    const legal = new Set(['c-eligible', 'c-fts2']);
    const expectedHitIds = fused.map((candidate) => candidate.claimId).filter((id) => legal.has(id));
    assert.ok(expectedHitIds.includes('c-eligible'));
    assert.ok(expectedHitIds.includes('c-fts2'));

    const result = await hybrid.search({ scopeId: 'a', now, query, limit });
    assert.deepEqual(result.hits.map((hit) => hit.claimId), expectedHitIds);
    assert.ok(result.hits.every((hit) => legal.has(hit.claimId)));
    for (const illegal of ['c-expired', 'c-foreign', 'c-drift', 'c-candidate', 'c-hidden']) {
      assert.equal(result.hits.some((hit) => hit.claimId === illegal), false, `${illegal} leaked into hits`);
    }
    assert.deepEqual(result.staleHints, [
      {
        claimId: 'c-drift',
        status: 'confirmed',
        blockers: [
          { code: 'source-version-mismatch', sourceId: 's2' },
          { code: 'source-digest-mismatch', sourceId: 's2' },
        ],
      },
      { claimId: 'c-expired', status: 'confirmed', blockers: [{ code: 'claim-expired' }] },
    ]);
    assert.ok(!result.staleHints.some((hint) => ['c-foreign', 'c-candidate', 'c-hidden'].includes(hint.claimId)));
    assert.deepEqual(external.calls[0], { scopeId: 'a', query, limit });
  } finally {
    store.close();
  }
});

test('ProtocolFlags select fts5, external, hybrid and gate modes', async () => {
  const store = buildFixture();
  try {
    const fts = new SqliteFtsRetriever(store);
    const external = new StaticRetriever(externalCandidates);
    const hybrid = new HybridRetriever({ store, ftsRetriever: fts, externalRetriever: external });
    const query = 'alpha tea';
    const limit = 10;

    const ftsCandidates = await fts.retrieve({ scopeId: 'a', query, limit });
    const legal = new Set(['c-eligible', 'c-fts2']);

    // Mode: fts5 only
    const ftsResult = await hybrid.search({ scopeId: 'a', now, query, limit, flags: { retrievalMode: 'fts5' } });
    assert.deepEqual(
      ftsResult.hits.map((hit) => hit.claimId),
      ftsCandidates.map((candidate) => candidate.claimId).filter((id) => legal.has(id)),
    );
    assert.deepEqual(ftsResult.staleHints.map((hint) => hint.claimId), ['c-drift', 'c-expired']);

    // Mode: external only (vector recall is deliberately polluted)
    const externalResult = await hybrid.search({ scopeId: 'a', now, query, limit, flags: { retrievalMode: 'external' } });
    assert.deepEqual(externalResult.hits.map((hit) => hit.claimId), ['c-eligible']);
    assert.deepEqual(externalResult.staleHints.map((hint) => hint.claimId), ['c-drift', 'c-expired']);

    // Gate mode: fail-closed suppresses hints but keeps identical gated hits.
    const defaultResult = await hybrid.search({ scopeId: 'a', now, query, limit });
    const noHints = await hybrid.search({ scopeId: 'a', now, query, limit, flags: { gateMode: 'fail-closed' } });
    assert.deepEqual(noHints.hits, defaultResult.hits);
    assert.deepEqual(noHints.staleHints, []);

    // Gate mode: off is benchmark-ablation only and demonstrably leaks illegal candidates.
    const ungated = await hybrid.search({ scopeId: 'a', now, query, limit, flags: { gateMode: 'off' } });
    const leaked = new Set(ungated.hits.map((hit) => hit.claimId));
    for (const illegal of ['c-expired', 'c-foreign', 'c-drift', 'c-candidate', 'c-hidden']) {
      assert.ok(leaked.has(illegal), `gate-off ablation should expose ${illegal}`);
    }
    assert.deepEqual(ungated.staleHints, []);

    // Invalid mode and unconfigured external mode fail closed.
    await assert.rejects(
      hybrid.search({ scopeId: 'a', now, query, limit, flags: { retrievalMode: 'bogus' as any } }),
      /Invalid retrieval mode/,
    );
    const noExternal = new HybridRetriever({ store });
    await assert.rejects(
      noExternal.search({ scopeId: 'a', now, query, limit, flags: { retrievalMode: 'external' } }),
      /not configured/,
    );

    // Constructor-level flags work as defaults and are overridden per request.
    const ftsDefault = new HybridRetriever({ store, flags: { retrievalMode: 'fts5', gateMode: 'fail-closed' } });
    const ftsDefaultResult = await ftsDefault.search({ scopeId: 'a', now, query, limit });
    assert.deepEqual(ftsDefaultResult.hits.map((hit) => hit.claimId), ftsResult.hits.map((hit) => hit.claimId));
    assert.deepEqual(ftsDefaultResult.staleHints, []);
    const overridden = await ftsDefault.search({ scopeId: 'a', now, query, limit, flags: { gateMode: 'fail-closed-with-hints' } });
    assert.deepEqual(overridden.staleHints.map((hint) => hint.claimId), ['c-drift', 'c-expired']);
  } finally {
    store.close();
  }
});

test('adaptive backfill prevents eligible memory from being starved by blocked retriever candidates', async () => {
  const store = new SqliteMemoryStore(':memory:');
  try {
    insertScope(store, 'h');
    insertSource(store, { scope_id: 'h', id: 's1', content: 'alpha shared', source_version: 'v1', source_digest: 'd1' });
    const refs = [{ sourceId: 's1', sourceVersion: 'v1', sourceDigest: 'd1' }];
    const blocked: RetrievalCandidate[] = [];
    for (let i = 0; i < 40; i += 1) {
      const id = `c-expired-${String(i).padStart(2, '0')}`;
      insertClaim(store, {
        scope_id: 'h', id, statement: 'alpha expired candidate', sources: refs, valid_until: before,
      });
      blocked.push({ claimId: id, score: 1 - i * 0.001, method: 'vector' });
    }
    insertClaim(store, { scope_id: 'h', id: 'c-valid', statement: 'alpha valid memory', sources: refs });
    store.rebuildSearchIndex('h');
    const external = new StaticRetriever([...blocked, { claimId: 'c-valid', score: 0.1, method: 'vector' }]);
    const hybrid = new HybridRetriever({ store, externalRetriever: external });

    const externalOnly = await hybrid.search({
      scopeId: 'h', now, query: 'alpha', limit: 1, flags: { retrievalMode: 'external' },
    });
    assert.deepEqual(externalOnly.hits.map((hit) => hit.claimId), ['c-valid']);
    assert.equal(external.calls[0]!.limit, 1, 'first retriever call still starts at the requested limit');
    assert.ok(external.calls.length > 1, 'saturated window with zero hits must trigger backfill');

    const reused = new StaticRetriever([...blocked, { claimId: 'c-valid', score: 0.1, method: 'vector' }]);
    const hybridFused = new HybridRetriever({ store, externalRetriever: reused });
    const fused = await hybridFused.search({ scopeId: 'h', now, query: 'alpha', limit: 1 });
    assert.deepEqual(fused.hits.map((hit) => hit.claimId), ['c-valid']);
    assert.ok(fused.staleHints.some((hint) => hint.claimId === 'c-expired-00'));
    assert.ok(!fused.hits.some((hit) => hit.claimId.startsWith('c-expired')));
  } finally {
    store.close();
  }
});

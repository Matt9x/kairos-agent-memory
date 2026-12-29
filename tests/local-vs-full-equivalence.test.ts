import assert from 'node:assert/strict';
import test from 'node:test';
import { SqliteMemoryStore } from '../src/storage/sqliteStore.js';
import { ftsTokensForText } from '../src/storage/tokenizer.js';
import { buildMemoryIndex, searchMemory } from '../src/core/memoryCore.js';
import type {
  ClaimStatus,
  HistoricalSourceRef,
  MemoryClaim,
  MemorySnapshot,
  MemorySource,
  SourceDigest,
} from '../src/core/types.js';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Row = Record<string, any>;

const now = '2026-09-15T00:00:00.000Z';
const before = '2026-09-14T00:00:00.000Z';
const future = '2026-09-16T00:00:00.000Z';

const scopeRows: Row[] = [
  { id: 'a', state: 'active' },
  { id: 'b', state: 'active' },
];

const sourceRows: Row[] = [
  { scope_id: 'a', id: 's1', content: 'tea morning routine', source_version: 'v1', source_digest: 'd1', valid_from: null, valid_until: null, invalidated_at: null },
  { scope_id: 'a', id: 's2', content: 'alpha beta drift', source_version: 'v1', source_digest: 'd2', valid_from: null, valid_until: null, invalidated_at: null },
  { scope_id: 'a', id: 's3', content: 'expired source tea', source_version: 'v1', source_digest: 'd3', valid_from: null, valid_until: before, invalidated_at: null },
  { scope_id: 'a', id: 's4', content: 'hidden source tea', source_version: 'v1', source_digest: 'd4', valid_from: null, valid_until: null, invalidated_at: null },
  { scope_id: 'a', id: 's5', content: 'verifyToken auth_middleware src/auth.ts', source_version: 'v1', source_digest: 'd5', valid_from: null, valid_until: null, invalidated_at: null },
  { scope_id: 'a', id: 's6', content: '周末一起散步喝茶', source_version: 'v1', source_digest: 'd6', valid_from: null, valid_until: null, invalidated_at: null },
  { scope_id: 'b', id: 's1', content: 'foreign canary secret tea', source_version: 'v1', source_digest: 'db1', valid_from: null, valid_until: null, invalidated_at: null },
  { scope_id: 'b', id: 'sb', content: 'foreign code verifyToken', source_version: 'v1', source_digest: 'db2', valid_from: null, valid_until: null, invalidated_at: null },
];

const ref = (sourceId: string, sourceVersion: string, sourceDigest: SourceDigest = 'd') => ({
  sourceId, sourceVersion, sourceDigest,
});
const refsJson = (...items: HistoricalSourceRef[]) => JSON.stringify(items);

function claimRow(
  scopeId: string,
  id: string,
  statement: string,
  sourceRefsJson: string,
  patch: Row = {},
): Row {
  return {
    scope_id: scopeId,
    id,
    statement,
    status: 'confirmed',
    source_version: 'v1',
    source_digest: `claim-${id}`,
    source_refs_json: sourceRefsJson,
    valid_from: null,
    valid_until: null,
    invalidated_at: null,
    created_at: before,
    updated_at: before,
    ...patch,
  };
}

const claimRows: Row[] = [
  claimRow('a', 'c-healthy', 'tea morning routine', refsJson(ref('s1', 'v1', 'd1'))),
  claimRow('a', 'c-drift', 'alpha drift claim', refsJson(ref('s2', 'v1', 'd2'))),
  claimRow('a', 'c-reconciled', 'alpha reconciled', refsJson(ref('s2', 'v1', 'd2')), { status: 'needs_review', invalidated_at: before }),
  claimRow('a', 'c-expired-claim', 'tea expired window', refsJson(ref('s1', 'v1', 'd1')), { valid_until: before }),
  claimRow('a', 'c-not-yet', 'tea future window', refsJson(ref('s1', 'v1', 'd1')), { valid_from: future }),
  claimRow('a', 'c-invalidated', 'tea invalidated', refsJson(ref('s1', 'v1', 'd1')), { invalidated_at: before }),
  claimRow('a', 'c-source-expired', 'tea source expired', refsJson(ref('s3', 'v1', 'd3'))),
  claimRow('a', 'c-hidden', 'tea hidden claim', refsJson(ref('s1', 'v1', 'd1'))),
  claimRow('a', 'c-hidden-source', 'tea hidden source', refsJson(ref('s4', 'v1', 'd4'))),
  claimRow('a', 'c-trashed', 'tea trashed', refsJson(ref('s1', 'v1', 'd1')), { status: 'trashed' }),
  claimRow('a', 'c-purged', 'tea purged', refsJson(ref('s1', 'v1', 'd1')), { status: 'purged' }),
  claimRow('a', 'c-candidate', 'tea candidate', refsJson(ref('s1', 'v1', 'd1')), { status: 'candidate' }),
  claimRow('a', 'c-malformed-empty', 'tea malformed empty', '[]'),
  claimRow('a', 'c-malformed-json', 'tea malformed json', 'not-json'),
  claimRow('a', 'c-malformed-dup', 'tea malformed dup', refsJson(ref('s1', 'v1', 'd1'), ref('s1', 'v1', 'd1'))),
  claimRow('a', 'c-code', 'verifyToken auth_middleware src/auth.ts', refsJson(ref('s5', 'v1', 'd5'))),
  claimRow('a', 'c-chinese', '她喜欢喝茶 周末一起散步', refsJson(ref('s6', 'v1', 'd6'))),
  claimRow('a', 'c-source-only', 'unrelated statement', refsJson(ref('s5', 'v1', 'd5'))),
  claimRow('a', 'c-boundary-from', 'tea boundary from', refsJson(ref('s1', 'v1', 'd1')), { valid_from: now, valid_until: future }),
  claimRow('a', 'c-digest-drift', 'tea digest drift', refsJson(ref('s1', 'v1', 'wrong-digest'))),
  claimRow('a', 'c-missing-source', 'tea missing source', refsJson(ref('s-missing', 'v1', 'dm'))),
  claimRow('b', 'b-only', 'tea foreign scope', refsJson(ref('s1', 'v1', 'db1'))),
  claimRow('b', 'b-code', 'verifyToken foreign code', refsJson(ref('sb', 'v1', 'db2'))),
];

const receiptRows: Row[] = [
  { scope_id: 'a', id: 'r-hide-claim', status: 'trashed', targets_json: JSON.stringify([{ table: 'claims', id: 'c-hidden' }]) },
  { scope_id: 'a', id: 'r-hide-source', status: 'deleting', targets_json: JSON.stringify([{ table: 'sources', id: 's4' }]) },
];

const hiddenClaimIds = new Set(['c-hidden']);
const hiddenSourceIds = new Set(['s4']);

function parseRefsLoose(json: string): HistoricalSourceRef[] {
  try {
    const parsed: unknown = JSON.parse(json);
    return Array.isArray(parsed) ? parsed as HistoricalSourceRef[] : [];
  } catch {
    return [];
  }
}

function fullSnapshotFor(scopeId: string, driftedS2: boolean): MemorySnapshot {
  const sources: MemorySource[] = sourceRows
    .filter((row) => row.scope_id === scopeId)
    .filter((row) => !(scopeId === 'a' && hiddenSourceIds.has(row.id)))
    .map((row) => ({
      id: row.id,
      scopeId,
      content: scopeId === 'a' && row.id === 's2' && driftedS2 ? 'beta new' : row.content,
      sourceVersion: scopeId === 'a' && row.id === 's2' && driftedS2 ? 'v2' : row.source_version,
      sourceDigest: scopeId === 'a' && row.id === 's2' && driftedS2 ? 'd2new' : row.source_digest,
      visibility: 'active',
      validFrom: row.valid_from ?? null,
      validUntil: row.valid_until ?? null,
      invalidatedAt: row.invalidated_at ?? null,
    }));
  const claims: MemoryClaim[] = claimRows
    .filter((row) => row.scope_id === scopeId)
    .filter((row) => !(scopeId === 'a' && hiddenClaimIds.has(row.id)))
    .map((row) => ({
      id: row.id,
      scopeId,
      statement: row.statement,
      status: row.status as ClaimStatus,
      sourceVersion: row.source_version,
      sourceDigest: row.source_digest,
      sources: parseRefsLoose(row.source_refs_json),
      visibility: 'active',
      validFrom: row.valid_from ?? null,
      validUntil: row.valid_until ?? null,
      invalidatedAt: row.invalidated_at ?? null,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }));
  return { scopes: scopeRows.map((row) => ({ id: row.id, state: row.state })), sources, claims };
}

function seed(store: SqliteMemoryStore): void {
  store.db.exec('BEGIN IMMEDIATE');
  try {
    const insertScope = store.db.prepare('INSERT INTO scopes (id, state) VALUES (?, ?)');
    for (const row of scopeRows) insertScope.run(row.id, row.state);
    const insertSource = store.db.prepare(`
      INSERT INTO sources (scope_id, id, content, source_version, source_digest, valid_from, valid_until, invalidated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const row of sourceRows) {
      insertSource.run(row.scope_id, row.id, row.content, row.source_version, row.source_digest, row.valid_from, row.valid_until, row.invalidated_at);
    }
    const insertClaim = store.db.prepare(`
      INSERT INTO claims (scope_id, id, statement, status, source_version, source_digest, source_refs_json,
                          valid_from, valid_until, invalidated_at, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const row of claimRows) {
      insertClaim.run(
        row.scope_id, row.id, row.statement, row.status, row.source_version, row.source_digest,
        row.source_refs_json, row.valid_from, row.valid_until, row.invalidated_at, row.created_at, row.updated_at,
      );
    }
    const insertReceipt = store.db.prepare('INSERT INTO receipts (scope_id, id, status, targets_json) VALUES (?, ?, ?, ?)');
    for (const row of receiptRows) insertReceipt.run(row.scope_id, row.id, row.status, row.targets_json);
    store.db.exec('COMMIT');
  } catch (error) {
    store.db.exec('ROLLBACK');
    throw error;
  }
  store.rebuildSearchIndex();
}

const sortedHits = (result: { hits: Array<{ claimId: string }> }) =>
  [...result.hits].sort((a, b) => a.claimId.localeCompare(b.claimId, 'en'));

test('local candidate gate matches full-snapshot kernel on a complex drifted dataset with stale FTS rows', () => {
  const store = new SqliteMemoryStore(':memory:');
  try {
    seed(store);

    // Simulate a canonical source drift outside the store: triggers mark the
    // derived FTS index stale; the next query must refresh it before retrieving.
    store.db.prepare(`
      UPDATE sources SET content = 'beta new', source_version = 'v2', source_digest = 'd2new'
      WHERE scope_id = 'a' AND id = 's2'
    `).run();
    const staleState = store.db.prepare(
      "SELECT canonical_rev, indexed_rev FROM search_index_state WHERE scope_id = 'a'",
    ).get() as { canonical_rev: number; indexed_rev: number };
    assert.ok(staleState.canonical_rev > staleState.indexed_rev, 'canonical change should mark FTS stale');

    // Force a refresh, then deliberately pollute the derived FTS table with
    // stale/bogus rows that now belong to trashed or non-existent claims.
    store.searchFtsCandidates('a', 'tea', 1);
    const maxRow = (store.db.prepare('SELECT COALESCE(MAX(rowid), 0) AS m FROM claims_fts').get() as { m: number }).m;
    const insertBogus = store.db.prepare(
      'INSERT INTO claims_fts (rowid, scope_id, claim_id, tokens) VALUES (?, ?, ?, ?)',
    );
    insertBogus.run(maxRow + 1000, 'a', 'c-trashed', ftsTokensForText('phantom tea trashed'));
    insertBogus.run(maxRow + 1001, 'a', 'c-ghost', ftsTokensForText('phantom tea ghost'));
    const freshState = store.db.prepare(
      "SELECT canonical_rev, indexed_rev FROM search_index_state WHERE scope_id = 'a'",
    ).get() as { canonical_rev: number; indexed_rev: number };
    assert.equal(freshState.canonical_rev, freshState.indexed_rev);

    const queries = [
      'tea', 'morning', 'alpha', 'new', 'expired window', 'hidden claim', 'hidden source',
      'verifyToken', 'auth_middleware', 'src/auth.ts', '喝茶', '散步', '茶', '周末',
      'boundary', 'digest drift', 'missing source', 'phantom', 'nonexistent', 'tea morning',
      'trashed purged candidate', 'malformed',
    ];

    const snapshotA = fullSnapshotFor('a', true);
    const fullIndexA = buildMemoryIndex(snapshotA);
    for (const query of queries) {
      const local = store.searchMemory({
        scopeId: 'a', now, query, limit: 100,
        flags: { gateMode: 'fail-closed-with-hints' },
      });
      const full = searchMemory(fullIndexA, snapshotA, { scopeId: 'a', now, query, limit: 100 });
      assert.deepEqual(local.staleHints, full.staleHints, `staleHints mismatch for query ${query}`);
      assert.deepEqual(sortedHits(local), sortedHits(full), `hits mismatch for query ${query}`);

      // Fail-closed mode suppresses hints while keeping identical gated hits.
      const noHints = store.searchMemory({
        scopeId: 'a', now, query, limit: 100,
        flags: { gateMode: 'fail-closed' },
      });
      assert.deepEqual(noHints.staleHints, []);
      assert.deepEqual(sortedHits(noHints), sortedHits(full));
    }

    // Cross-scope isolation: scope b never leaks scope a rows and vice versa.
    const snapshotB = fullSnapshotFor('b', false);
    const fullIndexB = buildMemoryIndex(snapshotB);
    for (const query of ['tea', 'foreign', 'verifyToken', 'alpha', '喝茶']) {
      const localB = store.searchMemory({ scopeId: 'b', now, query, limit: 100 });
      const fullB = searchMemory(fullIndexB, snapshotB, { scopeId: 'b', now, query, limit: 100 });
      assert.deepEqual(localB.staleHints, fullB.staleHints, `scope b staleHints mismatch for ${query}`);
      assert.deepEqual(sortedHits(localB), sortedHits(fullB), `scope b hits mismatch for ${query}`);
    }

    // Explicit assertions for the zero-dirty-read invariants.
    const localTea = store.searchMemory({ scopeId: 'a', now, query: 'tea', limit: 100 });
    const hitIds = new Set(localTea.hits.map((hit) => hit.claimId));
    for (const illegal of ['c-drift', 'c-expired-claim', 'c-source-expired', 'c-hidden', 'c-hidden-source', 'c-trashed', 'c-purged', 'c-candidate', 'c-malformed-empty', 'c-malformed-json', 'c-malformed-dup', 'b-only']) {
      assert.equal(hitIds.has(illegal), false, `${illegal} must not leak into hits`);
    }
    assert.ok(!localTea.staleHints.some((hint) => ['c-hidden', 'c-trashed', 'c-purged', 'c-candidate', 'b-only'].includes(hint.claimId)));
  } finally {
    store.close();
  }
});

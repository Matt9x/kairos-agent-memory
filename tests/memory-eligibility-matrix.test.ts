import assert from 'node:assert/strict';
import test from 'node:test';
import {
  applyMemoryCommand,
  buildMemoryIndex,
  explainMemoryEligibility,
  filterEligibleClaimIds,
  previewMemoryReconciliation,
  reconcileMemorySources,
  searchMemory,
} from '../src/core/memoryCore.js';
import type {
  ClaimStatus,
  HistoricalSourceRef,
  MemoryClaim,
  MemorySnapshot,
  MemorySource,
  SourceDigest,
  VisibilityState,
} from '../src/core/types.js';

const now = '2026-09-09T00:00:00.000Z';
const before = '2026-09-08T23:59:59.999Z';
const after = '2026-09-09T00:00:00.001Z';
const request = { now, scopeId: 'a', claimId: 'c', query: 'tea', ids: ['absent', 'c', 'c'] };
const scopes = ['a', 'b'].map((id) => ({ id, state: 'active' }));
const common = { scopeId: 'a', visibility: 'active' as VisibilityState, sourceVersion: 'v1', sourceDigest: 'd1' as SourceDigest };
const first: MemorySource = { ...common, id: 's1', content: 'Observation one' };
const second: MemorySource = { ...common, id: 's2', content: 'Observation two' };
const refs: HistoricalSourceRef[] = [first, second].map(({ id, sourceVersion, sourceDigest }) => ({
  sourceId: id, sourceVersion, sourceDigest,
}));
const claim: MemoryClaim = {
  ...common,
  id: 'c',
  status: 'confirmed',
  statement: 'tea',
  sources: refs,
  createdAt: before,
  updatedAt: before,
};
const oldIndex = buildMemoryIndex({ scopes, claims: [claim], sources: [first, second] });

const STALE_BLOCKER_CODES = new Set([
  'claim-not-confirmed',
  'claim-invalidated',
  'claim-not-yet-valid',
  'claim-expired',
  'claim-invalid-window',
  'source-unavailable',
  'source-invalidated',
  'source-not-yet-valid',
  'source-expired',
  'source-invalid-window',
  'source-version-mismatch',
  'source-digest-mismatch',
]);

// Labels are independent of the implementation. Only the second source varies
// so that checking just the first matching reference cannot satisfy the test.
const states: ClaimStatus[] = ['candidate', 'confirmed', 'needs_review', 'superseded', 'archived', 'trashed', 'purged', 'unknown' as ClaimStatus];
const claimCases: Array<[Record<string, unknown>, boolean]> = [
  [{}, true], [{ validFrom: now, validUntil: after }, true], [{ validFrom: before, validUntil: null }, true],
  [{ validUntil: now }, false], [{ validFrom: after }, false], [{ invalidatedAt: before }, false],
  [{ validFrom: 'bad' }, false], [{ sourceDigest: '' }, false], [{ sourceVersion: '' }, false], [{ statement: ' ' }, false],
];
const sourceCases: Array<[Record<string, unknown> | null, boolean]> = [
  [{}, true], [{ validFrom: now, validUntil: after }, true], [{ validUntil: after }, true],
  [null, false], [{ invalidatedAt: before }, false], [{ visibility: 'trashed' }, false], [{ scopeId: 'b' }, false],
  [{ validFrom: after }, false], [{ validUntil: now }, false], [{ validUntil: 'bad' }, false],
  [{ sourceVersion: 'v2' }, false], [{ sourceDigest: null }, false], [{ sourceDigest: 'd2' }, false],
  [{ sourceDigest: undefined }, false], [{ content: '' }, false], [{ invalidatedAt: '' }, false],
];
const refCases: Array<[unknown, boolean]> = [
  [refs, true],
  [[...refs, refs[1]], false],
  [[refs[0], { ...refs[1], sourceDigest: undefined }], false],
  [[], false],
];

const visibilityScopes = ['a', 'b'].flatMap((scopeId) =>
  (['active', 'trashed'] as VisibilityState[]).map((visibility) => ({ scopeId, visibility })));
const evidenceCases = sourceCases.flatMap(([patch, sourceOK]) => {
  const current = patch ? [first, { ...second, ...patch } as MemorySource] : [first];
  return refCases.map(([sources, refsOK]) => ({ sources, current, evidenceOK: sourceOK && refsOK }));
});

function* scenarios() {
  for (const status of states) {
    for (const scope of visibilityScopes) {
      for (const [fields, claimOK] of claimCases) {
        for (const { sources, current, evidenceOK } of evidenceCases) {
          const row = { ...claim, status, ...scope, ...fields, sources } as MemoryClaim;
          yield { row, current, claimOK, evidenceOK };
        }
      }
    }
  }
}

test('live gates, confirmation, stale hints and review agree with independently labelled combinations', (t) => {
  let checked = 0;
  for (const { row, current, claimOK, evidenceOK } of scenarios()) {
    const state: MemorySnapshot = { scopes, claims: [row], sources: current };
    const original = JSON.stringify(state);
    const visible = row.scopeId === 'a' && row.visibility === 'active';
    const eligible = visible && row.status === 'confirmed' && claimOK && evidenceOK;
    const reviewable = ['candidate', 'confirmed', 'needs_review'].includes(row.status);
    const change = visible && reviewable && !evidenceOK && !(row.status === 'needs_review' && row.invalidatedAt);
    try {
      const decision = explainMemoryEligibility(state, request);
      assert.equal(decision.eligible, eligible);
      assert.equal(decision.blockers.length === 0, eligible);
      assert.deepEqual(filterEligibleClaimIds(state, request), eligible ? ['c'] : []);
      for (const index of [oldIndex, buildMemoryIndex(state)]) {
        const result = searchMemory(index, state, request);
        assert.equal(result.hits.length, Number(eligible));

        const staleStatus = row.status === 'confirmed'
          || (row.status === 'needs_review' && row.invalidatedAt != null);
        const candidateMatch = row.statement === 'tea';
        const expectHint = visible
          && staleStatus
          && candidateMatch
          && decision.blockers.some((blocker) => STALE_BLOCKER_CODES.has(blocker.code));
        const expectedHints = expectHint
          ? [{ claimId: 'c', status: row.status, blockers: decision.blockers }]
          : [];
        assert.deepEqual(result.staleHints, expectedHints);

        // Non-disclosure: hints expose only claimId/status/blockers, never payload fields.
        for (const hint of result.staleHints) {
          assert.deepEqual(Object.keys(hint).sort(), ['blockers', 'claimId', 'status']);
          for (const blocker of hint.blockers) {
            assert.ok(Object.keys(blocker).every((key) => key === 'code' || key === 'sourceId'));
          }
          const serialized = JSON.stringify(hint);
          assert.ok(!serialized.includes('tea'));
          assert.ok(!serialized.includes('Observation'));
          assert.ok(!serialized.includes('d1') && !serialized.includes('d2'));
          assert.ok(!serialized.includes('v1') && !serialized.includes('v2'));
        }
      }
      assert.equal(previewMemoryReconciliation(state, request).length, Number(change));
      const next = reconcileMemorySources(state, request);
      assert.equal(next.claims[0]!.status, change ? 'needs_review' : row.status);
      assert.equal(next.claims[0]!.invalidatedAt, row.invalidatedAt ?? (change ? now : undefined));
      assert.deepEqual(next.claims[0]!.sources, row.sources);
      assert.deepEqual(previewMemoryReconciliation(next, request), []);
      if (visible && ['candidate', 'needs_review'].includes(row.status)) {
        const confirm = () => applyMemoryCommand(state, { ...request, kind: 'confirm' } as never);
        if (claimOK && evidenceOK) assert.equal(confirm().claims[0]!.status, 'confirmed');
        else assert.throws(confirm, /source or validity/);
      }
      assert.equal(JSON.stringify(state), original);
    } catch (cause) {
      throw new Error(`Synthetic case ${checked + 1} failed: ${original}`, { cause });
    }
    checked++;
  }
  assert.equal(checked, 20480);
  t.diagnostic(`Checked ${checked} synthetic combinations`);
});

test('grounded proposals cannot bypass the live eligibility gate; strict never auto-confirms', () => {
  const ensure = (snapshot: MemorySnapshot) => JSON.stringify(snapshot);
  const health = (patch: Partial<MemorySource> = {}): MemorySnapshot => ({
    scopes: [{ id: 'a', state: 'active' }],
    sources: [{ id: 's1', scopeId: 'a', content: 'observation', sourceVersion: 'v1', sourceDigest: 'd1', visibility: 'active', ...patch }],
    claims: [],
  });
  const propose = (snapshot: MemorySnapshot, overrides: Record<string, unknown> = {}) => ({
    kind: 'propose_claim' as const,
    scopeId: 'a',
    now,
    claimId: 'p1',
    statement: 'tea',
    sourceVersion: 'v1',
    sourceDigest: 'c1',
    sources: [{ sourceId: 's1', sourceVersion: 'v1', sourceDigest: 'd1' }],
    confirmationPolicy: 'grounded' as const,
    ...overrides,
  });

  const healthy = health();
  const before = ensure(healthy);
  const grounded = applyMemoryCommand(healthy, propose(healthy));
  assert.equal(grounded.claims[0]!.status, 'confirmed');
  assert.equal(ensure(healthy), before);

  const strict = applyMemoryCommand(healthy, propose(healthy, { claimId: 'p2', confirmationPolicy: undefined }));
  assert.equal(strict.claims.find((row) => row.id === 'p2')!.status, 'candidate');
  const defaultStrict = propose(healthy, { claimId: 'p3' });
  delete (defaultStrict as Record<string, unknown>).confirmationPolicy;
  assert.equal(applyMemoryCommand(healthy, defaultStrict).claims.find((row) => row.id === 'p3')!.status, 'candidate');

  const blockedSnapshots: Array<MemorySnapshot> = [
    health({ sourceVersion: 'v2', sourceDigest: 'd2' }),
    health({ sourceDigest: null }),
    health({ validUntil: now }),
    health({ validFrom: after }),
    health({ invalidatedAt: before }),
    health({ visibility: 'deleting' }),
    health({ scopeId: 'b' }),
    { scopes: [{ id: 'a', state: 'active' }], sources: [], claims: [] },
  ];
  for (const snapshot of blockedSnapshots) {
    assert.equal(groundedProposalResult(snapshot, propose), 'rejected');
  }

  // Claim-level validity and malformed payloads are also fail-closed.
  assert.equal(groundedProposalResult(healthy, propose, { validUntil: now }), 'rejected');
  assert.equal(groundedProposalResult(healthy, propose, { validFrom: after }), 'rejected');
  assert.equal(groundedProposalResult(healthy, propose, { statement: ' ' }), 'rejected');
  assert.equal(groundedProposalResult(healthy, propose, { sourceVersion: '' }), 'rejected');
  assert.equal(groundedProposalResult(healthy, propose, { sourceDigest: ' ' }), 'rejected');
  assert.equal(groundedProposalResult(healthy, propose, { sources: [] }), 'rejected');
  assert.equal(groundedProposalResult(healthy, propose, { sources: [{ sourceId: 's1', sourceVersion: 'v1' }] }), 'rejected');
  assert.equal(groundedProposalResult(healthy, propose, { confirmationPolicy: 'yolo' }), 'rejected');
  assert.equal(groundedProposalResult(healthy, propose, { claimId: '' }), 'rejected');
});

function groundedProposalResult(
  snapshot: MemorySnapshot,
  makeCommand: (snapshot: MemorySnapshot, overrides?: Record<string, unknown>) => unknown,
  overrides: Record<string, unknown> = {},
): 'accepted' | 'rejected' {
  const before = JSON.stringify(snapshot);
  try {
    applyMemoryCommand(snapshot, makeCommand(snapshot, overrides) as never);
    assert.equal(JSON.stringify(snapshot), before);
    return 'accepted';
  } catch (error) {
    assert.equal(JSON.stringify(snapshot), before);
    assert.ok(error instanceof Error);
    return 'rejected';
  }
}

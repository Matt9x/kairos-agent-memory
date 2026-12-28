import assert from 'node:assert/strict';
import test from 'node:test';
import {
  applyMemoryCommand, buildMemoryIndex, explainMemoryEligibility, filterEligibleClaimIds,
  previewMemoryReconciliation, reconcileMemorySources, searchMemory,
} from '../src/features/memory/memoryCore.mjs';

const now = '2026-09-09T00:00:00.000Z';
const before = '2026-09-08T23:59:59.999Z';
const after = '2026-09-09T00:00:00.001Z';
const request = { now, relationshipId: 'a', claimId: 'c', query: 'tea', ids: ['absent', 'c', 'c'] };
const relationships = ['a', 'b'].map((id) => ({ id, state: 'active' }));
const common = { relationshipId: 'a', visibility: 'active', sourceVersion: 'v1', sourceDigest: 'd1' };
const first = { ...common, id: 's1', content: 'Observation one' };
const second = { ...common, id: 's2', content: 'Observation two' };
const refs = [first, second].map(({ id, sourceVersion, sourceDigest }) => ({ sourceId: id, sourceVersion, sourceDigest }));
const claim = { ...common, id: 'c', status: 'confirmed', statement: 'tea', sources: refs, createdAt: before, updatedAt: before };
const oldIndex = buildMemoryIndex({ relationships, claims: [claim], sources: [first, second] });

// Labels are independent of the implementation. Only the second source varies
// so that checking just the first matching reference cannot satisfy the test.
const states = ['candidate', 'confirmed', 'needs_review', 'superseded', 'archived', 'trashed', 'purged', 'unknown'];
const claimCases = [
  [{}, true], [{ validFrom: now, validUntil: after }, true], [{ validFrom: before, validUntil: null }, true],
  [{ validUntil: now }, false], [{ validFrom: after }, false], [{ invalidatedAt: before }, false],
  [{ validFrom: 'bad' }, false], [{ sourceDigest: '' }, false], [{ sourceVersion: '' }, false], [{ statement: ' ' }, false],
];
const sourceCases = [
  [{}, true], [{ validFrom: now, validUntil: after }, true], [{ validUntil: after }, true],
  [null, false], [{ invalidatedAt: before }, false], [{ visibility: 'trashed' }, false], [{ relationshipId: 'b' }, false],
  [{ validFrom: after }, false], [{ validUntil: now }, false], [{ validUntil: 'bad' }, false],
  [{ sourceVersion: 'v2' }, false], [{ sourceDigest: null }, false], [{ sourceDigest: 'd2' }, false],
  [{ sourceDigest: undefined }, false], [{ content: '' }, false], [{ invalidatedAt: '' }, false],
];
const refCases = [
  [refs, true], [[...refs, refs[1]], false], [[refs[0], { ...refs[1], sourceDigest: undefined }], false], [[], false],
];

const scopes = ['a', 'b'].flatMap((relationshipId) =>
  ['active', 'trashed'].map((visibility) => ({ relationshipId, visibility })));
const evidenceCases = sourceCases.flatMap(([patch, sourceOK]) => {
  const current = patch ? [first, { ...second, ...patch }] : [first];
  return refCases.map(([sources, refsOK]) => ({ sources, current, evidenceOK: sourceOK && refsOK }));
});

function* scenarios() {
  for (const status of states) {
    for (const scope of scopes) {
      for (const [fields, claimOK] of claimCases) {
        for (const { sources, current, evidenceOK } of evidenceCases) {
          const row = { ...claim, status, ...scope, ...fields, sources };
          yield { row, current, claimOK, evidenceOK };
        }
      }
    }
  }
}

test('live gates, confirmation and review agree with independently labelled combinations', (t) => {
  let checked = 0;
  for (const { row, current, claimOK, evidenceOK } of scenarios()) {
    const state = { relationships, claims: [row], sources: current };
    const original = JSON.stringify(state);
    const visible = row.relationshipId === 'a' && row.visibility === 'active';
    const eligible = visible && row.status === 'confirmed' && claimOK && evidenceOK;
    const reviewable = ['candidate', 'confirmed', 'needs_review'].includes(row.status);
    const change = visible && reviewable && !evidenceOK && !(row.status === 'needs_review' && row.invalidatedAt);
    try {
      const decision = explainMemoryEligibility(state, request);
      assert.equal(decision.eligible, eligible);
      assert.equal(decision.blockers.length === 0, eligible);
      assert.deepEqual(filterEligibleClaimIds(state, request), eligible ? ['c'] : []);
      assert.equal(searchMemory(oldIndex, state, request).length, Number(eligible));
      assert.equal(searchMemory(buildMemoryIndex(state), state, request).length, Number(eligible));
      assert.equal(previewMemoryReconciliation(state, request).length, Number(change));
      const next = reconcileMemorySources(state, request);
      assert.equal(next.claims[0].status, change ? 'needs_review' : row.status);
      assert.equal(next.claims[0].invalidatedAt, row.invalidatedAt ?? (change ? now : undefined));
      assert.deepEqual(next.claims[0].sources, row.sources);
      assert.deepEqual(previewMemoryReconciliation(next, request), []);
      if (visible && ['candidate', 'needs_review'].includes(row.status)) {
        const confirm = () => applyMemoryCommand(state, { ...request, kind: 'confirm' });
        if (claimOK && evidenceOK) assert.equal(confirm().claims[0].status, 'confirmed');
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

import {
  applyMemoryCommand, filterEligibleClaimIds, reconcileMemorySources,
} from '../src/features/memory/memoryCore.mjs';

// The retriever supplies IDs in relevance order, not text to inject into a prompt.
// Use a validated snapshot with unique IDs, read at the time of the query.
export function recall(snapshot, rankedIds, { relationshipId, now }) {
  const allowed = filterEligibleClaimIds(snapshot, { relationshipId, now, ids: rankedIds });
  const current = new Map(snapshot.claims
    .filter(claim => claim.relationshipId === relationshipId)
    .map(claim => [claim.id, claim.statement]));
  return allowed.map(id => current.get(id));
}

// Two synthetic project notes. The caller owns versions and digests.
// Here null means no digest is provided; the writer must bump the version on change.
const relationshipId = 'example-project';
export const scope = { relationshipId, now: '2026-09-15T00:00:00.000Z' };
export const rankedIds = ['port', 'tests'];
const source = (id, sourceVersion, content) => ({
  id, relationshipId, content, sourceVersion, sourceDigest: null, visibility: 'active',
});
const ref = row => ({
  sourceId: row.id, sourceVersion: row.sourceVersion, sourceDigest: row.sourceDigest,
});
const claim = (id, row) => ({
  id, relationshipId, statement: row.content, sources: [ref(row)],
  sourceVersion: 'claim-1', sourceDigest: null, status: 'candidate', visibility: 'active',
  createdAt: scope.now, updatedAt: scope.now,
});
const confirm = (state, claimId) => applyMemoryCommand(state, { ...scope, claimId, kind: 'confirm' });

export function* walkthrough() {
  const service = source('service-guide', 'v1', 'Use port 3000.');
  const tests = source('test-guide', 'v1', 'Test with Vitest.');
  const initial = {
    relationships: [{ id: relationshipId, state: 'active' }],
    sources: [service, tests],
    claims: [claim('port', service), claim('tests', tests)],
  };
  const confirmed = confirm(confirm(initial, 'port'), 'tests');
  yield ['Initial', confirmed];

  // Only the service guide changes. Do not rewrite the claim's historical ref.
  const revised = source('service-guide', 'v2', 'Use port 8080.');
  const changed = { ...confirmed, sources: [revised, tests] };
  yield ['Source changed', changed];

  const review = reconcileMemorySources(changed, scope);
  yield ['Reconciled', review];

  // The caller reviews the change, then explicitly updates and confirms the claim.
  const refreshed = applyMemoryCommand(review, {
    ...scope, kind: 'edit', claimId: 'port', statement: revised.content,
    sourceVersion: 'claim-2', sourceDigest: null, sources: [ref(revised)],
  });
  yield ['Refreshed', refreshed];
  yield ['Reconfirmed', confirm(refreshed, 'port')];
}

// A second fixture: deployment guidance depends on BOTH the guide and an
// approval record. Source validity can change even if the version does not.
// This only models memory eligibility; no operation is authorized or executed.
export const deploymentIds = ['deploy', 'tests'];
export function* deploymentWalkthrough() {
  const guide = source('guide', 'v1', 'Deploy build 42.');
  const approval = source('approval', 'v1', 'Build 42 approved.');
  const tests = source('test-guide', 'v1', 'Test with Vitest.');
  const deploy = { ...claim('deploy', guide), sources: [ref(guide), ref(approval)] };
  const initial = {
    relationships: [{ id: relationshipId, state: 'active' }],
    sources: [guide, approval, tests],
    claims: [deploy, claim('tests', tests)],
  };
  const confirmed = confirm(confirm(initial, 'deploy'), 'tests');
  yield ['Initial', confirmed];

  const revoked = { ...approval, invalidatedAt: scope.now };
  const changed = { ...confirmed, sources: [guide, revoked, tests] };
  yield ['Approval revoked', changed];

  const review = reconcileMemorySources(changed, scope);
  yield ['Reconciled', review];

  // The caller supplies a fresh approval, not a mutation of the old claim.
  const replacement = source('approval', 'v2', 'Build 42 reapproved.');
  const renewed = { ...review, sources: [guide, replacement, tests] };
  yield ['New approval', renewed];

  const refreshed = applyMemoryCommand(renewed, {
    ...scope, kind: 'edit', claimId: 'deploy', statement: guide.content,
    sourceVersion: 'claim-2', sourceDigest: null, sources: [ref(guide), ref(replacement)],
  });
  yield ['Refreshed', refreshed];
  yield ['Reconfirmed', confirm(refreshed, 'deploy')];
}

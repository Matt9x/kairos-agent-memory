import { filterEligibleClaimIds } from '../src/features/memory/memoryCore.mjs';

// The host supplies one validated, current snapshot and hits in rank order.
// Only metadata.claimId crosses the retrieval boundary, never cached text.
export function recallRanked(snapshot, hits, { relationshipId, now, candidateBudget, limit }) {
  if (!Array.isArray(hits)) throw new TypeError('Expected an array of ranked hits');
  if (!Number.isInteger(candidateBudget) || !Number.isInteger(limit)
      || limit < 1 || candidateBudget < limit || candidateBudget > 100) {
    throw new RangeError('Expected integer counts: 1 <= limit <= candidateBudget <= 100');
  }

  // Charge positions before dropping bad or duplicate IDs. Never fetch more.
  const examined = Math.min(hits.length, candidateBudget);
  const ids = [];
  for (let i = 0; i < examined; i++) {
    const id = hits[i]?.metadata?.claimId;
    if (typeof id === 'string' && id.trim()) ids.push(id);
  }

  // A duplicate canonical ID is ambiguous, unlike a repeated search hit.
  const claims = new Map(snapshot.claims.map(c => [c.id, c]));
  if (claims.size !== snapshot.claims.length
      || new Set(snapshot.sources.map(s => s.id)).size !== snapshot.sources.length) {
    throw new Error('Duplicate canonical claim or source ID');
  }
  const allowed = filterEligibleClaimIds(snapshot, { relationshipId, now, ids });
  const items = allowed.slice(0, limit).map(id => ({ id, statement: claims.get(id).statement }));

  let outcome = 'filled';
  if (!examined) outcome = 'upstream_empty';
  else if (!items.length) outcome = 'no_eligible_in_window';
  else if (items.length < limit) outcome = 'partial';
  return { outcome, limit, candidateBudget, examined, items };
}

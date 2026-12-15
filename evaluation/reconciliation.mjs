import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import {
  applyMemoryCommand, filterEligibleClaimIds, reconcileMemorySources,
} from '../src/features/memory/memoryCore.mjs';
import {
  cases, claims, confirmedAt, neutral, rankedIds, readAt, sources,
} from './reconciliation-cases.mjs';

const relationshipId = 'release';
const read = { relationshipId, now: readAt };
const phases = ['before', 'after'];
const policies = ['statusOnly', 'kairos'];
const ref = ({ id, sourceVersion, sourceDigest }) => ({ sourceId: id, sourceVersion, sourceDigest });

function confirmedSnapshot() {
  const initial = {
    relationships: [{ id: relationshipId, state: 'active' }],
    sources: Object.entries(sources).map(([id, row]) => ({ id, relationshipId, visibility: 'active', ...row })),
    claims: claims.map(({ id, statement, requires }) => ({
      id, statement, relationshipId, status: 'candidate', visibility: 'active',
      sourceVersion: 'c1', sourceDigest: null, createdAt: confirmedAt, updatedAt: confirmedAt,
      sources: requires.map(sourceId => ref({ id: sourceId, ...sources[sourceId] })),
    })),
  };
  return rankedIds.reduce((state, claimId) => applyMemoryCommand(state, {
    relationshipId, now: confirmedAt, kind: 'confirm', claimId,
  }), initial);
}

function compare(snapshot) {
  // Both arms receive the same two ranked IDs and the very same snapshot.
  // The local ablation reads current claim status but never reads source rows.
  assert.deepEqual(snapshot.claims.map(c => c.id), rankedIds, 'candidate identity changed');
  const status = Object.fromEntries(snapshot.claims.map(c => [c.id, c.status]));
  return {
    status,
    statusOnly: rankedIds.filter(id => status[id] === 'confirmed'),
    kairos: filterEligibleClaimIds(snapshot, { ...read, ids: rankedIds }),
  };
}

export function runReconciliationCase({ change }) {
  const initial = confirmedSnapshot();
  for (const id of Object.keys(change)) assert.ok(Object.hasOwn(sources, id), id);
  const current = {
    ...initial,
    sources: initial.sources.filter(s => change[s.id] !== null)
      .map(s => ({ ...s, ...change[s.id] })),
  };
  const sourceInputs = structuredClone(current.sources);
  const historicalRefs = structuredClone(initial.claims.map(c => c.sources));
  const before = compare(current);
  const reviewed = reconcileMemorySources(current, read);
  const after = compare(reviewed);
  assert.deepEqual(reviewed.sources, sourceInputs, 'source inputs changed between reads');
  assert.deepEqual(reviewed.claims.map(c => c.sources), historicalRefs,
    'reconciliation rewrote historical references');
  return { before, after };
}

export function score(rows, phase, policy) {
  let blocked = 0, staleReturned = 0, valid = 0, validRejected = 0;
  for (const row of rows) {
    const hits = row[phase][policy];
    for (const ids of [row.eligible, hits]) {
      assert.deepEqual(ids, rankedIds.filter(id => ids.includes(id)), row.id + ': invalid IDs or order');
    }
    for (const id of rankedIds) {
      if (row.eligible.includes(id)) {
        valid++;
        if (!hits.includes(id)) validRejected++;
      } else {
        blocked++;
        if (hits.includes(id)) staleReturned++;
      }
    }
  }
  return { staleReturned, blocked, validRejected, valid };
}

export function evaluate() {
  const rows = cases.map(fixture => ({ ...fixture, ...runReconciliationCase(fixture) }));
  const scores = {};
  const probe = { ...neutral, ...runReconciliationCase(neutral) };
  for (const phase of phases) {
    scores[phase] = {};
    probe[phase].equivalentKept = {};
    for (const policy of policies) {
      scores[phase][policy] = score(rows, phase, policy);
      probe[phase].equivalentKept[policy] = probe[phase][policy].includes(probe.equivalentTarget);
    }
  }
  return {
    protocol: 'synthetic-reconciliation-lag/v2',
    input: { confirmedAt, readAt, rankedIds, sources, claims },
    rows, scores, neutral: probe,
  };
}

function print({ rows, scores, neutral: probe }) {
  console.log('Synthetic source changes | ' + rows.length + ' scenarios | same ranked IDs before and after reconciliation');
  console.log('Reconciliation  Policy       Stale returned    Valid rejected');
  for (const phase of phases) {
    for (const policy of policies) {
      const s = scores[phase][policy];
      const stale = s.staleReturned + '/' + s.blocked;
      console.log(phase.padEnd(16) + policy.padEnd(13) + stale.padEnd(18) + s.validRejected + '/' + s.valid);
    }
  }
  console.log('\nCoverage probe, excluded above: guide version bumped, same bytes and meaning.');
  console.log('Was the deployment note kept? (before -> after reconciliation)');
  for (const policy of policies) {
    const kept = phases.map(phase => probe[phase].equivalentKept[policy] ? 'yes' : 'no');
    console.log(policy.padEnd(13) + kept.join(' -> '));
  }
  console.log('Use --json for the changes, labels, statuses and per-read IDs. See evaluation/RECONCILIATION.md.');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const result = evaluate();
  if (process.argv.includes('--json')) console.log(JSON.stringify(result, null, 2));
  else print(result);
  for (const row of [...result.rows, result.neutral]) {
    assert.deepEqual(row.before.statusOnly, rankedIds, row.id);
    assert.deepEqual(row.before.kairos, row.eligible, row.id);
    assert.deepEqual(row.after.kairos, row.eligible, row.id);
    assert.deepEqual(row.after.statusOnly, row.eligible, row.id);
  }
}

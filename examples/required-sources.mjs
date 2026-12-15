import { fileURLToPath } from 'node:url';
import { deploymentIds, deploymentWalkthrough, scope } from './project-memory.mjs';
import { recallRanked } from './ranked-recall.mjs';

// Handwritten host requirements for two synthetic notes. This list is NOT
// inferred from the saved claims, the current source rows or the search hits.
export function fixtureRequirements() {
  return [
    { relationshipId: 'example-project', claimId: 'deploy', claimVersion: 'claim-1',
      required: ['guide', 'approval'] },
    { relationshipId: 'example-project', claimId: 'tests', claimVersion: 'claim-1',
      required: ['test-guide'] },
  ];
}

const text = value => typeof value === 'string' && value.trim().length > 0;
const options = { ...scope, limit: 2, candidateBudget: 2 };
const hit = claimId => ({ metadata: { claimId } });

function coverage(claim, entries) {
  if (!text(claim?.sourceVersion)) return 'unknown_claim';
  if (entries.length !== 1) return 'unknown_requirements';
  const required = entries[0].required;
  if (!Array.isArray(required) || !required.length || !Array.from(required).every(text)
      || new Set(required).size !== required.length) return 'invalid_requirements';

  const refs = claim.sources;
  if (!Array.isArray(refs) || !refs.length) return 'missing_ref';
  if (!Array.from(refs).every(ref => text(ref?.sourceId) && text(ref.sourceVersion)
      && Object.hasOwn(ref, 'sourceDigest') && (ref.sourceDigest === null || text(ref.sourceDigest)))) {
    return 'malformed_ref';
  }
  const ids = new Set(refs.map(ref => ref.sourceId));
  if (ids.size !== refs.length) return 'duplicate_ref';
  const missing = required.some(id => !ids.has(id));
  const extra = [...ids].some(id => !required.includes(id));
  if (missing && extra) return 'different_refs';
  if (missing) return 'missing_ref';
  return extra ? 'extra_ref' : 'exact';
}

// Fixture-only: one coherent source view, unique canonical IDs, trusted host
// registry scoped to each claim version. No actions, repairs or state writes.
export function readWithRequirements(snapshot, registry) {
  const checks = deploymentIds.map(id => {
    const claim = snapshot.claims.find(c => c.id === id && c.relationshipId === scope.relationshipId);
    const entries = claim && Array.isArray(registry) ? registry.filter(rule =>
      rule?.relationshipId === scope.relationshipId && rule.claimId === id
      && rule.claimVersion === claim.sourceVersion) : [];
    const status = coverage(claim, entries);
    return {
      id, coverage: status,
      required: entries.length === 1 && status !== 'invalid_requirements' && status !== 'unknown_claim'
        ? [...entries[0].required] : null,
      cited: Array.isArray(claim?.sources)
        ? claim.sources.map(ref => text(ref?.sourceId) ? ref.sourceId : null) : null,
    };
  });

  // Preserve both rank positions, even when the host withholds a candidate.
  // Matching the declared ID set still leaves all live checks to Kairos.
  const hits = checks.map(row => row.coverage === 'exact' ? hit(row.id) : null);
  const ranked = recallRanked(snapshot, hits, options);
  const returned = ranked.items.map(item => item.id);
  for (const row of checks) {
    if (row.coverage !== 'exact') row.live = 'not_submitted';
    else if (returned.includes(row.id)) row.live = 'returned';
    else {
      // Explain observed failures only after the real adapter read.
      const current = row.cited.map(id => snapshot.sources.find(source =>
        source.id === id && source.relationshipId === scope.relationshipId));
      if (current.some(source => !source)) row.live = 'source_unavailable';
      else if (current.some(source => source.invalidatedAt)) row.live = 'source_revoked';
      else row.live = 'ineligible';
    }
  }
  return { checks, examined: ranked.examined, returned };
}

export function demonstrate() {
  const [[, active], [, revoked]] = deploymentWalkthrough();
  const [guide, approval] = active.claims[0].sources;
  const [tests] = active.claims[1].sources;
  const rules = fixtureRequirements();
  const rows = [];
  function add(name, snapshot, registry = rules) {
    rows.push({ name, ...readWithRequirements(snapshot, registry) });
  }
  function project(snapshot, ...refs) {
    const copy = structuredClone(snapshot);
    copy.claims[0].sources = structuredClone(refs);
    return copy;
  }

  add('Active', active);
  add('Reordered', project(active, approval, guide));
  add('Missing', project(active, guide));
  add('Repeated', project(active, guide, guide));
  add('Extra', project(active, guide, approval, tests));
  add('No rule', active, [rules[1]]);
  add('No source', { ...active, sources: active.sources.filter(source => source.id !== 'approval') });
  add('Revoked', revoked);
  const incomplete = project(revoked, guide);
  add('Revoked + missing', incomplete);

  // A counterfactual read of just the listed reference, for comparison.
  // Report IDs only; no deployment or other operation is performed.
  const listedOnly = recallRanked(incomplete, deploymentIds.map(hit), options);
  return {
    fixture: 'synthetic-required-sources', rows,
    listedOnlyOnLastRow: listedOnly.items.map(item => item.id),
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const report = demonstrate();
  if (process.argv.includes('--json')) console.log(JSON.stringify(report, null, 2));
  else {
    console.log('Synthetic memory only. No actions run.');
    console.log('Case              | deploy: coverage     | deploy: live read  | Returned IDs');
    for (const { name, checks: [note], returned } of report.rows) {
      console.log(`${name.padEnd(17)} | ${note.coverage.padEnd(20)} | ${note.live.padEnd(18)} | ${returned.join(', ')}`);
    }
    console.log('Last row with listed references only: ' + report.listedOnlyOnLastRow.join(', '));
  }
}

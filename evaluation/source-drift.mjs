import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { applyMemoryCommand, buildMemoryIndex, searchMemory } from '../src/features/memory/memoryCore.mjs';
import { candidates, cases, indexedAt, request } from './source-drift-cases.mjs';

const { relationshipId } = request;
const methods = ['cachedHits', 'frozenSources', 'kairos'];
const ids = (hits) => hits.map((hit) => hit.claimId);

function patchSources(rows, changes = {}) {
  for (const id of Object.keys(changes)) assert.ok(rows.some((row) => row.id === id), id);
  return rows.filter(({ id }) => changes[id] !== null).map((row) => ({ ...row, ...changes[row.id] }));
}

function confirmedSnapshot({ before, twoRefs = false, conflict = false }) {
  const source = (id, content) => ({
    id, content, relationshipId, sourceVersion: 'v1', sourceDigest: 'd1', visibility: 'active',
  });
  const sources = patchSources([
    source('guide', 'Deploy from stable.'),
    source('approval', 'Approved: deploy from stable.'),
    source('tags', conflict ? 'Never deploy from stable.' : 'Use semantic version tags.'),
    source('unrelated', 'Store logs for one week.'),
  ], before);
  const claim = (id, statement, refs) => ({
    id, statement, relationshipId, status: 'candidate', visibility: 'active',
    createdAt: indexedAt, updatedAt: indexedAt, sourceVersion: 'c1', sourceDigest: null,
    sources: refs.map((sourceId) => {
      const { sourceVersion, sourceDigest } = sources.find((s) => s.id === sourceId);
      return { sourceId, sourceVersion, sourceDigest };
    }),
  });
  const claims = [
    claim('deploy', 'Release: deploy from stable.', twoRefs ? ['guide', 'approval'] : ['guide']),
    claim('tag', conflict ? 'Release: never deploy from stable.' : 'Release: use semantic version tags.', ['tags']),
    claim('logs', 'Store logs for one week.', ['unrelated']), // lexical distractor
  ];
  const relationships = [relationshipId, 'other'].map((id) => ({ id, state: 'active' }));
  return claims.reduce((state, { id }) => applyMemoryCommand(state, {
    kind: 'confirm', relationshipId, claimId: id, now: indexedAt,
  }), { relationships, sources, claims });
}

// Only this evaluation's fixed, single ASCII term is used. Check membership on
// both indexes so that lexical changes or result truncation cannot hide drift.
function assertCandidates(index) {
  const matching = [...index].filter(([, entry]) => entry.text.includes(request.query));
  assert.deepEqual(matching.map(([id]) => id).sort(), candidates);
  assert.ok(matching.length < request.limit);
}

function runCase(fixture) {
  const original = confirmedSnapshot(fixture);
  const index = buildMemoryIndex(original);
  const cachedHits = ids(searchMemory(index, original, { ...request, now: indexedAt }));
  const current = { ...original, sources: patchSources(original.sources, fixture.after) };
  const rebuilt = buildMemoryIndex(current);
  assertCandidates(index);
  assertCandidates(rebuilt);
  assert.deepEqual(cachedHits, candidates);
  const frozenSources = ids(searchMemory(index, original, request));
  const kairos = ids(searchMemory(index, current, request));
  assert.deepEqual(ids(searchMemory(rebuilt, current, request)), kairos, fixture.id);
  return {
    id: fixture.id,
    before: fixture.before ?? {}, after: fixture.after ?? {},
    requiredSources: Object.fromEntries(original.claims.filter((c) => candidates.includes(c.id))
      .map((c) => [c.id, c.sources.map((ref) => ref.sourceId)])),
    blocked: fixture.blocked,
    valid: candidates.filter((id) => !fixture.blocked.includes(id)),
    returned: { cachedHits, frozenSources, kairos },
  };
}

export function score(rows, method) {
  let blocked = 0, staleReturned = 0, valid = 0, validRejected = 0;
  for (const row of rows) {
    const hits = new Set(row.returned[method]);
    assert.equal(hits.size, row.returned[method].length, 'duplicate returned claim');
    for (const id of hits) assert.ok(candidates.includes(id), 'unexpected returned claim');
    blocked += row.blocked.length;
    staleReturned += row.blocked.filter((id) => hits.has(id)).length;
    valid += row.valid.length;
    validRejected += row.valid.filter((id) => !hits.has(id)).length;
  }
  return { staleReturned, blocked, validRejected, valid };
}

// Keep these out of the conformance score: the two questions below concern
// semantic truth and missing caller signals, not the reference-matching policy.
function limitations() {
  const conflict = confirmedSnapshot({ conflict: true });
  const contradictory = searchMemory(buildMemoryIndex(conflict), conflict, request);
  const before = confirmedSnapshot({});
  const untracked = { ...before, sources: patchSources(before.sources, {
    guide: { content: 'Never deploy from stable.' }, // deliberately broken writer: unchanged version AND digest
  }) };
  return {
    contradictoryStatements: contradictory.map((hit) => hit.statement),
    untrackedEdit: {
      currentSource: untracked.sources.find((s) => s.id === 'guide').content,
      returned: searchMemory(buildMemoryIndex(before), untracked, request)
        .filter((hit) => hit.claimId === 'deploy').map((hit) => hit.statement),
    },
  };
}

export function evaluate() {
  const rows = cases.map(runCase);
  return {
    protocol: 'synthetic-source-drift/v1', indexedAt, request, candidates,
    scores: Object.fromEntries(methods.map((method) => [method, score(rows, method)])),
    rows, limitations: limitations(),
  };
}

function printTable({ scores, rows, limitations }) {
  console.log('Synthetic source drift | ' + rows.length + ' scenarios | same two candidates, no ranking cutoff');
  console.log('Policy             Stale returned    Valid rejected');
  for (const [method, s] of Object.entries(scores)) {
    const stale = s.staleReturned + '/' + s.blocked;
    console.log(method.padEnd(19) + stale.padEnd(18) + s.validRejected + '/' + s.valid);
  }
  console.log('Stale = provenance no longer valid. A version bump alone can block unchanged text.');
  console.log('\nBoundary checks (not scored)');
  console.log('Current conflict: ' + limitations.contradictoryStatements.join(' | '));
  console.log('Untracked edit: ' + limitations.untrackedEdit.currentSource + ' Still returned: ' +
    limitations.untrackedEdit.returned.join(' | '));
  console.log('Use --json for each case. See evaluation/REPORT.md for labels and limits.');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const report = evaluate();
  if (process.argv.includes('--json')) console.log(JSON.stringify(report, null, 2));
  else printTable(report);
  // Preserve the full diagnostic on stdout if a future release regresses.
  if (report.scores.kairos.staleReturned || report.scores.kairos.validRejected) process.exitCode = 1;
}

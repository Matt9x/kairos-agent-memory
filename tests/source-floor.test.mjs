import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { deploymentIds, deploymentWalkthrough, scope } from '../examples/project-memory.mjs';
import { recallRanked } from '../examples/ranked-recall.mjs';
import { createFloorReader } from '../examples/source-floor.mjs';

const [[, before], [, revoked]] = deploymentWalkthrough();
const { relationshipId } = scope;
const old = { relationshipId, generation: 7, snapshot: before };
const current = { relationshipId, generation: 8, snapshot: revoked };
const checkpoint = { relationshipId, origin: 'independent', generation: 7 };
const options = { ...scope, candidateBudget: 2, limit: 2 };
const hits = deploymentIds.map(claimId => ({ metadata: { claimId } }));
const held = (reason, minimum = null) => ({ decision: 'withheld', reason, minimum, ranked: null });

test('revocation advances the floor; stale reads are withheld before touching the snapshot or candidates', () => {
  const read = createFloorReader(checkpoint);
  const result = read(current, hits, options);
  assert.equal(result.minimum, 7);
  assert.deepEqual(result.ranked.items, [{ id: 'tests', statement: 'Test with Vitest.' }]);
  const stale = { ...old, get snapshot() { throw new Error('touched stale snapshot'); } };
  assert.deepEqual(read(stale, null, options), held('below_floor', 8));
  assert.deepEqual(read(current, hits, options), { ...result, minimum: 8 });
});

test('an old, internally consistent store can pass a weak floor; same-store or absent evidence cannot seed one', () => {
  const unguarded = recallRanked(before, hits, options);
  assert.deepEqual(unguarded.items.map(i => i.id), ['deploy', 'tests']);
  assert.deepEqual(createFloorReader(checkpoint)(old, hits, options).ranked, unguarded);
  assert.deepEqual(createFloorReader({ ...checkpoint, generation: 8 })(old, hits, options), held('below_floor', 8));
  const restored = createFloorReader({ ...checkpoint, origin: 'same_store' });
  assert.deepEqual(restored(old, hits, options), held('not_independent'));
  assert.deepEqual(createFloorReader()(old, hits, options), held('missing_checkpoint'));
});

test('readable empty windows advance the floor; a failed request does not count as an accepted view', () => {
  for (const [ranked, outcome] of [[[], 'upstream_empty'], [[hits[0]], 'no_eligible_in_window']]) {
    const read = createFloorReader(checkpoint);
    assert.throws(() => read(current, null, options), TypeError);
    assert.equal(read(current, ranked, options).minimum, 7);
    assert.equal(read(current, ranked, options).ranked.outcome, outcome);
    assert.deepEqual(read(old, hits, options), held('below_floor', 8));
  }
});

test('a newer nested read cannot be undone by an older result finishing last', () => {
  const read = createFloorReader(checkpoint);
  const hit = { get metadata() {
    read(current, [], options);
    return { claimId: 'deploy' };
  } };
  assert.deepEqual(read(old, [hit], options), held('below_floor', 8));
  assert.deepEqual(read(old, [], options), held('below_floor', 8));
});

test('scope, absent views and invalid generations fail separately without poisoning the floor', () => {
  const seed = { ...checkpoint };
  const read = createFloorReader(seed);
  seed.generation = 100;
  seed.relationshipId = 'other';
  assert.deepEqual(read({ ...current, relationshipId: 'other' }, hits, options), held('scope_mismatch', 7));
  assert.deepEqual(read(current, hits, { ...options, relationshipId: 'other' }), held('scope_mismatch', 7));
  assert.deepEqual(read(null, hits, options), held('missing_view', 7));
  assert.deepEqual(read({ ...current, snapshot: null }, hits, options), held('missing_view', 7));
  for (const generation of [undefined, -1, 1.5, '8', NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    assert.deepEqual(read({ ...current, generation }, hits, options), held('invalid_generation', 7));
    const invalid = createFloorReader({ ...checkpoint, generation });
    assert.deepEqual(invalid(current, hits, options), held('invalid_checkpoint'));
  }
  assert.equal(read(current, hits, options).minimum, 7);
});

test('the documented CLI separates index and view generations without reading cached snippets', () => {
  const root = new URL('../', import.meta.url);
  const run = (...args) => execFileSync(process.execPath, ['examples/host-freshness.mjs', ...args], {
    cwd: root, encoding: 'utf8',
  });
  assert.ok(readFileSync(new URL('README.md', root), 'utf8').includes(run().trimEnd()));
  const json = run('--json');
  assert.equal(json, run('--json'));
  const rows = JSON.parse(json);
  assert.deepEqual(rows.map(r => [r.index, r.source, r.minimum, r.reason]), [
    [7, 8, 7, 'floor_met'], [8, 7, 8, 'below_floor'], [8, 8, 8, 'floor_met'],
    [7, 7, null, 'not_independent'], [7, 7, null, 'missing_checkpoint'],
  ]);
  assert.deepEqual(rows[0].ranked, rows[2].ranked);
  assert.equal(json.includes('Deploy build 42.'), false);
});

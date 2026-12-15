import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { deploymentWalkthrough, scope } from '../examples/project-memory.mjs';
import { recallRanked } from '../examples/ranked-recall.mjs';

const [[, initial], [, revoked]] = deploymentWalkthrough();
const options = { ...scope, limit: 1, candidateBudget: 2 };
const hit = claimId => ({ metadata: { claimId } });
const tests = { id: 'tests', statement: 'Test with Vitest.' };

test('empty upstream, exhausted window, partial context and a full result are distinct', () => {
  const hits = [hit('deploy'), hit('tests')];
  const run = (ranked, change) => recallRanked(revoked, ranked, { ...options, ...change });
  assert.deepEqual(run([]), {
    outcome: 'upstream_empty', limit: 1, candidateBudget: 2, examined: 0, items: [],
  });
  assert.deepEqual(run(hits, { candidateBudget: 1 }), {
    outcome: 'no_eligible_in_window', limit: 1, candidateBudget: 1, examined: 1, items: [],
  });
  assert.deepEqual(run(hits.slice(0, 1)), {
    outcome: 'no_eligible_in_window', limit: 1, candidateBudget: 2, examined: 1, items: [],
  });
  assert.deepEqual(run(hits, { limit: 2 }), {
    outcome: 'partial', limit: 2, candidateBudget: 2, examined: 2, items: [tests],
  });
  assert.deepEqual(run(hits), {
    outcome: 'filled', limit: 1, candidateBudget: 2, examined: 2, items: [tests],
  });
});

test('only ranked IDs cross the boundary; the same hit follows the live snapshot', () => {
  const hits = ['deploy', 'tests'].map(claimId => ({
    ...hit(claimId), get pageContent() { throw new Error('cached text read'); },
  }));
  const before = structuredClone(revoked);
  assert.equal(recallRanked(initial, hits, options).items[0].id, 'deploy');
  assert.deepEqual(recallRanked(revoked, hits, options).items, [tests]);
  assert.deepEqual(revoked, before);
});

test('bad, unknown and repeated hits consume slots; no tail reads or reordering', () => {
  const hits = [null, {}, hit(' '), hit(7), hit('unknown'), hit('tests'), hit('tests'), hit('deploy')];
  Object.defineProperty(hits, 8, { get() { throw new Error('outside budget'); } });
  const run = (candidateBudget, limit = 2) =>
    recallRanked(initial, hits, { ...scope, limit, candidateBudget });
  assert.deepEqual(run(7).items, [tests]);
  assert.equal(run(7).examined, 7);
  assert.deepEqual(run(8).items, [tests, { id: 'deploy', statement: 'Deploy build 42.' }]);
  assert.deepEqual(run(8, 1).items, [tests]);
});

test('host scope and clock apply even without hits; ambiguous snapshots fail closed', () => {
  const run = (snapshot, changes = {}) =>
    recallRanked(snapshot, [hit('tests')], { ...options, ...changes });
  const foreign = { ...initial.claims[1], relationshipId: 'other', statement: 'Other project.' };
  assert.deepEqual(run({ ...initial, claims: [foreign] }).items, []);
  const expired = { ...initial.claims[1], validUntil: scope.now };
  assert.deepEqual(run({ ...initial, claims: [expired] }).items, []);
  assert.throws(() => run({ ...initial, claims: [...initial.claims, foreign] }), /Duplicate/);
  assert.throws(() => run({ ...initial, sources: [...initial.sources, initial.sources[0]] }), /Duplicate/);
  assert.throws(() => recallRanked(initial, [], { ...options, relationshipId: 'other' }), /scope/);
  assert.throws(() => recallRanked(initial, [], { ...options, now: 'today' }), /UTC/);
});

test('counts must be explicit, ordered and bounded; malformed input is not an empty search', () => {
  for (const value of [0, -1, 0.5, 101, NaN, Infinity, undefined, '1']) {
    for (const key of ['candidateBudget', 'limit']) {
      assert.throws(() => recallRanked(initial, [], { ...options, [key]: value }), RangeError);
    }
  }
  assert.throws(() => recallRanked(initial, [], { ...options, limit: 3 }), RangeError);
  assert.throws(() => recallRanked(initial, null, options), TypeError);
});

test('the README shows the actual ranked quickstart output', () => {
  const root = new URL('../', import.meta.url);
  const output = execFileSync(process.execPath, ['examples/ranked-quickstart.mjs'], {
    cwd: root, encoding: 'utf8',
  }).trimEnd();
  assert.equal(output.split('\n').length, 3);
  assert.ok(readFileSync(new URL('README.md', root), 'utf8').includes(output));
});

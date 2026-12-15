import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { evaluate } from '../evaluation/stale-index.mjs';
import { buildMemoryIndex, filterEligibleClaimIds, searchMemory } from '../src/features/memory/memoryCore.mjs';
import { recallRanked } from '../examples/ranked-recall.mjs';

const report = evaluate();
const { input, initial, current, rows: { cached, rebuilt, rechecked } } = report;
const ids = items => items.map(item => item.id);
const sha = value => createHash('sha256').update(value).digest('hex');

test('the changed menus keep their IDs and require explicit reconfirmation', () => {
  assert.deepEqual(ids(initial.claims), ['D', 'A', 'B', 'C']);
  assert.deepEqual(ids(current.claims), ids(initial.claims));
  for (const [i, claim] of current.claims.entries()) {
    const from = initial.claims[i];
    const source = current.sources[i];
    assert.equal(from.statement, input.menus[i].before);
    assert.equal(claim.statement, input.menus[i].after ?? from.statement);
    assert.equal(source.content, claim.statement);
    assert.equal(source.sourceDigest, sha(claim.statement));
    assert.deepEqual(claim.sources, [{ sourceId: source.id, sourceVersion: source.sourceVersion, sourceDigest: source.sourceDigest }]);
    assert.equal(claim.status, 'confirmed');
    if (claim.id === 'D') {
      assert.deepEqual(claim, from);
      assert.equal(source.invalidatedAt, input.withdrawnAt);
    } else {
      assert.equal(source.sourceVersion, 'v2');
      assert.equal(claim.sourceVersion, 'c2');
      assert.deepEqual(claim.transitions.map(s => s.to), ['confirmed', 'needs_review', 'confirmed']);
      assert.equal(claim.transitions.at(-1).at, input.confirmedAt);
    }
  }
  assert.deepEqual(filterEligibleClaimIds(current, { ...input.read, ids: ids(current.claims) }), ['A', 'B', 'C']);
});

test('a cached ID can return current water for tea; a new tea note needs a refreshed ranking', () => {
  assert.deepEqual(cached.rankedIds, ['D', 'A', 'C']);
  assert.deepEqual(rebuilt.rankedIds, ['D', 'B', 'C']);
  assert.deepEqual(cached.delivered.map(i => i.statement), ['A: water.', 'C: mint tea.']);
  assert.deepEqual(rebuilt.delivered.map(i => i.statement), ['B: black tea.', 'C: mint tea.']);
  assert.deepEqual(cached.score.offTopicReturned, ['A']);
  assert.deepEqual(cached.score.newMatchesMissed, ['B']);
  assert.deepEqual(rebuilt.score.offTopicReturned, []);
  assert.deepEqual(rebuilt.score.newMatchesMissed, []);
  // Built-in search takes a snapshot, unlike a cached list of hit IDs.
  const search = index => searchMemory(index, current, { ...input.read, query: input.query }).map(hit => hit.claimId);
  assert.deepEqual(search(buildMemoryIndex(current)), ids(rebuilt.delivered));
  assert.deepEqual(search(buildMemoryIndex(initial)), []);
});

test('literal rechecking only removes returned items and never refunds candidate checks', () => {
  assert.deepEqual(rechecked.rankedIds, cached.rankedIds);
  assert.deepEqual(rechecked.gate, cached.gate);
  assert.deepEqual(rechecked.textChecks, [{ id: 'A', matches: false }, { id: 'C', matches: true }]);
  assert.deepEqual(rechecked.delivered, [cached.gate.items[1]]);
  assert.deepEqual(rechecked.score.offTopicReturned, []);
  assert.deepEqual(rechecked.score.newMatchesMissed, ['B']);
  assert.deepEqual(cached.textChecks, []);
  assert.deepEqual(rebuilt.textChecks, []);
  for (const row of Object.values(report.rows)) {
    assert.equal(row.gate.examined, 3);
    assert.equal(row.gate.candidateBudget, 3);
    assert.equal(row.gate.limit, 2);
    assert.equal(row.gate.outcome, 'filled');
    assert.deepEqual(row.score.retainedMatchesKept, ['C']);
    assert.deepEqual(row.score.ineligibleReturned, []);
    const hits = row.rankedIds.map(claimId => ({ metadata: { claimId } }));
    assert.deepEqual(row.gate, recallRanked(current, hits, input.read));
    // D ranks first; it would be visible if its source were still active.
    const active = { ...current, sources: [initial.sources[0], ...current.sources.slice(1)] };
    assert.equal(recallRanked(active, hits, input.read).items[0].id, 'D');
  }
});

test('a fresh CLI reproduces the input and both raw and delivered outputs', () => {
  const cwd = new URL('../', import.meta.url);
  const run = () => execFileSync(process.execPath, ['evaluation/stale-index.mjs', '--json'], { cwd, encoding: 'utf8' });
  const output = run();
  assert.equal(output, run());
  assert.deepEqual(JSON.parse(output), report);
  const doc = readFileSync(new URL('evaluation/STALE-INDEX.md', cwd), 'utf8');
  for (const data of [JSON.stringify(input, null, 2) + '\n', output]) assert.ok(doc.includes(sha(data)), sha(data));
});

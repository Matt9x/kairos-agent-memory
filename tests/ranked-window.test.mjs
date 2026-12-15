import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { evaluate, score } from '../evaluation/ranked-window.mjs';

const result = evaluate();
const { snapshot, rows, scores, probes } = result;
const current = ['tests', 'coverage', 'report'];
const retired = ['qa-a', 'qa-b', 'qa-c', 'qa-d', 'qa-e', 'qa-f'];

test('one snapshot keeps confirmed v1 refs after six independent sources change', () => {
  assert.equal(result.protocol, 'synthetic-ranked-window/v1');
  assert.equal(result.limit, 3);
  assert.deepEqual(result.budgets, { raw3: 3, gate3: 3, gate6: 6 });
  assert.equal(new Set(snapshot.sources.map(s => s.id)).size, snapshot.claims.length);
  for (const claim of snapshot.claims) {
    const [ref] = claim.sources;
    const source = snapshot.sources.find(s => s.id === ref.sourceId);
    assert.equal(claim.status, 'confirmed');
    assert.equal(ref.sourceVersion, 'v1');
    assert.equal(source.sourceVersion, current.includes(claim.id) || claim.id === 'room' ? 'v1' : 'v2');
    assert.equal(source.sourceDigest !== ref.sourceDigest, retired.includes(claim.id));
    assert.equal(source.content !== claim.statement, retired.includes(claim.id));
  }
});

test('equal-depth policy comparison and wider prefix use the same ordered pools', () => {
  assert.deepEqual(rows.map(r => r.leadingInvalid), [0, 3, 5, 6]);
  for (const row of rows) {
    const rank = [...retired.slice(0, row.leadingInvalid), ...current];
    assert.deepEqual(row.rankedIds, rank);
    assert.deepEqual(row.raw3.ids, rank.slice(0, 3));
    assert.deepEqual(row.gate3.ids, rank.slice(0, 3).filter(id => current.includes(id)));
    assert.deepEqual(row.gate6.ids, rank.slice(0, 6).filter(id => current.includes(id)));
  }
  assert.deepEqual(rows.map(r => r.gate3.ids.length), [3, 0, 0, 0]);
  assert.deepEqual(rows.map(r => r.gate6.ids.length), [3, 3, 1, 0]);
  assert.deepEqual(rows.map(r => r.gate6.outcome), ['filled', 'filled', 'partial', 'no_eligible_in_window']);
  assert.deepEqual(rows.at(-1).rankedIds.slice(6), current);
});

test('score reports candidate cost and counts empty outputs as short; reject-all loses all targets', () => {
  const base = { targets: 12, queries: 4, positions: 12, invalidSeen: 9, kept: 3 };
  assert.deepEqual(scores, {
    raw3: { ...base, invalidReturned: 9, short: 0, empty: 0 },
    gate3: { ...base, invalidReturned: 0, short: 3, empty: 3 },
    gate6: { ...base, invalidReturned: 0, short: 2, empty: 1, positions: 21, invalidSeen: 14, kept: 7 },
  });
  const abstain = rows.map(row => ({ ...row, gate6: { ...row.gate6, ids: [] } }));
  assert.deepEqual(score(abstain, 'gate6'), { ...scores.gate6, kept: 0, short: 4, empty: 4 });
  const row = rows.at(-1);
  const modified = update => score([{ ...row, gate6: { ...row.gate6, ...update } }], 'gate6');
  assert.throws(() => modified({ examined: 7 }), /cost/);
  for (const ids of [['tests'], ['qa-a', 'qa-a'], ['qa-b', 'qa-a'], retired.slice(0, 4)]) {
    assert.throws(() => modified({ ids }), /IDs|cap/);
  }
});

test('unscored probes isolate empty upstream, version-only rejection and relevance loss', () => {
  const { noEvidence, versionOnly, distractor } = probes;
  for (const arm of ['gate3', 'gate6']) {
    assert.deepEqual(noEvidence[arm], { examined: 0, outcome: 'upstream_empty', ids: [] });
    assert.deepEqual(versionOnly[arm], { examined: 1, outcome: 'no_eligible_in_window', ids: [] });
    assert.deepEqual(versionOnly.raw3.ids, versionOnly.relevant);
    assert.deepEqual(distractor[arm].ids, ['room', 'tests', 'coverage']);
    assert.equal(score([distractor], arm).kept, 2);
  }
});

test('documented fixture and deterministic JSON hashes reproduce via the CLI', () => {
  const root = new URL('../', import.meta.url);
  const run = () => execFileSync(process.execPath, ['evaluation/ranked-window.mjs', '--json'], {
    cwd: root, encoding: 'utf8',
  });
  const output = run();
  assert.equal(run(), output);
  assert.deepEqual(JSON.parse(output), result);
  const report = readFileSync(new URL('evaluation/RANKED-WINDOW.md', root), 'utf8');
  for (const content of [readFileSync(new URL('evaluation/ranked-window-cases.mjs', root)), output]) {
    const hash = createHash('sha256').update(content).digest('hex');
    assert.ok(report.includes(hash), 'Review the inputs and report before updating ' + hash);
  }
});

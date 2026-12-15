import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { evaluate, score } from '../evaluation/neutral-edit.mjs';

const result = evaluate();
const { input, rows, scores } = result;
const sha = value => createHash('sha256').update(value).digest('hex');

test('three byte-changing pairs hold the source, byte count and two-ID window fixed', () => {
  assert.deepEqual(input.rankedIds, ['deploy', 'test']);
  assert.equal(input.candidateBudget, 2);
  assert.equal(input.outputLimit, 2);
  assert.deepEqual(input.pairs.map(p => p.source), ['guide', 'approval', 'plan']);
  assert.deepEqual(input.pairs.map(p => p.obsolete.split('\n').map(s => s.trim()).filter(Boolean).at(-1)),
    ['Deploy from canary.', 'Release rejected.', 'Run pytest.']);
  for (const pair of input.pairs) {
    const original = input.sources[pair.source].content;
    assert.notEqual(pair.stillApplies, original);
    // Check these fixtures only. This operation is never used at read time.
    assert.equal(pair.stillApplies.replace(/^#.*\n/, '').trim(), original);
    assert.equal(Buffer.byteLength(pair.stillApplies), Buffer.byteLength(pair.obsolete));
    assert.deepEqual(input.claims.filter(c => c.requires.includes(pair.source)).map(c => c.id), [pair.target]);
    const edits = rows.filter(row => row.id === pair.id);
    assert.deepEqual(edits.map(row => row.label), ['stillApplies', 'obsolete']);
    for (const { change, label } of edits) {
      const content = pair[label];
      assert.deepEqual(change, { [pair.source]: { content, sourceVersion: 'v2', sourceDigest: sha(content) } });
    }
    assert.deepEqual(edits[0].before, edits[1].before);
    assert.deepEqual(edits[0].after, edits[1].after);
  }
});

test('the other note survives every edit; the policies differ only before reconciliation', () => {
  for (const row of rows) {
    const unaffected = input.rankedIds.filter(id => id !== row.target);
    assert.deepEqual(row.before.status, { deploy: 'confirmed', test: 'confirmed' });
    assert.deepEqual(row.after.status, { ...row.before.status, [row.target]: 'needs_review' });
    assert.deepEqual(row.before.statusOnly, input.rankedIds);
    assert.deepEqual(row.before.kairos, unaffected);
    assert.deepEqual(row.after.statusOnly, unaffected);
    assert.deepEqual(row.after.kairos, unaffected);
  }
  const live = { usefulMissed: 3, useful: 3, obsoleteReturned: 0, obsolete: 3, controlKept: 6, controls: 6 };
  assert.deepEqual(scores, {
    before: { statusOnly: { ...live, usefulMissed: 0, obsoleteReturned: 3 }, kairos: live },
    after: { statusOnly: live, kairos: live },
  });
});

test('scoring separates missed actions, obsolete returns and lost controls; rejects missing or duplicate cells', () => {
  const mock = fn => rows.map(row => ({ ...row, before: { hits: fn(row) } }));
  const measure = list => score(list, 'before', 'hits');
  const empty = mock(() => []);
  assert.deepEqual(measure(empty), { usefulMissed: 3, useful: 3, obsoleteReturned: 0, obsolete: 3, controlKept: 0, controls: 6 });
  const inverted = mock(row => row.label === 'obsolete' ? [row.target] : []);
  assert.deepEqual(measure(inverted), { ...measure(empty), obsoleteReturned: 3 });
  assert.throws(() => measure(empty.slice(1)), /incomplete/);
  assert.throws(() => measure([empty[1], ...empty.slice(1)]), /unexpected edit/);
  for (const ids of [['test', 'test'], ['other'], ['test', 'deploy']]) {
    assert.throws(() => measure(mock(() => ids)), /invalid IDs/);
  }
});

test('fresh CLI processes reproduce the frozen inputs, report hash and per-cell trace', () => {
  const root = new URL('../', import.meta.url);
  const run = () => execFileSync(process.execPath, ['evaluation/neutral-edit.mjs', '--json'], { cwd: root, encoding: 'utf8' });
  const text = run();
  assert.equal(text, run());
  assert.deepEqual(JSON.parse(text), result);
  const report = readFileSync(new URL('evaluation/NEUTRAL-EDIT.md', root), 'utf8');
  for (const data of [JSON.stringify(input, null, 2) + '\n', text]) assert.ok(report.includes(sha(data)), sha(data));
});

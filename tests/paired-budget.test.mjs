import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { evaluate } from '../evaluation/paired-budget.mjs';

const { rows, scores, targetChanges, snapshot } = evaluate();
const targets = ['coverage', 'report', 'tests'];
const live = [...targets, 'room'];
const stale = ['qa-a', 'qa-b', 'qa-c', 'qa-d', 'qa-e', 'qa-f'];
const pool = [...live, ...stale].sort();
const isLive = id => live.includes(id);
const isStale = id => stale.includes(id);

test('paired placements change only the interleaving, with all four distractor positions per block', () => {
  assert.equal(rows.length, 28);
  const masks = new Set();
  for (let h = 1; h <= 7; h++) {
    const group = rows.filter(row => row.headSlot === h);
    assert.deepEqual(group.map(row => row.roomSlot), [1, 2, 3, 4]);
    for (const { roomSlot, front, spread } of group) {
      const a = front.rankedIds, b = spread.rankedIds;
      assert.deepEqual([...a].sort(), pool);
      assert.deepEqual([...b].sort(), pool);
      assert.deepEqual(a.filter(isStale), b.filter(isStale));
      assert.deepEqual(a.filter(isLive), b.filter(isLive));
      assert.equal(a.filter(isLive).indexOf('room') + 1, roomSlot);
      assert.equal(a.findIndex(isLive) + 1, h);
      assert.equal(a.slice(0, 7).filter(isStale).length, 6);
      const mask = b.map(id => Number(isLive(id))).join('');
      assert.doesNotMatch(mask, /000|11/);
      masks.add(mask);
    }
  }
  assert.equal(masks.size, 7);
});

test('all 168 arm outputs agree with independent labels and the actual historical references', () => {
  for (const id of pool) {
    const claim = snapshot.claims.find(c => c.id === id);
    assert.equal(claim.status, 'confirmed');
    const [ref] = claim.sources;
    const source = snapshot.sources.find(s => s.id === ref.sourceId);
    assert.equal(ref.sourceVersion !== source.sourceVersion, isStale(id));
    assert.equal(ref.sourceDigest !== source.sourceDigest, isStale(id));
  }
  for (const { front, spread } of rows) {
    for (const { rankedIds, raw3, gate3, gate6 } of [front, spread]) {
      assert.deepEqual(raw3.ids, rankedIds.slice(0, 3));
      assert.deepEqual(gate3.ids, raw3.ids.filter(isLive));
      assert.deepEqual(gate6.ids, rankedIds.slice(0, 6).filter(isLive).slice(0, 3));
      assert.deepEqual([raw3.examined, gate3.examined, gate6.examined], [3, 3, 6]);
    }
  }
});

test('the paired counts separate suppression, coverage and candidate cost', () => {
  for (const [arm, expected] of Object.entries({
    raw3: [[9, 0, 19, 72, 72, 84], [27, 0, 5, 48, 48, 84]],
    gate3: [[9, 16, 19, 0, 72, 84], [27, 0, 5, 0, 48, 84]],
    gate6: [[18, 4, 10, 0, 144, 168], [54, 0, 0, 0, 96, 168]],
  })) {
    const actual = [scores.front[arm], scores.spread[arm]].map(s => {
      assert.equal(s.targets, 84);
      assert.equal(s.queries, 28);
      assert.equal(s.nonemptyWithoutTarget, s.noTarget - s.empty);
      return [s.kept, s.empty, s.noTarget, s.invalidReturned, s.invalidSeen, s.positions];
    });
    assert.deepEqual(actual, expected);
  }
  assert.deepEqual(targetChanges.widenFront, { more: 9, same: 19, fewer: 0 });
  assert.deepEqual(targetChanges.widenSpread, { more: 23, same: 5, fewer: 0 });
  const pick = (h, r) => rows.find(row => row.headSlot === h && row.roomSlot === r);
  assert.deepEqual(pick(4, 1).front.gate3.ids, []);
  assert.deepEqual(pick(4, 1).spread.gate3.ids, ['room']);
  assert.deepEqual(pick(1, 2).spread.gate3.ids, ['report']);
  assert.deepEqual(pick(1, 2).spread.gate6.ids, ['report', 'room']);
});

test('the recorded recipe and public JSON are byte-repeatable and pinned to the report', () => {
  const root = new URL('../', import.meta.url);
  const run = () => execFileSync(process.execPath, ['evaluation/paired-budget.mjs', '--json'], { cwd: root });
  const bytes = run();
  assert.deepEqual(run(), bytes);
  assert.deepEqual(JSON.parse(bytes), evaluate());
  const report = readFileSync(new URL('evaluation/PAIRED-BUDGET.md', root), 'utf8');
  for (const input of [readFileSync(new URL('evaluation/paired-budget-cases.mjs', root)), bytes]) {
    assert.ok(report.includes(createHash('sha256').update(input).digest('hex')));
  }
});

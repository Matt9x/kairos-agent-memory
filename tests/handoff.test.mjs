import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { clockOrder, evaluate } from '../evaluation/handoff.mjs';

const script = fileURLToPath(new URL('../evaluation/handoff.mjs', import.meta.url));
const run = (...args) => spawnSync(process.execPath, [script, ...args], {
  encoding: 'utf8', timeout: 10000, env: { ...process.env, TZ: 'Asia/Shanghai' },
});

test('the source expires exclusively; the independent test note survives a selective check', () => {
  const { input, retrieval, rows, snapshotSHA256, fixtureSHA256 } = evaluate();
  assert.equal(fixtureSHA256, '86bb6f58ed1fc7f65f0d252bd30cce2aa0f8fef55bf642c95d93d6639282ed19');
  assert.equal(snapshotSHA256, '266cb5ba237895a041b810b7c87139085de07698b8a16dddda9f35176a630c94');
  const both = ['port', 'tests'];
  assert.deepEqual(retrieval, { ids: both, examined: 2 });
  assert.equal(input.sourceId, 'service-guide');
  const boundary = Date.parse(input.validUntil);
  assert.equal(boundary - Date.parse(input.retrievedAt), 1000);
  const known = rows.filter(row => row.clock === 'ordered');
  assert.deepEqual(known.map(row => [
    Date.parse(row.deliveredAt) - boundary, row.expired, row.once.ids, row.recheck.ids, row.wholeBatch.ids,
  ]), [
    [-1, [], both, both, both],
    [0, ['port'], both, ['tests'], []],
    [1, ['port'], both, ['tests'], []],
  ]);
  for (const row of known) {
    assert.deepEqual([row.once.examined, row.recheck.examined, row.wholeBatch.examined], [0, 2, 2]);
    assert.equal(row.wholeBatch.status, row.id === 'before' ? 'checked' : 'discarded');
  }
});

test('missing or reversed time withholds both checks; no empty result or free block', () => {
  const { rows, summary } = evaluate();
  const unknown = rows.filter(row => row.clock !== 'ordered');
  assert.deepEqual(unknown.map(row => row.clock), ['missing', 'reversed']);
  for (const row of unknown) {
    assert.equal(row.expired, null);
    assert.deepEqual(row.once, { status: 'unchecked', ids: ['port', 'tests'], examined: 0 });
    for (const arm of [row.recheck, row.wholeBatch]) {
      assert.deepEqual(arm, { status: 'withheld', ids: null, examined: 0 });
    }
  }
  assert.deepEqual(summary, {
    scored: 3, unscored: 2, expired: 2, valid: 4,
    totals: {
      once: { expiredIncluded: 2, validKept: 4, extraPositions: 0 },
      recheck: { expiredIncluded: 0, validKept: 4, extraPositions: 6 },
      wholeBatch: { expiredIncluded: 0, validKept: 2, extraPositions: 6 },
    },
  });
});

test('compare only canonical instants, allow equality and never infer order from local time', () => {
  const start = '2026-09-15T00:00:00.000Z';
  assert.equal(clockOrder(start, start), 'ordered');
  assert.equal(clockOrder(undefined, start), 'missing');
  assert.equal(clockOrder(start, '2026-02-29T00:00:00.000Z'), 'invalid');
  assert.equal(clockOrder('2026-09-15T08:00:00+08:00', start), 'invalid');
  assert.equal(clockOrder(start, '2026-09-15'), 'invalid');
});

test('the public handoff command reproduces the frozen comparison and accepts no clock override', () => {
  const report = run('--json');
  assert.equal(report.status, 0, report.stderr);
  assert.deepEqual(JSON.parse(report.stdout), evaluate());
  assert.equal(createHash('sha256').update(report.stdout).digest('hex'),
    '2d1381339dcc019b25767f4f5dc879c003d01389ae4afc0ab3415a65ba3be876');
  const invalid = run('--json', '--now');
  assert.equal(invalid.status, 1);
  assert.equal(invalid.stdout, '');
  assert.match(invalid.stderr, /^Usage:/);
});

test('reading and sorting an earlier report cannot change a later arm, label or rerun', () => {
  const report = evaluate();
  const expected = structuredClone(report);
  report.input.ranked.reverse();
  report.rows[0].once.ids.pop();
  report.rows[0].recheck.ids.pop();
  report.rows[1].expired.length = 0;
  assert.deepEqual(report.retrieval, expected.retrieval);
  assert.deepEqual(report.rows[0].wholeBatch, expected.rows[0].wholeBatch);
  assert.deepEqual(report.rows[1].once, expected.rows[1].once);
  assert.deepEqual(evaluate(), expected);
});

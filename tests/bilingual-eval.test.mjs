import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { evaluate, score } from '../evaluation/bilingual.mjs';

const report = evaluate();
const { input, direct, spaced, counts } = report;
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

test('fixed labels and full pool: only the retired source drops out of each active control', () => {
  assert.equal(report.fixtureSHA256, 'db34de39d363af93ade1c743ce54e4022db11836f38b4408f67a0905f3fe2587');
  assert.equal(Object.keys(input.notes).length, input.poolSize);
  assert.equal(input.poolSize, input.limit);
  for (const row of [...direct, ...spaced]) {
    assert.ok(row.active.includes('old'), row.id);
    assert.deepEqual(row.current, row.active.filter(id => id !== 'old'));
    assert.equal(new Set(row.active).size, row.active.length);
  }
  assert.deepEqual(direct.map(row => row.current), [
    ['calendar', 'club'], [], ['minutes'], [], ['minutes'], ['minutes'], ['audit'], ['audit'], ['audit'],
  ]);
  assert.deepEqual(counts.direct, {
    queries: 9, targets: 10, missed: 2, liveHits: 8, offTopic: 0,
    matchedWhileActive: 9, blocked: 9, staleReturned: 0,
  });
});

test('the three pairs add one ASCII space, never relabel, and keep unrelated live hits visible', () => {
  assert.deepEqual(spaced.map(row => row.id), ['zh-gap', 'mixed-span', 'mixed-gap']);
  for (const row of spaced) {
    const original = direct.find(item => item.id === row.id);
    assert.equal(row.query.split(' ').length, 2);
    assert.equal(row.query.replace(' ', ''), original.query);
    assert.deepEqual(row.relevant, original.relevant);
  }
  assert.deepEqual(spaced.map(row => row.current), [['calendar', 'club'], ['calendar', 'minutes'], ['tests']]);
  const fixed = { queries: 3, targets: 3, matchedWhileActive: 3, blocked: 3, staleReturned: 0 };
  assert.deepEqual(counts.paired, { ...fixed, missed: 2, liveHits: 1, offTopic: 0 });
  assert.deepEqual(counts.spaced, { ...fixed, missed: 0, liveHits: 5, offTopic: 2 });
});

test('a non-match earns no block; a stale return is not an unrelated live hit', () => {
  const relevant = ['club'];
  const none = score([{ active: [], current: [], relevant }]);
  assert.equal(none.blocked, 0);
  assert.equal(none.matchedWhileActive, 0);
  assert.equal(none.missed, 1);
  const leak = score([{ active: ['old'], current: ['old'], relevant }]);
  assert.equal(leak.matchedWhileActive, 1);
  assert.equal(leak.staleReturned, 1);
  assert.equal(leak.blocked, 0);
  assert.equal(leak.offTopic, 0);
  assert.equal(leak.liveHits, 0);
});

test('the standalone command reproduces the full frozen report, including all returned IDs', () => {
  const root = new URL('../', import.meta.url);
  const run = () => execFileSync(process.execPath, ['evaluation/bilingual.mjs', '--json'], { cwd: root });
  const table = execFileSync(process.execPath, ['evaluation/bilingual.mjs'], { cwd: root, encoding: 'utf8' });
  assert.ok(table.includes('周末读书会 → none | 周末 读书会 → calendar, club'));
  const bytes = run();
  assert.deepEqual(bytes, run());
  assert.deepEqual(JSON.parse(bytes), report);
  const guide = readFileSync(new URL('evaluation/BILINGUAL.md', root), 'utf8');
  for (const hash of [report.fixtureSHA256, sha(bytes)]) assert.ok(guide.includes(hash), hash);
});

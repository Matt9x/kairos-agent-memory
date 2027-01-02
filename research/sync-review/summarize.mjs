import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const file = process.argv[2] === '--repeat' ? './repeat.jsonl' : './timings.jsonl';
const rows = process.argv[2] === '--stdin'
  ? JSON.parse(readFileSync(0, 'utf8')).samples
  : readFileSync(new URL(file, import.meta.url), 'utf8').trim().split('\n').map(JSON.parse);

const median = values => {
  assert.ok(values.every(v => Number.isFinite(v) && v >= 0));
  const sorted = values.slice().sort((a, b) => a - b);
  const index = Math.floor(sorted.length / 2);
  return Number(((sorted[index - 1] + sorted[index]) / 2).toFixed(2));
};

assert.equal(rows.length, 16);
const results = [];
for (const state of ['clean', 'modified']) {
  const subset = rows.filter(r => r.content.workingTree === state);
  for (const round of [1, 2, 3, 4]) {
    const actual = subset.filter(r => r.round === round).map(r => r.which);
    const baseFirst = (round % 2 === 1) === (state === 'clean');
    assert.deepEqual(actual, baseFirst ? ['base', 'candidate'] : ['candidate', 'base']);
  }
  for (const phase of ['first', 'warm']) {
    for (const which of ['base', 'candidate']) {
      const calls = subset.filter(r => r.which === which).flatMap(r => r.content[phase]);
      assert.equal(calls.length, phase === 'first' ? 4 : 16);
      const ms = key => median(calls.map(row => row[key]));
      results.push({ state, phase, which, n: calls.length, workspaceRecallMs: ms('workspaceRecallMs'),
        workspaceSyncMs: ms('workspaceSyncMs'), mcpRoundTripMs: ms('mcpRoundTripMs'), mcpSyncMs: ms('mcpSyncMs') });
    }
  }
}
console.log(JSON.stringify(results, null, 2));

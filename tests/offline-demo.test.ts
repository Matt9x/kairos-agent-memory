import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { runDemo } from '../examples/offline-memory.js';

test('offline synthetic checkpoint demo is repeatable and checks every lifecycle step', () => {
  const expected = [
    'source upserted: source-1@v1',
    'candidate: 0 retrieval hits',
    'confirmed: 1 retrieval hit',
    'reloaded checkpoint: 1 retrieval hit',
    'historical ref retained: source-1@v1',
    'source changed: source-1@v2',
    'stale confirmed claim: 0 retrieval hits',
    'stale hint: claim-1 confirmed blocked by source-version-mismatch(source-1), source-digest-mismatch(source-1)',
    'reconciled: needs_review, 0 retrieval hits',
    'refreshed and confirmed: tea=0, water=1',
  ];
  assert.deepEqual(runDemo(), expected);
  assert.deepEqual(runDemo(), expected);
});

test('the --explain demo shows live blockers and a one-time review without changing default output', () => {
  const demo = fileURLToPath(new URL('../examples/offline-memory.js', import.meta.url));
  const lines = execFileSync(process.execPath, [demo, '--explain'], { encoding: 'utf8' }).trimEnd().split(/\r?\n/);
  assert.deepEqual(lines.filter((line) => !line.startsWith('  ')), runDemo());
  assert.deepEqual(lines.filter((line) => line.startsWith('  ')), [
    '  claim-1 blocked by claim-not-confirmed',
    '  claim-1 eligible',
    '  claim-1 blocked by source-version-mismatch(source-1), source-digest-mismatch(source-1)',
    '  preview claim-1 confirmed -> needs_review',
    '  preview 0 changes',
    '  claim-1 eligible',
  ]);
});

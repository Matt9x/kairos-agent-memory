import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { cases, candidates } from '../evaluation/source-drift-cases.mjs';
import { evaluate, score } from '../evaluation/source-drift.mjs';

const { scores, rows, limitations } = evaluate();
const scenario = (id) => rows.find((row) => row.id === id);

test('the fixed oracle partitions two hits per scenario, including all-allowed and all-blocked controls', () => {
  assert.equal(new Set(cases.map(({ id }) => id)).size, 14);
  assert.equal(rows.length, 14);
  for (const row of rows) {
    assert.deepEqual([...row.blocked, ...row.valid].sort(), candidates, row.id);
    assert.deepEqual(row.returned.cachedHits, candidates, row.id);
    assert.deepEqual(row.returned.kairos, row.valid, row.id);
  }
  assert.deepEqual(scenario('unchanged').returned.kairos, ['deploy', 'tag']);
  assert.deepEqual(scenario('no-valid-hits').returned.kairos, []);
  assert.deepEqual(scenario('unrelated-update').returned.kairos, ['deploy', 'tag']);
  assert.deepEqual(scenario('second-ref-edited').requiredSources.deploy, ['guide', 'approval']);
  assert.deepEqual(scenario('second-ref-edited').returned.kairos, ['tag']);
});

test('a current clock catches a known expiration but cannot see a newly revoked source', () => {
  assert.deepEqual(scenario('expires-1ms-later').returned.frozenSources, candidates);
  assert.deepEqual(scenario('expires-now').returned.frozenSources, ['tag']);
  assert.deepEqual(scenario('revoked').returned.frozenSources, candidates);
  assert.deepEqual(scenario('revoked').returned.kairos, ['tag']);
  assert.deepEqual(scores, {
    cachedHits: { staleReturned: 11, blocked: 11, validRejected: 0, valid: 17 },
    frozenSources: { staleReturned: 10, blocked: 11, validRejected: 0, valid: 17 },
    kairos: { staleReturned: 0, blocked: 11, validRejected: 0, valid: 17 },
  });
});

test('reject-all is penalized and swapping a valid hit for a stale one counts both errors', () => {
  const abstain = rows.map((row) => ({ ...row, returned: { abstain: [] } }));
  assert.deepEqual(score(abstain, 'abstain'), { staleReturned: 0, blocked: 11, validRejected: 17, valid: 17 });
  const swapped = { ...scenario('digest-only'), returned: { wrong: ['deploy'] } };
  assert.deepEqual(score([swapped], 'wrong'), { staleReturned: 1, blocked: 1, validRejected: 1, valid: 1 });
  assert.throws(() => score([{ ...swapped, returned: { bad: ['tag', 'tag'] } }], 'bad'), /duplicate/);
  assert.throws(() => score([{ ...swapped, returned: { bad: ['logs'] } }], 'bad'), /unexpected/);
});

test('matching provenance does not arbitrate a contradiction or detect an untracked edit', () => {
  assert.deepEqual(limitations.contradictoryStatements, [
    'Release: deploy from stable.', 'Release: never deploy from stable.',
  ]);
  assert.equal(limitations.untrackedEdit.currentSource, 'Never deploy from stable.');
  assert.deepEqual(limitations.untrackedEdit.returned, ['Release: deploy from stable.']);
});

test('the public CLI emits repeatable JSON with no wall-clock or environment fields', () => {
  const script = fileURLToPath(new URL('../evaluation/source-drift.mjs', import.meta.url));
  const run = () => execFileSync(process.execPath, [script, '--json'], { encoding: 'utf8' });
  const text = run();
  assert.equal(text, run());
  assert.deepEqual(JSON.parse(text), evaluate());
});

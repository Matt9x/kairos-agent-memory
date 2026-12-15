import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { evaluate, score } from '../evaluation/reconciliation.mjs';

const result = evaluate();
const { input, rows, scores, neutral } = result;
const scenario = id => rows.find(row => row.id === id);

test('the same candidates separate live checks from status only until reconciliation', () => {
  assert.equal(result.protocol, 'synthetic-reconciliation-lag/v2');
  assert.deepEqual(input.rankedIds, ['deploy', 'test']);
  assert.equal(rows.length, 5);
  for (const row of rows) {
    assert.deepEqual(row.before.status, { deploy: 'confirmed', test: 'confirmed' });
    assert.deepEqual(row.before.statusOnly, input.rankedIds);
    assert.deepEqual(row.before.kairos, row.eligible);
    assert.deepEqual(row.after.kairos, row.eligible);
    assert.deepEqual(row.after.statusOnly, row.eligible);
    for (const id of input.rankedIds) {
      assert.equal(row.after.status[id], row.eligible.includes(id) ? 'confirmed' : 'needs_review');
    }
  }
  assert.deepEqual(scenario('unchanged').before.kairos, ['deploy', 'test']);
  assert.deepEqual(scenario('guide-revised').before.kairos, ['test']);
  assert.deepEqual(scenario('plan-revised').before.kairos, ['deploy']);
});

test('a second required source can be revoked or removed independently of the guide', () => {
  assert.deepEqual(input.claims.map(c => c.requires), [['guide', 'approval'], ['plan']]);
  const revoked = scenario('approval-revoked');
  const removed = scenario('approval-removed');
  assert.deepEqual(revoked.change, { approval: { invalidatedAt: input.readAt } });
  assert.deepEqual(removed.change, { approval: null });
  assert.deepEqual(revoked.before.kairos, ['test']);
  assert.deepEqual(removed.before.kairos, ['test']);
});

test('each policy and phase has its own denominator; reject-all and swapped hits are penalized', () => {
  const clean = { staleReturned: 0, blocked: 4, validRejected: 0, valid: 6 };
  assert.deepEqual(scores, {
    before: { statusOnly: { ...clean, staleReturned: 4 }, kairos: clean },
    after: { statusOnly: clean, kairos: clean },
  });
  const abstain = rows.map(row => ({ ...row, before: { mock: [] } }));
  assert.deepEqual(score(abstain, 'before', 'mock'), { ...clean, validRejected: 6 });
  const swapped = { ...scenario('guide-revised'), before: { mock: ['deploy'] } };
  assert.deepEqual(score([swapped], 'before', 'mock'), {
    staleReturned: 1, blocked: 1, validRejected: 1, valid: 1,
  });
  for (const hits of [['test', 'test'], ['other'], ['test', 'deploy']]) {
    assert.throws(() => score([{ ...swapped, before: { mock: hits } }], 'before', 'mock'), /invalid IDs/);
  }
});

test('a version-only bump with identical content costs coverage, outside the main score', () => {
  assert.ok(!scenario(neutral.id));
  assert.equal(neutral.equivalentTarget, 'deploy');
  assert.equal(input.sources.guide.sourceVersion, 'v1');
  assert.deepEqual(neutral.change, { guide: { sourceVersion: 'v2' } });
  assert.deepEqual(neutral.eligible, ['test']);
  assert.deepEqual(neutral.before.equivalentKept, { statusOnly: true, kairos: false });
  assert.deepEqual(neutral.after.equivalentKept, { statusOnly: false, kairos: false });
  assert.deepEqual(neutral.before.kairos, ['test']);
  assert.deepEqual(neutral.after.statusOnly, ['test']);
  assert.deepEqual(neutral.after.kairos, ['test']);
});

test('the checked-in report identifies the exact fixture and deterministic CLI output', () => {
  const file = name => new URL('../evaluation/' + name, import.meta.url);
  const report = readFileSync(file('RECONCILIATION.md'), 'utf8');
  const cli = fileURLToPath(file('reconciliation.mjs'));
  const run = () => execFileSync(process.execPath, [cli, '--json'], { encoding: 'utf8' });
  const output = run();
  assert.equal(output, run());
  assert.deepEqual(JSON.parse(output), result);
  for (const content of [readFileSync(file('reconciliation-cases.mjs')), output]) {
    const hash = createHash('sha256').update(content).digest('hex');
    assert.ok(report.includes(hash), 'Review the evidence and update the report: ' + hash);
  }
});

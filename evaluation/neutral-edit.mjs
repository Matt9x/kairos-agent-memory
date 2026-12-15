import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { input } from './neutral-edit-cases.mjs';
import { runReconciliationCase } from './reconciliation.mjs';

const phases = ['before', 'after'];
const policies = ['statusOnly', 'kairos'];
const cells = input.pairs.flatMap(pair => ['stillApplies', 'obsolete'].map(label => ({ pair, label })));

function readCell({ pair, label }) {
  const { id, target, source } = pair;
  const content = pair[label];
  const change = { [source]: {
    content, sourceVersion: input.nextVersion,
    sourceDigest: createHash('sha256').update(content).digest('hex'),
  } };
  // Neither the action label nor the target is passed to either read policy.
  const observations = runReconciliationCase({ change });
  return { id, label, target, change, ...observations };
}

// Keep the three denominators distinct. A rejected useful instruction is a
// coverage cost, not a provenance error. The other claim is a live control.
export function score(rows, phase, policy) {
  assert.equal(rows.length, cells.length, 'incomplete edit pairs');
  const counts = { usefulMissed: 0, useful: 0, obsoleteReturned: 0, obsolete: 0, controlKept: 0, controls: 0 };
  for (const [i, { pair, label }] of cells.entries()) {
    const row = rows[i];
    assert.deepEqual([row.id, row.label, row.target], [pair.id, label, pair.target], 'unexpected edit cell');
    const hits = row[phase][policy];
    assert.deepEqual(hits, input.rankedIds.filter(id => hits.includes(id)), 'invalid IDs or order');
    const returned = hits.includes(pair.target);
    if (label === 'stillApplies') {
      counts.useful++;
      if (!returned) counts.usefulMissed++;
    } else {
      counts.obsolete++;
      if (returned) counts.obsoleteReturned++;
    }
    counts.controls++;
    if (hits.some(id => id !== pair.target)) counts.controlKept++;
  }
  return counts;
}

export function evaluate() {
  // This is the entire two-ID pool, with no hidden truncation or refill.
  assert.deepEqual(input.rankedIds, ['deploy', 'test']);
  assert.equal(input.rankedIds.length, input.candidateBudget);
  assert.equal(input.outputLimit, input.candidateBudget);
  const rows = cells.map(readCell);
  const scores = {};
  for (const phase of phases) {
    scores[phase] = {};
    for (const policy of policies) scores[phase][policy] = score(rows, phase, policy);
  }
  return { protocol: 'synthetic-neutral-edit/v1', input, rows, scores };
}

function print({ input, scores }) {
  console.log('Synthetic edits | ' + input.pairs.length + ' pairs | budget ' + input.candidateBudget
    + ' | output cap ' + input.outputLimit + ' | both reads follow the edit');
  console.log('Reconciliation | Policy     | Useful missed | Obsolete returned | Control kept');
  for (const phase of phases) {
    for (const policy of policies) {
      const s = scores[phase][policy];
      const missed = s.usefulMissed + '/' + s.useful;
      const obsolete = s.obsoleteReturned + '/' + s.obsolete;
      console.log([phase.padEnd(14), policy.padEnd(10), missed.padEnd(13), obsolete.padEnd(17),
        s.controlKept + '/' + s.controls].join(' | '));
    }
  }
  console.log('Useful and obsolete refer to hand-labelled actions, not source eligibility.');
  console.log('Use --json for paired edits, source digests, statuses and IDs. See evaluation/NEUTRAL-EDIT.md.');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const result = evaluate();
  if (process.argv.includes('--json')) console.log(JSON.stringify(result, null, 2));
  else print(result);
}

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { scope, walkthrough } from '../examples/project-memory.mjs';
import { recallRanked } from '../examples/ranked-recall.mjs';
import { clockOrder } from '../examples/handoff-clock.mjs';

export { clockOrder };

const fixture = readFileSync(new URL('./handoff-cases.json', import.meta.url));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const policies = ['once', 'recheck', 'wholeBatch'];

function check(snapshot, ids, now, { candidateBudget, limit }) {
  const hits = ids.map(claimId => ({ metadata: { claimId } }));
  const { examined, items } = recallRanked(snapshot, hits, {
    relationshipId: scope.relationshipId, now, candidateBudget, limit,
  });
  return { examined, ids: items.map(item => item.id) };
}

// Only the original result IDs can be rechecked. Never refill the window.
// Both delivery policies use the same second pass; count its positions per arm.
function handoff(snapshot, cached, deliveredAt, input) {
  const clock = clockOrder(input.retrievedAt, deliveredAt);
  const once = { status: 'unchecked', ids: [...cached], examined: 0 };
  if (clock !== 'ordered') {
    const withheld = { status: 'withheld', ids: null, examined: 0 };
    return { clock, once, recheck: withheld, wholeBatch: { ...withheld } };
  }
  const recheck = { status: 'checked', ...check(snapshot, cached, deliveredAt, input) };
  const wholeBatch = recheck.ids.length === cached.length
    ? { ...recheck, ids: [...recheck.ids] }
    : { status: 'discarded', ids: [], examined: recheck.examined };
  return { clock, once, recheck, wholeBatch };
}

function summarize(rows, cached) {
  const scored = rows.filter(row => row.clock === 'ordered');
  const expired = scored.reduce((sum, row) => sum + row.expired.length, 0);
  const valid = scored.length * cached.length - expired;
  const totals = {};
  for (const policy of policies) {
    let expiredIncluded = 0, validKept = 0, extraPositions = 0;
    for (const row of scored) {
      const { ids, examined } = row[policy];
      extraPositions += examined;
      for (const id of ids) {
        if (row.expired.includes(id)) expiredIncluded++;
        else validKept++;
      }
    }
    totals[policy] = { expiredIncluded, validKept, extraPositions };
  }
  return { scored: scored.length, unscored: rows.length - scored.length, expired, valid, totals };
}

export function evaluate() {
  const { cases, ...input } = JSON.parse(fixture);
  // Add one host-provided expiry to the fixture before retrieval. The resulting
  // snapshot, source versions, statements, rank, time of retrieval and caps stay fixed.
  const snapshot = walkthrough().next().value[1];
  snapshot.sources.find(s => s.id === input.sourceId).validUntil = input.validUntil;
  const snapshotSHA256 = sha(JSON.stringify(snapshot) + '\n');
  const retrieval = check(snapshot, input.ranked, input.retrievedAt, input);
  assert.deepEqual(retrieval.ids, input.ranked);
  const rows = cases.map(({ id, deliveredAt, expired }) => {
    const observed = handoff(snapshot, retrieval.ids, deliveredAt, input);
    // Manual labels are used only after selection. null = no defensible label.
    assert.equal(expired === null, observed.clock !== 'ordered');
    return { id, deliveredAt, expired, ...observed };
  });
  assert.equal(sha(JSON.stringify(snapshot) + '\n'), snapshotSHA256);
  return {
    protocol: 'synthetic-handoff/v1', fixtureSHA256: sha(fixture), snapshotSHA256,
    input, retrieval, rows, summary: summarize(rows, retrieval.ids),
  };
}

function timing(row, until) {
  if (row.clock !== 'ordered') return row.clock + ' clock';
  const offset = Date.parse(row.deliveredAt) - Date.parse(until);
  if (offset === 0) return 'at expiry';
  return Math.abs(offset) + (offset < 0 ? ' ms before' : ' ms after');
}

function print({ input, rows, summary }) {
  const show = arm => arm.ids === null ? 'withheld' : arm.ids.join('+') || 'discarded';
  console.log('Synthetic handoff | port source expires 1 s after retrieval | same two IDs');
  console.log('At handoff       | Once       | Recheck    | Whole batch');
  for (const row of rows) {
    const label = timing(row, input.validUntil);
    console.log([label.padEnd(16), ...policies.map(name => show(row[name]).padEnd(10))].join(' | ').trimEnd());
  }
  console.log('Missing/reversed: unscored. Once shows the unchecked cache, not a verified result.');
  console.log('Policy     | Expired included | Valid kept | Extra positions checked');
  for (const policy of policies) {
    const t = summary.totals[policy];
    console.log([policy.padEnd(10), (t.expiredIncluded + '/' + summary.expired).padEnd(16),
      (t.validKept + '/' + summary.valid).padEnd(10), t.extraPositions].join(' | '));
  }
  console.log('Counts cover three handoff instants on one snapshot. Use --json for UTC times and IDs.');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (!args.length) print(evaluate());
  else if (args.length === 1 && args[0] === '--json') console.log(JSON.stringify(evaluate(), null, 2));
  else {
    console.error('Usage: node evaluation/handoff.mjs [--json]');
    process.exitCode = 1;
  }
}

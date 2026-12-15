import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { currentSnapshot } from './ranked-window-snapshot.mjs';
import { recallRanked } from '../examples/ranked-recall.mjs';
import { cases, confirmedAt, limit, probes, read } from './ranked-window-cases.mjs';

export const budgets = { raw3: 3, gate3: 3, gate6: 6 };

export function compare(snapshot, fixture) {
  const { rankedIds, eligible } = fixture;
  const hits = rankedIds.map(claimId => ({ metadata: { claimId } }));
  function gate(candidateBudget) {
    const { examined, outcome, items } = recallRanked(snapshot, hits, {
      ...read, candidateBudget, limit,
    });
    const ids = items.map(item => item.id);
    const window = rankedIds.slice(0, candidateBudget);
    assert.equal(examined, window.length);
    assert.deepEqual(ids, window.filter(id => eligible.includes(id)).slice(0, limit));
    return { examined, outcome, ids };
  }
  const first = rankedIds.slice(0, budgets.raw3);
  return {
    ...fixture, raw3: { examined: first.length, ids: first },
    gate3: gate(budgets.gate3), gate6: gate(budgets.gate6),
  };
}

export function score(rows, arm) {
  let positions = 0, invalidSeen = 0, invalidReturned = 0, targets = 0, kept = 0;
  let short = 0, empty = 0;
  for (const { rankedIds, eligible, relevant, [arm]: { examined, ids } } of rows) {
    assert.equal(examined, Math.min(rankedIds.length, budgets[arm]), 'candidate cost mismatch');
    const window = rankedIds.slice(0, examined);
    assert.deepEqual(ids, window.filter(id => ids.includes(id)), 'IDs outside window, repeated or reordered');
    assert.ok(ids.length <= limit, 'output cap exceeded');
    positions += examined;
    invalidSeen += window.filter(id => !eligible.includes(id)).length;
    invalidReturned += ids.filter(id => !eligible.includes(id)).length;
    // Targets are counted across the whole labelled pool, including beyond the window.
    const wanted = eligible.filter(id => relevant.includes(id));
    targets += wanted.length;
    kept += wanted.filter(id => ids.includes(id)).length;
    if (ids.length < limit) short++;
    if (!ids.length) empty++;
  }
  return { positions, invalidSeen, invalidReturned, targets, kept, short, empty, queries: rows.length };
}

export function evaluate() {
  const snapshot = currentSnapshot();
  const run = fixture => compare(snapshot, fixture);
  const rows = cases.map(run);
  const scores = Object.fromEntries(Object.keys(budgets).map(arm => [arm, score(rows, arm)]));
  return {
    protocol: 'synthetic-ranked-window/v1', confirmedAt, read, limit, budgets, snapshot, rows, scores,
    probes: Object.fromEntries(Object.entries(probes).map(([name, fixture]) => [name, run(fixture)])),
  };
}

function print({ rows, scores }) {
  const summary = (name, s) => console.log(
    `${name}: invalid ${s.invalidReturned}/${s.invalidSeen} returned, ` +
    `${s.kept}/${s.targets} targets kept, ${s.short}/${s.queries} short (${s.empty} empty), ${s.positions} positions`,
  );
  console.log('Synthetic rankings | output limit 3 | same first 3 candidates');
  summary('Raw top 3', scores.raw3);
  summary('Gate at 3', scores.gate3);
  console.log('\nWider gate, different candidate cost:');
  summary('Gate at 6', scores.gate6);
  console.log('Invalid first | kept at 3 | kept at 6 | positions at 3 / 6');
  for (const { leadingInvalid, gate3, gate6 } of rows) {
    console.log(`${leadingInvalid}             | ${gate3.ids.length}         | ${gate6.ids.length}         | ${gate3.examined} / ${gate6.examined}`);
  }
  console.log('Use --json for snapshot, ranks, outcomes and three unscored probes.');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const result = evaluate();
  if (process.argv.includes('--json')) console.log(JSON.stringify(result, null, 2));
  else print(result);
}

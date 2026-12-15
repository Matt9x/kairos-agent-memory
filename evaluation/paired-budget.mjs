import { fileURLToPath } from 'node:url';
import { labels, pairs, query, seed } from './paired-budget-cases.mjs';
import { confirmedAt, limit, read } from './ranked-window-cases.mjs';
import { currentSnapshot } from './ranked-window-snapshot.mjs';
import { budgets, compare, score } from './ranked-window.mjs';

const truth = { eligible: [...labels.targets, ...labels.unrelated], relevant: labels.targets };
const useful = result => result.ids.filter(id => labels.targets.includes(id)).length;

function summarize(rows) {
  const labelled = rows.map(row => ({ ...row, ...truth }));
  return Object.fromEntries(Object.keys(budgets).map(arm => {
    const totals = score(labelled, arm);
    const noTarget = rows.filter(row => useful(row[arm]) === 0).length;
    return [arm, { ...totals, noTarget, nonemptyWithoutTarget: noTarget - totals.empty }];
  }));
}

// A paired change counts ranks, not individual targets or independent queries.
function change(rows, before, after) {
  const tally = { more: 0, same: 0, fewer: 0 };
  for (const row of rows) {
    const delta = useful(after(row)) - useful(before(row));
    tally[delta > 0 ? 'more' : delta < 0 ? 'fewer' : 'same']++;
  }
  return tally;
}

export function evaluate() {
  const snapshot = currentSnapshot();
  function run(rankedIds) {
    const { raw3, gate3, gate6 } = compare(snapshot, { rankedIds, ...truth });
    return { rankedIds, raw3, gate3, gate6 };
  }
  const rows = pairs().map(({ headSlot, roomSlot, front, spread }) => ({
    headSlot, roomSlot, front: run(front), spread: run(spread),
  }));
  return {
    protocol: 'synthetic-paired-budget/v1', seed, query, labels, confirmedAt, read, limit, budgets, snapshot, rows,
    scores: { front: summarize(rows.map(r => r.front)), spread: summarize(rows.map(r => r.spread)) },
    targetChanges: {
      frontToSpreadAt3: change(rows, r => r.front.gate3, r => r.spread.gate3),
      frontToSpreadAt6: change(rows, r => r.front.gate6, r => r.spread.gate6),
      widenFront: change(rows, r => r.front.gate3, r => r.front.gate6),
      widenSpread: change(rows, r => r.spread.gate3, r => r.spread.gate6),
    },
  };
}

function print({ rows, scores, targetChanges }) {
  console.log('Synthetic ranks | ' + rows.length + ' pairs | 10 IDs each | output cap 3');
  const display = arm => {
    for (const [placement, results] of Object.entries(scores)) {
      const s = results[arm];
      console.log([placement, arm, s.kept + '/' + s.targets, s.empty + '/' + s.queries,
        s.noTarget + '/' + s.queries, s.invalidReturned + '/' + s.invalidSeen, s.positions].join(' | '));
    }
  };
  console.log('Placement | policy | targets | empty | no target | stale returned/exposed | positions');
  display('raw3');
  display('gate3');
  console.log('\nWider window: double the supplied positions, same output cap');
  display('gate6');
  console.log('\nPaired changes in targets returned | more / same / fewer');
  for (const [name, { more, same, fewer }] of Object.entries(targetChanges)) {
    console.log(name + ' | ' + [more, same, fewer].join(' / '));
  }
  console.log('No target includes empty outputs. See evaluation/PAIRED-BUDGET.md; --json for every rank.');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const result = evaluate();
  if (process.argv.includes('--json')) console.log(JSON.stringify(result, null, 2));
  else print(result);
}

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { evaluate, tiedOrders } from '../evaluation/order-sensitivity.mjs';

const root = new URL('../', import.meta.url);
const settings = JSON.parse(readFileSync(new URL('evaluation/order-sensitivity-cases.json', root)));
const report = evaluate();
const run = (...args) => spawnSync(process.execPath, args, { cwd: root, encoding: 'utf8', timeout: 12000 });
const hit = arm => arm.decision === 'confirm_conflict';
const counts = tally => [tally.blindOnly, tally.directedOnly, tally.both, tally.neither];
const ordinary = ['blind', 'directed'];

test('the offline CLI is deterministic, preserves the original report and rejects extra inputs', () => {
  const fixed = run('evaluation/conflict-lookup.mjs', '--json');
  assert.equal(fixed.status, 0);
  assert.equal(createHash('sha256').update(fixed.stdout).digest('hex'), settings.source.sha256);
  const script = 'evaluation/order-sensitivity.mjs';
  const out = run(script, '--json');
  assert.equal(out.status, 0, out.stderr);
  assert.deepEqual(JSON.parse(out.stdout), report);
  assert.equal(run(script, '--json').stdout, out.stdout);
  const ascii = run(script);
  assert.equal(ascii.status, 0, ascii.stderr);
  assert.match(ascii.stdout, /\+4 \| 120\/120 \(120\) \| 120\/120/);
  const bad = run(script, '--not-a-report');
  assert.equal(bad.status, 1);
  assert.equal(bad.stdout, '');
  assert.match(bad.stderr, /^Usage:/);
});

test('the ID treatment changes labels in both arms but never rank positions or the complete witness', () => {
  assert.equal(report.idRelabel.length, 12);
  let permutations = 0;
  for (const [i, row] of report.idRelabel.entries()) {
    assert.deepEqual([row.name, ...counts(row.tally)], settings.renaming.counts[i]);
    permutations += row.variants.length;
    const ranks = new Set();
    for (const v of row.variants) {
      assert.equal(v.alias.a, 'a');
      const inverse = Object.fromEntries(Object.entries(v.alias).map(([a, b]) => [b, a]));
      assert.equal(Object.keys(v.alias).length, row.frozenRanked.length);
      assert.deepEqual(v.ranked.map(id => inverse[id]), row.frozenRanked);
      assert.deepEqual(v.blind.ids, v.ranked.slice(0, 2));
      assert.deepEqual(v.directedOriginalIds, v.directed.ids.map(id => inverse[id]));
      assert.equal(v.directed.ids[0], 'a');
      assert.equal(v.blind.extraChecks, v.directed.extraChecks);
      assert.equal(v.directed.extraChecks, 1);
      assert.equal(v.blind.decision, row.tally.default.blind.decision);
      ranks.add(v.ranked.join());
    }
    assert.equal(ranks.size, row.variants.length);
  }
  assert.equal(permutations, 32);
  const peer = report.idRelabel.find(x => x.name === 'matching-peer');
  const alternative = peer.variants.find(v => v.alias.a2 === 'b' && v.alias.b === 'a2' && v.alias.badge === 'badge');
  assert.deepEqual(alternative.directedOriginalIds, ['a', 'b']);
  assert.equal(peer.tally.default.directed.decision, 'none_seen_in_window');
  assert.equal(alternative.directed.decision, 'confirm_conflict');
});

test('known uncovered IDs and an unknown remainder are separately accounted', () => {
  for (const row of report.idRelabel) {
    const open = row.name === 'no-inventory';
    for (const key of ordinary) {
      const { coverage, noConflict, hits } = row.tally.perArm[key];
      assert.deepEqual(coverage, { knownGap: open ? 0 : row.variants.length,
        unknownRemainder: open ? row.variants.length : 0, checkedWholeSample: 0 });
      assert.equal(hits + noConflict.window, row.variants.length);
      assert.equal(noConflict.closed, 0);
    }
  }
  const agreement = report.idRelabel.find(x => x.name === 'agreement').wholeRanking;
  const open = report.idRelabel.find(x => x.name === 'no-inventory').wholeRanking;
  assert.deepEqual(agreement.ids, open.ids);
  assert.equal(agreement.decision, 'none_in_closed_sample');
  assert.deepEqual(open.coverage, { extent: 'unknown_remainder', unexamined: null });
  assert.equal(open.decision, 'none_seen_in_window');
});

test('only two equal-scored IDs change places and a lower scoring candidate does not move', () => {
  const { scores, variants, tally } = report.scoreTie;
  assert.deepEqual(scores, settings.fixedTail.scores);
  assert.deepEqual(variants.map(x => x.ranked), [
    ['a', 'b', 'badge', 'a2'], ['a', 'badge', 'b', 'a2'],
  ]);
  assert.deepEqual(counts(tally), settings.fixedTail.counts);
  assert.deepEqual(variants.map(x => x.directed.ids), [['a', 'a2'], ['a', 'a2']]);
  for (const malformed of [[['a', 4], ['b', 5]], [['a', 5], ['a', 4]], [['a', NaN]]]) {
    assert.throws(() => [...tiedOrders(malformed)], /fixed descending score bands/);
  }
  assert.deepEqual([...tiedOrders([['a', 9], ['b', 6], ['c', 6], ['d', 4], ['e', 4]])], [
    ['a', 'b', 'c', 'd', 'e'], ['a', 'b', 'c', 'e', 'd'],
    ['a', 'c', 'b', 'd', 'e'], ['a', 'c', 'b', 'e', 'd'],
  ]);
});

test('all 120 eligible orders at each of four equal budgets match the independent oracle', () => {
  const { batches, wholeRanking, scores, secondColour } = report.mathematicalTie;
  assert.deepEqual(scores, settings.oracle.scores);
  assert.deepEqual(secondColour, ['d', 'f']);
  assert.deepEqual(wholeRanking.coverage, { extent: 'closed_sample', unexamined: [] });
  assert.equal(wholeRanking.extraChecks, 5);
  const peers = scores.slice(1).map(([id]) => id);
  const conflicts = new Set(secondColour);
  for (const [index, block] of batches.entries()) {
    const { variants, tally, extraChecks, closedForm } = block;
    assert.deepEqual([extraChecks, variants.length, tally.perArm.blind.hits,
      tally.perArm.directed.hits, ...counts(tally)], settings.oracle.rows[index]);
    assert.equal(closedForm.total, 120);
    assert.equal(closedForm.expectedBlindHits, tally.perArm.blind.hits);
    assert.equal(closedForm.expectedBlindMisses, tally.perArm.blind.noConflict.window);
    const ranks = new Set();
    for (const v of variants) {
      assert.equal(v.ranked[0], 'a');
      assert.deepEqual(v.ranked.slice(1).sort(), peers);
      ranks.add(v.ranked.join());
      assert.deepEqual(v.blind.ids, v.ranked.slice(0, extraChecks + 1));
      assert.deepEqual(v.directed.ids, ['a', ...peers.slice(0, extraChecks)]);
      for (const arm of ordinary) {
        assert.deepEqual(v[arm].filtered, []);
        assert.equal(v[arm].extraChecks, extraChecks);
        assert.equal(hit(v[arm]), v[arm].ids.some(id => conflicts.has(id)));
        assert.deepEqual(v[arm].coverage, {
          extent: 'known_gap', unexamined: peers.filter(id => !v[arm].ids.includes(id)),
        });
      }
    }
    assert.equal(ranks.size, 120);
  }
});

test('tallies separate seen conflicts, unobserved conflicts and coverage; extrema have witnesses', () => {
  for (const { tally, variants } of [...report.idRelabel, report.scoreTie, ...report.mathematicalTie.batches]) {
    assert.equal(tally.variants, variants.length);
    assert.equal(counts(tally).reduce((a, b) => a + b), tally.variants);
    assert.equal(tally.ties, tally.both + tally.neither);
    for (const arm of ordinary) {
      const { min, max, minWitness, maxWitness, hits, noConflict, coverage } = tally.perArm[arm];
      assert.deepEqual(tally.default[arm], variants[0][arm]);
      assert.equal(min, Number(hit(variants[minWitness][arm])));
      assert.equal(max, Number(hit(variants[maxWitness][arm])));
      assert.equal(hits + noConflict.window + noConflict.closed, variants.length);
      assert.equal(coverage.knownGap + coverage.unknownRemainder + coverage.checkedWholeSample, variants.length);
    }
  }
});

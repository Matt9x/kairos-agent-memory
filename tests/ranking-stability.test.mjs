import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { evaluate, nominateRankFirst } from '../evaluation/ranking-stability.mjs';
import { evaluate as priorOrder } from '../evaluation/order-sensitivity.mjs';

const root = new URL('../', import.meta.url);
const specs = JSON.parse(readFileSync(new URL('evaluation/ranking-stability-cases.json', root)));
const report = evaluate();
const source = priorOrder();
const hit = arm => arm.decision === 'confirm_conflict';
const actions = specs.orderOfArms;
const run = (...args) => spawnSync(process.execPath, ['evaluation/ranking-stability.mjs', ...args], {
  cwd: root, encoding: 'utf8', timeout: 16000, maxBuffer: 3000000,
});
const hits = summary => actions.map(key => summary.rules[key].hits);

test('the bounded offline CLI is deterministic and retains both baseline hashes', () => {
  const data = run('--json');
  assert.equal(data.status, 0, data.stderr);
  assert.deepEqual(JSON.parse(data.stdout), report);
  assert.equal(run('--json').stdout, data.stdout);
  assert.deepEqual(report.source, specs.source);
  const text = run();
  assert.equal(text.status, 0, text.stderr);
  assert.match(text.stdout, /Five tied \+3 \| 108\/120 \| 120\/120 \| 108\/120/);
  const bad = run('--new-ranking');
  assert.equal(bad.status, 1);
  assert.equal(bad.stdout, '');
  assert.match(bad.stderr, /Usage/);
});

test('rank-first preserves the semantic IDs in all shared relabellings, and both earlier arms remain intact', () => {
  let count = 0;
  for (const [i, group] of report.idRelabel.entries()) {
    const old = source.idRelabel[i];
    assert.equal(group.name, old.name);
    assert.deepEqual(hits(group.summary), specs.idRelabelExpectedHits[group.name]);
    const def = group.rows[0].rankFirst;
    for (const [j, row] of group.rows.entries()) {
      const v = old.variants[j];
      assert.deepEqual(row.alias, v.alias);
      assert.deepEqual(row.ranked, v.ranked);
      assert.deepEqual(row.blind, v.blind);
      assert.deepEqual(row.directed, v.directed);
      const original = new Map(Object.entries(row.alias).map(([a,b]) => [b,a]));
      const undo = ids => ids.map(id => original.get(id));
      assert.deepEqual(undo(row.rankFirst.ids), def.ids);
      assert.equal(row.rankFirst.decision, def.decision);
      assert.deepEqual(undo(row.rankFirst.filtered).sort(), def.filtered);
      assert.equal(row.rankFirst.coverage.extent, def.coverage.extent);
      assert.deepEqual(row.rankFirst.coverage.unexamined?.map(id => original.get(id)).sort() ?? null, def.coverage.unexamined);
      assert.equal(row.rankFirst.extraChecks, 1);
      count++;
    }
  }
  assert.equal(count, 32);
  const row = report.idRelabel.find(r => r.name === 'both-miss');
  assert.deepEqual(row.summary.rankVsId, { leftOnly: 3, rightOnly: 0, tie: 3, bothSeen: 3 });
  assert.deepEqual(row.summary.rankVsBlind, { leftOnly: 6, rightOnly: 0, tie: 0, bothSeen: 0 });
});

test('varying only allowed ties leaves the same-field advantage conditional on the pool', () => {
  assert.deepEqual(hits(report.fixedTail.summary), specs.fixedTailExpectedHits);
  assert.deepEqual(report.fixedTail.rows.map(r => r.ranked), source.scoreTie.variants.map(r => r.ranked));
  assert.deepEqual(report.fixedTail.rows.map(r => r.rankFirst.ids), [['a','b'],['a','b']]);
  assert.deepEqual(report.fixedTail.rows.map(r => r.nomination.rankedPositions), [1,2]);
  for (const [i, group] of report.fiveTied.entries()) {
    assert.deepEqual(hits(group.summary), specs.fiveTiedExpectedHits[i]);
    assert.equal(group.rows.length, 120);
    for (const [j, r] of group.rows.entries()) {
      const old = source.mathematicalTie.batches[i].variants[j];
      assert.deepEqual(r.ranked, old.ranked);
      assert.deepEqual(r.blind, old.blind);
      assert.deepEqual(r.directed, old.directed);
      assert.deepEqual(r.rankFirst, r.blind);
      assert.equal(r.rankFirst.extraChecks, group.extraChecks);
      assert.equal(r.rankFirst.coverage.extent, 'known_gap');
      assert.equal(r.nomination.rankedPositions, group.extraChecks);
      assert.equal(r.nomination.postingIdsLoaded, 6);
      assert.equal(r.nomination.fallbackPositions, 0);
    }
    assert.equal(group.summary.rankVsBlind.tie, 120);
  }
  assert.deepEqual(report.fiveTied[2].summary.rankVsId, { leftOnly: 0, rightOnly: 12, tie: 108, bothSeen: 108 });
  assert.equal(report.fiveTied[3].summary.rules.rankFirst.knownGap, 120);
});

test('negative controls retain same-colour, revoked and unknown coverage outcomes', () => {
  for (const [i, x] of specs.controls.entries()) {
    const r = report.counterexamples[i];
    assert.equal(r.name, x.name);
    assert.deepEqual(actions.map(k => r[k].ids[1]), x.chosen);
    assert.deepEqual(actions.map(k => hit(r[k])), x.seen);
    assert.deepEqual(actions.map(k => r[k].filtered[0] ?? null), x.blocked ?? [null,null,null]);
    for (const k of actions) {
      assert.equal(r[k].extraChecks, 1);
      assert.equal(r[k].coverage.extent, x.coverage);
    }
    assert.equal(r.nomination.rankedPositions,x.expectedRankProbes);
    assert.equal(r.fullFixture.decision,'confirm_conflict');
  }
  const prefix=report.counterexamples[2], open=report.counterexamples[3];
  assert.deepEqual(prefix.allRanked.ids, ['a','badge']);
  assert.deepEqual(prefix.allRanked.coverage, { extent:'known_gap',unexamined:['b'] });
  assert.deepEqual(open.allRanked.coverage, { extent:'unknown_remainder',unexamined:null });
  assert.equal(open.fullFixture.coverage.extent, 'unknown_remainder');
});

test('the bounded nomination does not use an absent, stale or unranked peer', () => {
  const key = JSON.stringify(['stationery','reader','day','theme']);
  const index = { generation: 42, slots: new Map([[key,['a','hidden','sketch']]]) };
  const rank = ['a','badge','sketch','another'];
  assert.deepEqual(nominateRankFirst(rank,1,index,42), {
    route:'ranked-peers',indexKeys:1,postingIdsLoaded:3,rankedPositions:2,fallbackPositions:0,matched:1,ids:['a','sketch'],
  });
  assert.deepEqual(nominateRankFirst(rank,2,index,42), {
    route:'ranked-partial',indexKeys:1,postingIdsLoaded:3,rankedPositions:3,fallbackPositions:1,matched:1,ids:['a','sketch','badge'],
  });
  const old = { generation: 41, get slots() { throw new Error('stale index read'); } };
  for (const [x,route] of [[null,'no-index'],[old,'wrong-gen']]) {
    assert.deepEqual(nominateRankFirst(rank,1,x,42), {
      route,indexKeys:0,postingIdsLoaded:0,rankedPositions:0,fallbackPositions:0,matched:0,ids:['a','badge'],
    });
  }
  const short = nominateRankFirst(['a','badge'],1,index,42);
  assert.equal(short.route,'no-peer');
  assert.deepEqual(short.ids,['a','badge']);
  for (const [r,k] of [[['a','a','b'],1],[['a','b'],0],[['a','b'],2],[['b','a'],1]]) {
    assert.throws(() => nominateRankFirst(r,k,index,42), /bounded synthetic ranks/);
  }
});

test('paired summaries retain exact per-arm defaults and witnesses without equating silence with closure', () => {
  const blocks=[...report.idRelabel,report.fixedTail,...report.fiveTied];
  for (const {rows,summary} of blocks) {
    assert.equal(summary.count,rows.length);
    for (const key of actions) {
      const t=summary.rules[key];
      assert.deepEqual(t.default,rows[0][key]);
      assert.equal(t.min, Number(hit(rows[t.minWitness][key])));
      assert.equal(t.max, Number(hit(rows[t.maxWitness][key])));
      assert.equal(t.hits+t.noConflictInWindow+t.noConflictInClosedSample,rows.length);
      assert.equal(t.knownGap+t.unknownRemainder+t.closedSample,rows.length);
    }
    for (const comparison of [summary.rankVsId,summary.rankVsBlind]) {
      assert.equal(comparison.leftOnly+comparison.rightOnly+comparison.tie,rows.length);
      assert.ok(comparison.tie>=comparison.bothSeen);
    }
  }
});

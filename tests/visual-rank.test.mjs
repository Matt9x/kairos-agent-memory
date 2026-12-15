import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import test from 'node:test';
import { budgets, choices, placements, rankFrame, relevanceFrame } from '../examples/visual/rank.mjs';

test('all ten window selections agree with the CLI on rank, examined positions, source checks and context', () => {
  const cli = JSON.parse(execFileSync(process.execPath, ['evaluation/ranked-window.mjs', '--json'], {
    cwd: new URL('../', import.meta.url), encoding: 'utf8',
  }));
  assert.deepEqual(choices, [0, 3, 5, 6, 'empty']);
  assert.deepEqual(budgets, [3, 6]);
  for (const choice of choices) {
    const row = choice === 'empty' ? cli.probes.noEvidence : cli.rows.find(r => r.leadingInvalid === choice);
    for (const budget of budgets) {
      const expected = row['gate' + budget];
      const { query, read, rankedIds, checks, result } = rankFrame(choice, budget);
      assert.equal(query, row.query);
      assert.deepEqual(read, cli.read);
      assert.deepEqual(rankedIds, row.rankedIds);
      assert.equal(result.limit, cli.limit);
      assert.equal(result.candidateBudget, budget);
      assert.equal(result.examined, expected.examined);
      assert.equal(result.outcome, expected.outcome);
      assert.deepEqual(result.items.map(i => i.id), expected.ids);
      assert.deepEqual(checks.map(c => c.id), rankedIds.slice(0, expected.examined));
      for (const check of checks) {
        const claim = cli.snapshot.claims.find(c => c.id === check.id);
        const source = cli.snapshot.sources.find(s => s.id === check.ref.sourceId);
        const { sourceVersion, sourceDigest, content } = source;
        assert.deepEqual(check.ref, claim.sources[0]);
        assert.deepEqual(check.current, { sourceVersion, sourceDigest, content });
        assert.equal(check.included, expected.ids.includes(check.id));
        if (check.included) assert.equal(result.items.find(i => i.id === check.id).statement, claim.statement);
      }
    }
  }
});

test('an exhausted window with three unexamined positions differs from an empty upstream result', () => {
  const exhausted = rankFrame(6, 6);
  const empty = rankFrame('empty', 6);
  assert.equal(exhausted.result.outcome, 'no_eligible_in_window');
  assert.equal(exhausted.checks.length, 6);
  assert.deepEqual(exhausted.rankedIds.slice(6), ['tests', 'coverage', 'report']);
  assert.equal(empty.result.outcome, 'upstream_empty');
  assert.deepEqual(empty.rankedIds, []);
  assert.deepEqual(empty.checks, []);
  assert.deepEqual(empty.result.items, exhausted.result.items);
});

test('changing the trace cannot rewrite the next read or the shared fixture', () => {
  const first = rankFrame(3, 6);
  const intact = structuredClone(first);
  first.checks[0].ref.sourceVersion = 'v2';
  first.checks[0].current.sourceVersion = 'v1';
  first.result.items[0].statement = 'cached text';
  first.rankedIds.reverse();
  first.read.now = 'invalid';
  assert.deepEqual(rankFrame(3, 6), intact);
  for (const args of [[1, 3], [3, 9], [null, 6], [5, '3']]) {
    assert.throws(() => rankFrame(...args), RangeError);
  }
});

test('paired H4/R1 reads match the CLI before human annotations, even with no relevant answer', () => {
  const cli = JSON.parse(execFileSync(process.execPath, ['evaluation/paired-budget.mjs', '--json'], {
    cwd: new URL('../', import.meta.url), encoding: 'utf8',
  }));
  const pair = cli.rows.find(row => row.headSlot === 4 && row.roomSlot === 1);
  const labels = Object.fromEntries([
    ...cli.labels.targets.map(id => [id, 'relevant']),
    ...cli.labels.unrelated.map(id => [id, 'unrelated']),
  ]);
  assert.deepEqual(placements, ['front', 'spread']);
  const reads = [];
  for (const placement of placements) {
    const row = pair[placement];
    for (const budget of budgets) {
      const expected = row['gate' + budget];
      const frame = relevanceFrame(placement, budget);
      assert.deepEqual(frame.pair, { protocol: cli.protocol, headSlot: 4, roomSlot: 1, placement });
      assert.equal(frame.query, cli.query);
      assert.deepEqual(frame.read, cli.read);
      assert.deepEqual(frame.rankedIds, row.rankedIds);
      assert.deepEqual(frame.checks.map(check => check.id), row.rankedIds.slice(0, expected.examined));
      assert.deepEqual(frame.checks.filter(check => check.included).map(check => check.id), expected.ids);
      assert.equal(frame.result.examined, expected.examined);
      assert.equal(frame.result.limit, cli.limit);
      assert.equal(frame.result.candidateBudget, budget);
      assert.equal(frame.result.outcome, expected.outcome);
      assert.deepEqual(frame.result.items.map(item => item.id), expected.ids);
      assert.deepEqual(frame.result.items.map(item => item.statement),
        expected.ids.map(id => cli.snapshot.claims.find(claim => claim.id === id).statement));
      assert.deepEqual(frame.manual, { labels, returned: expected.ids.map(id => ({ id, label: labels[id] })) });
      reads.push(frame.manual.returned.map(item => item.label));
    }
  }
  assert.deepEqual(reads, [[], ['unrelated'], ['unrelated'], ['unrelated', 'relevant']]);
});

test('editing the annotations does not rewrite this result or the next paired read', () => {
  const frame = relevanceFrame('spread', 6);
  const original = structuredClone(frame);
  frame.manual.labels.room = 'relevant';
  frame.manual.returned.shift();
  assert.deepEqual(frame.result, original.result);
  frame.rankedIds.reverse();
  frame.result.items[0].statement = 'altered';
  assert.deepEqual(relevanceFrame('spread', 6), original);
  for (const args of [['empty', 3], ['front', 9], ['spread', '3'], [null, 6]]) {
    assert.throws(() => relevanceFrame(...args), RangeError);
  }
});

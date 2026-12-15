import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { buildIndex, compare, evaluate } from '../evaluation/conflict-lookup.mjs';
import { colourProject } from '../examples/context-conflict.mjs';

const root = new URL('../', import.meta.url);
const read = path => JSON.parse(readFileSync(new URL(path, root)));
const expected = read('tests/fixtures/conflict-lookup.json');
const inputs = read('evaluation/conflict-lookup-cases.json');
const report = evaluate();
const find = name => report.rows.find(row => row.input.name === name);
const run = (...args) => spawnSync(process.execPath, ['evaluation/conflict-lookup.mjs', ...args], {
  cwd: root, encoding: 'utf8', timeout: 10000,
});
const view = { ...colourProject(), generation: 42 };
const query = { ranked: ['a', 'badge', 'b'], inventory: ['a', 'b', 'badge'], index: buildIndex(view.bindings, 42) };

test('the CLI reproduces all hand-labelled reads without consulting test expectations', () => {
  const output = run('--json');
  assert.equal(output.status, 0, output.stderr);
  assert.equal(run('--json').stdout, output.stdout);
  assert.deepEqual(JSON.parse(output.stdout), report);
  assert.deepEqual(report.rows.map(row => row.input), inputs.rows);
  const label = arm => Object.keys(expected.decisions).find(key => expected.decisions[key] === arm.decision);
  assert.deepEqual(report.rows.map(({ input, blind, directed, allRanked, lookup, indexBuild }) => [
    input.name, blind.ids[1], directed.ids[1], lookup.route,
    label(blind), label(directed), label(allRanked), indexBuild.metadataRows, allRanked.extraChecks,
  ]), expected.rows);
  assert.match(run().stdout, /matching-peer\s+\| b R\s+\| a2 \?/);
  const bad = run('input.json');
  assert.equal(bad.status, 1);
  assert.equal(bad.stdout, '');
});

test('one extra position per short arm, including filtered reads; build and probes stay separate', () => {
  for (const { input, blind, directed, allRanked, lookup } of report.rows) {
    assert.deepEqual(blind.ids, input.ranked.slice(0, 2));
    assert.deepEqual(directed.ids, ['a', lookup.id]);
    assert.deepEqual(allRanked.ids, input.ranked);
    for (const arm of [blind, directed, allRanked]) {
      assert.equal(arm.examined, arm.ids.length);
      assert.equal(arm.extraChecks, arm === allRanked ? input.ranked.length - 1 : 1);
    }
    const probes = { 'same-slot': [1, 2], 'no-index': [0, 0], 'wrong-gen': [0, 0], 'no-peer': [1, 1] };
    assert.deepEqual([lookup.keyLookups, lookup.postingIdsRead], probes[lookup.route]);
    if (lookup.route !== 'same-slot') assert.deepEqual(blind, directed);
  }
});

test('a targeted win, a loss to the ranker, and a joint miss all expose their remaining IDs', () => {
  const win = find('hidden');
  assert.deepEqual(win.blind.coverage.unexamined, ['b']);
  assert.deepEqual(win.directed.coverage.unexamined, ['badge']);
  assert.deepEqual(win.directed.slots[0].evidence.map(n => n.sources[0].sourceId), ['brief', 'sketch']);
  const loss = find('matching-peer');
  assert.deepEqual(loss.directed.coverage.unexamined, ['b', 'badge']);
  assert.deepEqual(loss.directed.slots[0].evidence.map(n => [n.value, n.sources[0].sourceId]),
    [['teal', 'brief'], ['teal', 'insert']]);
  assert.equal(loss.directed.slots[0].needsConfirmation, null);
  const miss = find('both-miss');
  assert.deepEqual(miss.directed, loss.directed);
  assert.deepEqual(miss.allRanked.slots, loss.allRanked.slots);
  assert.equal(miss.allRanked.slots[0].needsConfirmation, true);
});

test('an index can nominate an ID but neither grant eligibility nor supply stale words or slots', () => {
  for (const name of ['revoked', 'revision']) {
    const found = find(name).directed;
    assert.deepEqual(found.filtered, ['b']);
    assert.deepEqual(found.statements.map(row => row.id), ['a']);
    assert.ok(!JSON.stringify(found).includes('plum'));
  }
  const current = second => compare({ ...colourProject(second), generation: 42 }, query).directed;
  assert.deepEqual(current({ value: 'teal' }).statements.map(row => row.text),
    ['reader / day / theme / teal', 'reader / day / theme / teal']);
  assert.deepEqual(current({ environment: 'night' }).slots.map(slot => slot.environment), ['day', 'night']);
  const pending = structuredClone(view);
  pending.snapshot.claims[1].status = 'needs_review';
  assert.deepEqual(compare(pending, query).directed.filtered, ['b']);
  const wrongRevision = structuredClone(view);
  wrongRevision.bindings[1].claimVersion = 'c0';
  assert.throws(() => compare(wrongRevision, query), /structured/);
});

test('index order ignores colour, rank and foreign slots, and never changes the original bindings', () => {
  const bindings = structuredClone(view.bindings).reverse();
  for (const row of bindings) Object.defineProperty(row, 'value', { get() { throw new Error('colour read'); } });
  bindings.forEach(Object.freeze);
  Object.freeze(bindings);
  const index = buildIndex([...bindings, { ...inputs.question, id: 'a1', relationshipId: 'other' }], 42);
  assert.deepEqual(index.slots, new Map([...query.index.slots,
    [JSON.stringify(['other', 'reader', 'day', 'theme']), ['a1']]]));
  assert.deepEqual(buildIndex(bindings, 42), query.index);
  assert.deepEqual(compare(view, { ...query, index }).directed, find('hidden').directed);
});

test('wrong-generation hint falls back; an unverified view refuses the read instead', () => {
  for (const generation of [41, 43, null, undefined]) {
    const index = { generation, rows: 3, get slots() { throw new Error('index looked up'); } };
    const result = compare(view, { ...query, index });
    assert.equal(result.lookup.route, 'wrong-gen');
    assert.deepEqual(result.directed, result.blind);
    assert.throws(() => compare({ ...view, generation }, query), /current synthetic view/);
  }
  assert.equal(find('incomplete').indexBuild.generation, 42);
  assert.deepEqual(find('incomplete').directed.coverage.unexamined, ['b']);
});

test('full rank and a current index are insufficient without the independent inventory', () => {
  const closed = find('agreement').allRanked;
  const open = find('no-inventory').allRanked;
  assert.deepEqual(closed.statements, open.statements);
  assert.equal(closed.coverage.extent, 'closed_sample');
  assert.equal(open.coverage.extent, 'unknown_remainder');
  assert.ok(open.slots.every(slot => slot.needsConfirmation === null));
  assert.throws(() => compare(view, { ...query, inventory: ['a', 'b'] }), /Inventory/);
});

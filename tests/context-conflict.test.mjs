import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { colourProject, demonstrate, inspectColours } from '../examples/context-conflict.mjs';

const root = new URL('../', import.meta.url);
const expected = JSON.parse(readFileSync(new URL('tests/fixtures/context-conflict.json', root)));
const inventory = ['a', 'b', 'badge'];
const query = { ranked: ['a', 'badge', 'b'], k: 3, inventory };
const run = (...args) => spawnSync(process.execPath, ['examples/context-conflict.mjs', ...args], {
  encoding: 'utf8', cwd: root, timeout: 10000,
});

test('the public CLI reproduces the separate expectations for all ten synthetic reads', () => {
  const output = run('--json');
  assert.equal(output.status, 0, output.stderr);
  assert.equal(run('--json').stdout, output.stdout);
  const report = JSON.parse(output.stdout);
  assert.deepEqual(report, demonstrate());
  assert.deepEqual(report.rows.map(row => [
    row.name, row.decision, row.coverage.extent,
    row.slots.map(slot => slot.evidence.map(e => e.id).join('+')),
    row.coverage.unexamined,
  ]), expected.rows);
  const plain = run();
  assert.equal(plain.status, 0, plain.stderr);
  assert.match(plain.stdout, /teal \(brief@v1\) vs plum \(sketch@v1\)/);
  assert.match(plain.stdout, /Ask a person/);
  const invalid = run('prefer plum');
  assert.equal(invalid.status, 1);
  assert.equal(invalid.stdout, '');
  assert.match(invalid.stderr, /^Usage:/);
});

test('both citations survive independently of the badge; no winner or mutation', () => {
  const project = colourProject();
  const original = structuredClone(project);
  const { slots: [theme, badge] } = inspectColours(project, query);
  assert.equal(theme.needsConfirmation, true);
  assert.deepEqual(theme.evidence, ['a', 'b'].map((id, index) => ({
    id, claimVersion: 'c1', value: ['teal', 'plum'][index],
    sources: [{ sourceId: ['brief', 'sketch'][index], sourceVersion: 'v1', sourceDigest: null }],
  })));
  assert.equal(badge.needsConfirmation, false);
  assert.equal(badge.evidence[0].value, 'gold');
  theme.evidence[0].sources.pop();
  assert.deepEqual(project, original);
  const same = inspectColours(colourProject({ value: 'teal' }), query);
  assert.deepEqual(same.slots[0].evidence.map(e => e.value), ['teal', 'teal']);
  assert.equal(same.slots[0].needsConfirmation, false);
});

test('entity, environment, field and project stay separate', () => {
  for (const [key, value] of [['entity', 'cover'], ['environment', 'night'], ['field', 'cursor']]) {
    const { slots } = inspectColours(colourProject({ [key]: value }), query);
    assert.equal(slots[1][key], value);
    assert.ok(slots.every(s => s.needsConfirmation === false && s.evidence.length === 1));
  }
  const other = colourProject();
  other.snapshot.claims[1].relationshipId = 'another-project';
  const row = inspectColours(other, { ...query, inventory: ['a', 'badge'] });
  assert.deepEqual(row.filtered, ['b']);
  assert.equal(row.decision, 'none_in_closed_sample');
});

test('the real gate removes withdrawn, expired, out-of-version and unconfirmed notes first', () => {
  const { now, rows } = demonstrate();
  const withdrawn = rows.find(row => row.name === 'withdrawn');
  const expired = rows.find(row => row.name === 'expired');
  assert.equal(withdrawn.changedSource.invalidatedAt, now);
  assert.equal(expired.changedSource.validUntil, now);
  const revised = colourProject({}, { sourceVersion: 'v2' });
  const pending = colourProject();
  pending.snapshot.claims[1].status = 'needs_review';
  for (const row of [withdrawn, expired, inspectColours(revised, query), inspectColours(pending, query)]) {
    assert.equal(row.examined, 3);
    assert.deepEqual(row.filtered, ['b']);
    assert.deepEqual(row.slots.flatMap(s => s.evidence.map(e => e.id)), ['a', 'badge']);
    assert.ok(!JSON.stringify(row).includes('plum'));
  }
});

test('permutations are invariant for the same set, not for different top-two membership', () => {
  const project = colourProject();
  const { orders } = demonstrate();
  assert.equal(orders.length, 6);
  const full = inspectColours(project, query);
  const pairs = new Map();
  let conflicts = 0, checked = 0;
  for (const first of inventory) for (const second of inventory) {
    if (second === first) continue;
    const third = inventory.find(id => id !== first && id !== second);
    const ranked = [first, second, third];
    assert.deepEqual(inspectColours(project, { ...query, ranked }), full);
    const partial = inspectColours(project, { ...query, ranked, k: 2 });
    const order = orders.find(row => row.ranked.join() === ranked.join());
    assert.equal(order.k1, 'none_seen_in_window');
    assert.equal(order.k2, partial.decision);
    assert.equal(order.k3, 'confirm_conflict');
    assert.deepEqual(partial.coverage, { extent: 'known_gap', unexamined: [third] });
    if (pairs.has(third)) assert.deepEqual(partial, pairs.get(third));
    pairs.set(third, partial);
    checked++;
    if (third === 'badge') {
      assert.equal(partial.decision, 'confirm_conflict');
      assert.equal(partial.slots[0].needsConfirmation, true);
      conflicts++;
    } else {
      assert.equal(partial.decision, 'none_seen_in_window');
      assert.ok(partial.slots.every(s => s.needsConfirmation === null));
    }
  }
  assert.deepEqual([checked, pairs.size, conflicts], [6, 3, 2]);
  project.snapshot.claims.reverse();
  project.snapshot.sources.reverse();
  project.bindings.reverse();
  assert.deepEqual(inspectColours(project, { ...query, inventory: [...inventory].reverse() }), full);
});

test('ranks do not certify coverage; repetitions cost positions and unknown tails stay unknown', () => {
  const project = colourProject();
  const repeated = inspectColours(project, { ...query, ranked: ['a', 'a', 'badge', 'b'] });
  assert.equal(repeated.examined, 3);
  assert.deepEqual(repeated.coverage.unexamined, ['b']);
  assert.equal(repeated.decision, 'none_seen_in_window');
  const noList = inspectColours(project, { ranked: ['a', 'badge'], k: 3 });
  assert.deepEqual(noList.coverage, { extent: 'unknown_remainder', unexamined: null });
  assert.equal(noList.decision, 'none_seen_in_window');
  assert.equal(inspectColours(project, { ranked: ['a', 'b'], k: 2 }).decision, 'confirm_conflict');
  for (const wrong of [['a', 'badge'], ['a', 'a', 'badge'], ['a', 'badge', 'other']]) {
    assert.throws(() => inspectColours(project, { ...query, inventory: wrong }), /Inventory/);
  }
});

test('only eligible version-bound host records can supply colours, never statement wording', () => {
  const project = colourProject();
  const [a, b, badge] = project.bindings;
  project.snapshot.claims[1].statement = project.snapshot.claims[0].statement;
  assert.equal(inspectColours(project, query).decision, 'confirm_conflict');
  for (const bad of [null, 'plum', { ...b, value: 'prefer plum' }, { ...b, claimVersion: 'c0' },
    { ...b, relationshipId: 'other' }, { ...b, field: '' }]) {
    assert.throws(() => inspectColours({ ...project, bindings: [a, bad, badge] }, query), /structured/);
  }
  assert.throws(() => inspectColours({ ...project, bindings: [a, b, b, badge] }, query), /structured/);
  const prefix = inspectColours({ ...project, bindings: [a, badge] }, { ...query, k: 2 });
  assert.equal(prefix.decision, 'none_seen_in_window');
});

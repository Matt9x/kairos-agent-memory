import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { colourProject, inspectColours } from '../examples/context-conflict.mjs';
import { buildIndex, compare, evaluate as fixedLookup } from './conflict-lookup.mjs';

const controls = JSON.parse(readFileSync(new URL('./order-sensitivity-cases.json', import.meta.url)));
const policies = ['blind', 'directed'];
const hit = arm => arm.decision === 'confirm_conflict';

function* permutations(list) {
  if (!list.length) yield [];
  else for (const [i, value] of list.entries()) {
    for (const tail of permutations(list.filter((_, j) => j !== i))) yield [value, ...tail];
  }
}

// Scores here only define which adjacent positions may tie. Do not sort a
// second time, cross a score boundary, or infer a real retriever score.
export function* tiedOrders(scores) {
  if (new Set(scores.map(([id]) => id)).size !== scores.length
      || scores.some(([, score], i) => !Number.isFinite(score) || (i && score > scores[i - 1][1]))) {
    throw new Error('Expected distinct IDs with fixed descending score bands');
  }
  const bands = [];
  for (const [id, score] of scores) {
    if (bands.at(-1)?.score !== score) bands.push({ score, ids: [] });
    bands.at(-1).ids.push(id);
  }
  function* join(i, prefix) {
    if (i === bands.length) yield prefix;
    else for (const order of permutations(bands[i].ids)) yield* join(i + 1, [...prefix, ...order]);
  }
  yield* join(0, []);
}

function addPeer(project, id, source, value) {
  // Real confirmation, same evidence checks as the anchor. One distinct
  // source per peer. Transitions and reference versions stay untouched.
  const peer = colourProject({ id, source, value });
  return {
    ...project,
    snapshot: {
      ...project.snapshot,
      sources: [...project.snapshot.sources, peer.snapshot.sources.find(row => row.id === source)],
      claims: [...project.snapshot.claims, peer.snapshot.claims.find(row => row.id === id)],
    },
    bindings: [...project.bindings, peer.bindings.find(row => row.id === id)],
  };
}

function rename(project, alias) {
  const tagged = ({ id, ...row }) => ({ id: alias[id], ...row });
  return {
    ...project,
    snapshot: { ...project.snapshot, claims: project.snapshot.claims.map(tagged) },
    bindings: project.bindings.map(tagged),
  };
}

// Canonical comparison restores original IDs, not revised interpretations.
// Retains the scopes, full current statements, evidence refs and coverage.
function normalized(arm, original = id => id) {
  const order = (a, b) => a < b ? -1 : a > b ? 1 : 0;
  const byId = (a, b) => order(a.id, b.id);
  const { slots, statements, ids, filtered, coverage, ...rest } = arm;
  const revive = ({ id, ...row }) => ({ id: original(id), ...row });
  return {
    ...rest, ids: ids.map(original),
    coverage: { ...coverage, unexamined: coverage.unexamined?.map(original).sort() ?? null },
    filtered: filtered.map(original).sort(), statements: statements.map(revive).sort(byId),
    slots: slots.map(({ evidence, ...slot }) => ({ ...slot, evidence: evidence.map(revive).sort(byId) }))
      .sort((a, b) => order(JSON.stringify([a.entity, a.environment, a.field]), JSON.stringify([b.entity, b.environment, b.field]))),
  };
}

function trace(arm, ids = arm.ids) {
  return { ids, extraChecks: arm.examined - 1, decision: arm.decision, coverage: arm.coverage, filtered: arm.filtered };
}
function paired(result) {
  return { blind: trace(result.blind), directed: trace(result.directed) };
}
function tally(variants) {
  const results = { blindOnly: 0, directedOnly: 0, both: 0, neither: 0 };
  for (const { blind, directed } of variants) {
    if (hit(blind)) results[hit(directed) ? 'both' : 'blindOnly']++;
    else results[hit(directed) ? 'directedOnly' : 'neither']++;
  }
  const perArm = Object.fromEntries(policies.map(arm => {
    const frames = variants.map(row => row[arm]);
    const flags = frames.map(row => Number(hit(row)));
    const count = (items, property, value) => items.filter(row => row[property] === value).length;
    return [arm, {
      min: Math.min(...flags), max: Math.max(...flags), maxWitness: flags.indexOf(Math.max(...flags)), minWitness: flags.indexOf(Math.min(...flags)),
      hits: frames.filter(hit).length,
      noConflict: {
        window: count(frames, 'decision', 'none_seen_in_window'),
        closed: count(frames, 'decision', 'none_in_closed_sample'),
      },
      coverage: {
        knownGap: count(frames.map(row => row.coverage), 'extent', 'known_gap'),
        unknownRemainder: count(frames.map(row => row.coverage), 'extent', 'unknown_remainder'),
        checkedWholeSample: count(frames.map(row => row.coverage), 'extent', 'closed_sample'),
      },
    }];
  }));
  const { blind, directed } = variants[0];
  return { variants: variants.length, default: { blind, directed }, ...results, ties: results.both + results.neither, perArm };
}

function sameInput(view, inventory, indexMode, omitId = 'b') {
  const { generation } = view;
  const metadata = view.bindings.filter(row => indexMode !== 'omit-b' || row.id !== omitId);
  const index = indexMode === 'absent' ? null : buildIndex(metadata, generation - Number(indexMode === 'previous'));
  return { inventory, index };
}

function oldProject(input, generation) {
  const project = { ...colourProject(input.second, input.source), generation };
  return input.extraTeal ? addPeer(project, 'a2', 'insert', 'teal') : project;
}

function idStratum(reference) {
  const { input, inventory, viewGeneration } = reference;
  const { ranked, name } = input;
  const view = oldProject(input, viewGeneration);
  function read(base, order, supplied, omitId) {
    return compare(base, { ranked: order, ...sameInput(base, supplied, input.index, omitId) });
  }
  const { input: ignored, ...base } = reference;
  assert.deepEqual(read(view, ranked, inventory), base, name + ': original result differs');
  const labels = ranked.slice(1);
  const variants = [...permutations(labels)].map(assignment => {
    const alias = Object.fromEntries([['a', 'a'], ...labels.map((id, i) => [id, assignment[i]])]);
    const reversed = new Map(Object.entries(alias).map(([id, label]) => [label, id]));
    const original = label => reversed.get(label);
    const renamed = id => alias[id];
    const ranks = ranked.map(renamed);
    const result = read(rename(view, alias), ranks, inventory?.map(renamed) ?? null, alias.b);
    assert.deepEqual(normalized(result.blind, original), normalized(base.blind));
    assert.deepEqual(normalized(result.allRanked, original), normalized(base.allRanked));
    return { alias, ranked: ranks, ...paired(result), directedOriginalIds: result.directed.ids.map(original) };
  });
  return {
    name, frozenRanked: ranked, extraChecks: 1, indexBuild: base.indexBuild, wholeRanking: trace(base.allRanked),
    tally: tally(variants), variants,
  };
}

function fixedTailStratum(reference) {
  const { scores, closedInventory } = controls.fixedTail;
  const view = oldProject(reference.input, reference.viewGeneration);
  const args = sameInput(view, closedInventory, reference.input.index);
  assert.deepEqual(scores.map(([id]) => id), reference.input.ranked);
  const variants = [...tiedOrders(scores)].map(ranking => ({
    ranked: ranking, ...paired(compare(view, { ...args, ranked: ranking })),
  }));
  return { scores, extraChecks: 1, tally: tally(variants), variants };
}

const factorial = n => Array.from({ length: n }, (_, i) => i + 1).reduce((a, b) => a * b, 1);
function factorialOracle(k) {
  // (3 choose k) * k! * (5-k)! rankings place only matching colours
  // in the first k. Use the closed form, not the replay outcomes.
  const misses = k <= 3 ? factorial(3) / factorial(3 - k) * factorial(5 - k) : 0;
  return { total: factorial(5), expectedBlindHits: factorial(5) - misses, expectedBlindMisses: misses };
}

function oracleStratum(generation) {
  const { scores, secondColour, additionalChecks } = controls.oracle;
  const inventory = scores.map(([id]) => id);
  let view = { ...colourProject(), generation };
  // Use the same synthetic project and clock, but a distinct closed pool.
  // Retain only a from the old experiment; each extra ID has its own source.
  view.snapshot.claims = view.snapshot.claims.filter(row => row.id === 'a');
  view.snapshot.sources = view.snapshot.sources.filter(row => row.id === 'brief');
  view.bindings = view.bindings.filter(row => row.id === 'a');
  for (const id of inventory.slice(1)) {
    view = addPeer(view, id, 'card-' + id, secondColour.includes(id) ? 'plum' : 'teal');
  }
  const index = buildIndex(view.bindings, generation);
  const { relationshipId, entity, environment, field } = view.bindings[0];
  const postings = index.slots.get(JSON.stringify([relationshipId, entity, environment, field])).filter(id => id !== 'a');
  const ranks = [...tiedOrders(scores)];
  const check = ids => trace(inspectColours(view, { ranked: ids, k: ids.length, inventory }), ids);
  const batches = additionalChecks.map(extraChecks => {
    const sameSlot = ['a', ...postings.slice(0, extraChecks)];
    const variants = ranks.map(ranked => {
      const blind = check(ranked.slice(0, 1 + extraChecks));
      const directed = check(sameSlot);
      return { ranked, blind, directed };
    });
    return { extraChecks, closedForm: factorialOracle(extraChecks), tally: tally(variants), variants };
  });
  return { scores, secondColour, indexMetadataRows: index.rows, wholeRanking: check(inventory), batches };
}

export function evaluate() {
  const base = fixedLookup();
  const sha256 = createHash('sha256').update(JSON.stringify(base, null, 2) + '\n').digest('hex');
  assert.equal(sha256, controls.source.sha256, 'The fixed comparison changed');
  return {
    protocol: 'synthetic-order-sensitivity/v1', baseline: { protocol: base.protocol, sha256 },
    idRelabel: base.rows.map(idStratum),
    scoreTie: fixedTailStratum(base.rows.find(row => row.input.name === controls.fixedTail.case)),
    mathematicalTie: oracleStratum(base.currentGeneration),
  };
}

function print(report) {
  console.log('Paired synthetic variants, not independent samples. Hits mean a conflict was seen.');
  const counts = t => [t.blindOnly, t.directedOnly, t.both, t.neither].join('/');
  const summary = t => policies.map(k => (hit(t.default[k]) ? 1 : 0) + ' [' + t.perArm[k].min + ',' + t.perArm[k].max + ']').join(' | ');
  console.log('ID re-label only | Blind default [min,max] | Directed default [min,max] | Blind only / Directed only / Both / Neither');
  for (const { name, tally: t } of report.idRelabel) console.log(name + ' | ' + summary(t) + ' | ' + counts(t));
  console.log('Fixed score bands (+1) | ' + summary(report.scoreTie.tally) + ' | ' + counts(report.scoreTie.tally));
  console.log('\nFive tied peers, two disagree | Blind hits (oracle) | Directed hits | Blind only / Directed only / Both / Neither');
  for (const { extraChecks, closedForm, tally: t } of report.mathematicalTie.batches) {
    console.log('+' + extraChecks + ' | ' + t.perArm.blind.hits + '/' + t.variants + ' (' + closedForm.expectedBlindHits
      + ') | ' + t.perArm.directed.hits + '/' + t.variants + ' | ' + counts(t));
  }
  console.log('Both methods use the identical extra-check count each row. The index has its own build cost.');
  console.log('See --json for the default traces, min/max witnesses, no-conflict counts and coverage.');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (!args.length) print(evaluate());
  else if (args.length === 1 && args[0] === '--json') console.log(JSON.stringify(evaluate(), null, 2));
  else {
    console.error('Usage: node evaluation/order-sensitivity.mjs [--json]');
    process.exitCode = 1;
  }
}

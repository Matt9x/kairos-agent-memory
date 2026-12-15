import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { colourProject, inspectColours } from '../examples/context-conflict.mjs';
import { buildIndex, compare as oldCompare, evaluate as lookupBaseline } from './conflict-lookup.mjs';
import { evaluate as orderBaseline } from './order-sensitivity.mjs';

const controls = JSON.parse(readFileSync(new URL('./ranking-stability-cases.json', import.meta.url)));
const arms = controls.orderOfArms;
const scope = ['stationery', 'reader', 'day', 'theme'];
const slotKey = JSON.stringify(scope);
const isHit = trace => trace.decision === 'confirm_conflict';

function limit(ranked, extraChecks) {
  if (!Array.isArray(ranked) || ranked[0] !== 'a' || ranked.length > 100 || new Set(ranked).size !== ranked.length
      || ranked.some(id => typeof id !== 'string' || !id) || !Number.isInteger(extraChecks)
      || extraChecks < 1 || extraChecks >= ranked.length) throw new Error('Expected the bounded synthetic ranks and budget');
}

// Experimental nomination only. No eligibility, unranked ID, current text
// or colour enters the decision here. Conditional on the supplied vector.
export function nominateRankFirst(ranked, extraChecks, index, generation) {
  limit(ranked, extraChecks);
  const tail = ranked.slice(1);
  const fallback = route => ({ route, indexKeys: 0, postingIdsLoaded: 0, rankedPositions: 0, fallbackPositions: 0, matched: 0, ids: ['a', ...tail.slice(0, extraChecks)] });
  if (index == null) return fallback('no-index');
  if (index.generation !== generation) return fallback('wrong-gen');
  const postings = index.slots.get(slotKey) ?? [];
  const peers = new Set(postings);
  let rankedPositions = 0;
  const selected = [];
  for (const id of tail) {
    rankedPositions++;
    if (peers.has(id)) selected.push(id);
    if (selected.length === extraChecks) break;
  }
  const matched = selected.length;
  const route = !matched ? 'no-peer' : matched === extraChecks ? 'ranked-peers' : 'ranked-partial';
  let fallbackPositions = 0;
  for (const id of tail) {
    if (selected.length === extraChecks) break;
    fallbackPositions++;
    if (!selected.includes(id)) selected.push(id);
  }
  return { route, indexKeys: 1, postingIdsLoaded: postings.length, rankedPositions, fallbackPositions, matched,
    ids: ['a', ...selected] };
}

function peer(view, id, source, value) {
  const item = colourProject({ id, source, value });
  const { snapshot, bindings } = view;
  return {
    ...view,
    snapshot: { ...snapshot, claims: [...snapshot.claims, item.snapshot.claims.find(c => c.id === id)],
      sources: [...snapshot.sources, item.snapshot.sources.find(s => s.id === source)] },
    bindings: [...bindings, item.bindings.find(b => b.id === id)],
  };
}

function project(input, generation, oracle = null) {
  let view = { ...colourProject(input.second, input.source), generation };
  if (oracle) {
    view.snapshot.claims = view.snapshot.claims.filter(c => c.id === 'a');
    view.snapshot.sources = view.snapshot.sources.filter(s => s.id === 'brief');
    view.bindings = view.bindings.filter(b => b.id === 'a');
    for (const [id] of oracle.scores.slice(1)) {
      view = peer(view, id, 'card-' + id, oracle.secondColour.includes(id) ? 'plum' : 'teal');
    }
  }
  if (input.extraTeal) view = peer(view, 'a2', 'insert', 'teal');
  if (input.extraPlum) view = peer(view, 'c', 'late-card', 'plum');
  return view;
}

function rename(view, alias) {
  const map = row => ({ ...row, id: alias[row.id] ?? row.id });
  return { ...view, snapshot: { ...view.snapshot, claims: view.snapshot.claims.map(map) }, bindings: view.bindings.map(map) };
}

function trace(result, ids = result.ids) {
  return { ids, extraChecks: result.examined - 1, decision: result.decision, coverage: result.coverage, filtered: result.filtered };
}

function replay(view, { ranked, inventory, mode, extraChecks, generation, omitId = 'b', archived }) {
  limit(ranked, extraChecks);
  if (view.generation !== generation) throw new Error('Expected the independently selected current view');
  // All three methods must pick from the SAME supplied ID pool.
  const candidatePool = new Set(ranked);
  const metadata = view.bindings.filter(b => candidatePool.has(b.id) && (mode !== 'omit-b' || b.id !== omitId));
  const index = mode === 'absent' ? null : buildIndex(metadata, generation - Number(mode === 'previous'));
  const query = { ranked, inventory, index };
  const check = ids => trace(inspectColours(view, { ranked: ids, k: ids.length, inventory }), ids);
  const nomination = nominateRankFirst(ranked, extraChecks, index, generation);
  const rankFirst = check(nomination.ids);
  let blind, directed, allRanked;
  if (extraChecks === 1) {
    const result = oldCompare(view, query);
    blind = trace(result.blind);
    directed = trace(result.directed);
    allRanked = trace(result.allRanked);
  } else {
    // Only the five-peer setup uses k>1. The archived v31 code uses
    // exactly this same-slot ID prefix. Its full output is checked below.
    const [anchor] = ranked;
    const peers = index.slots.get(slotKey).filter(id => id !== anchor);
    assert.ok(peers.length >= extraChecks);
    blind = check(ranked.slice(0, extraChecks + 1));
    directed = check([anchor, ...peers.slice(0, extraChecks)]);
  }
  if (archived) {
    assert.deepEqual(blind, archived.blind, 'The original rank prefix changed');
    assert.deepEqual(directed, archived.directed, 'The original ID lookup changed');
  }
  assert.equal(rankFirst.extraChecks, blind.extraChecks);
  assert.equal(directed.extraChecks, blind.extraChecks);
  return {
    ranked, logicalIndexRows: index?.rows ?? 0, nomination, blind, directed, rankFirst,
    ...(allRanked ? { allRanked } : {}),
  };
}

function summarize(rows) {
  const rules = Object.fromEntries(arms.map(arm => {
    const observations = rows.map(r => r[arm]);
    const outcomes = observations.map(r => Number(isHit(r)));
    const min = Math.min(...outcomes), max = Math.max(...outcomes);
    const count = (key, value) => observations.filter(r => r[key] === value).length;
    const coverage = extent => observations.filter(r => r.coverage.extent === extent).length;
    return [arm, {
      default: observations[0], min, max, minWitness: outcomes.indexOf(min), maxWitness: outcomes.indexOf(max),
      hits: outcomes.filter(Boolean).length, noConflictInWindow: count('decision', 'none_seen_in_window'),
      noConflictInClosedSample: count('decision', 'none_in_closed_sample'),
      knownGap: coverage('known_gap'), unknownRemainder: coverage('unknown_remainder'), closedSample: coverage('closed_sample'),
    }];
  }));
  function deltas(left, right) {
    const scores = rows.map(r => Number(isHit(r[left])) - Number(isHit(r[right])));
    return { leftOnly: scores.filter(n => n === 1).length, rightOnly: scores.filter(n => n === -1).length,
      tie: scores.filter(n => n === 0).length, bothSeen: rows.filter(r => isHit(r[left]) && isHit(r[right])).length };
  }
  const probes = rows.map(r => r.nomination.rankedPositions);
  return {
    count: rows.length, rules, rankVsId: deltas('rankFirst', 'directed'), rankVsBlind: deltas('rankFirst', 'blind'),
    rankedPositionsExamined: { default: probes[0], min: Math.min(...probes), max: Math.max(...probes) },
  };
}

function fingerprint(result) {
  return createHash('sha256').update(JSON.stringify(result, null, 2) + '\n').digest('hex');
}

export function evaluate() {
  const order = orderBaseline(), lookup = lookupBaseline();
  const source = { order: fingerprint(order), lookup: fingerprint(lookup) };
  assert.deepEqual(source, controls.source, 'A frozen source report changed');
  const generation = lookup.currentGeneration;
  function read(view, ranked, inventory, extraChecks, mode, omitId, archived) {
    return replay(view, { ranked, inventory, extraChecks, mode, omitId, archived, generation });
  }
  const idRelabel = order.idRelabel.map(old => {
    const { name, variants } = old;
    const ref = lookup.rows.find(r => r.input.name === name);
    const view = project(ref.input, generation);
    const rows = variants.map(v => {
      const inventory = ref.inventory?.map(id => v.alias[id]) ?? null;
      return { alias: v.alias, ...read(rename(view,v.alias), v.ranked, inventory, 1, ref.input.index, v.alias.b, v) };
    });
    return { name, summary: summarize(rows), rows };
  });
  const tailBase = lookup.rows.find(r => r.input.name === 'matching-peer');
  const shape = project(tailBase.input,generation);
  const oldTail = order.scoreTie;
  const fixedTail = oldTail.variants.map(v => read(shape,v.ranked,tailBase.inventory,1,null,'b',v));
  const oracle = order.mathematicalTie;
  const tiedView = project({}, generation, oracle);
  const complete = oracle.scores.map(([id]) => id);
  const fiveTied = oracle.batches.map(({ extraChecks, variants }) => {
    const rows = variants.map(v => read(tiedView,v.ranked,complete,extraChecks,null,'b',v));
    return { extraChecks, summary:summarize(rows), rows };
  });
  const counterexamples = controls.controls.map(input => {
    const view = rename(project(input.project,generation),input.alias ?? {});
    const ranked = input.semanticRank.map(id => input.alias?.[id] ?? id);
    // The archived project inventory is independent of this rebuilt view.
    // The two enlarged controls declare their extra fixture ID explicitly.
    const complete = [...lookup.rows[0].inventory, ...(input.project.extraTeal ? ['a2'] : []),
      ...(input.project.extraPlum ? ['c'] : [])].map(id => input.alias?.[id] ?? id);
    const inventory = input.open ? null : complete;
    const result = read(view,ranked,inventory,1,null,'b');
    const readAll = inspectColours(view, { ranked: complete, k: complete.length, inventory });
    return { name: input.name, ...result, fullFixture: trace(readAll,complete) };
  });
  return {
    protocol: 'synthetic-ranking-stability/v1', source, generation, arms, idRelabel,
    fixedTail: { scores: oldTail.scores, summary: summarize(fixedTail), rows: fixedTail },
    fiveTied, counterexamples,
  };
}

function print(report) {
  const fmt = s => arms.map(k => s.rules[k].hits + '/' + s.count).join(' | ');
  console.log('Rank-first is experimental. Same number of additional source checks; not the same total work.');
  console.log('Treatment | Next rank | Original ID order | Same field, rank-first');
  for (const x of report.idRelabel) console.log(x.name + ' | ' + fmt(x.summary));
  console.log('Only tied scores move | ' + fmt(report.fixedTail.summary));
  for (const r of report.fiveTied) console.log('Five tied +'+ r.extraChecks + ' | ' + fmt(r.summary));
  console.log('\nCounterexamples | Next rank | Original ID order | Rank-first | Rank-first coverage');
  for (const x of report.counterexamples) {
    console.log([x.name, ...arms.map(k => x[k].ids[1] + ' ' + (isHit(x[k])?'review':'unseen')), x.rankFirst.coverage.extent].join(' | '));
  }
  console.log('--json includes default traces, extrema, paired wins/losses/ties, coverage and nomination cost.');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (!args.length) print(evaluate());
  else if (args.length === 1 && args[0] === '--json') console.log(JSON.stringify(evaluate(), null, 2));
  else {
    console.error('Usage: node evaluation/ranking-stability.mjs [--json]');
    process.exitCode = 1;
  }
}

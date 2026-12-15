import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { colourProject, inspectColours } from '../examples/context-conflict.mjs';
import { applyMemoryCommand } from '../src/features/memory/memoryCore.mjs';

const cases = JSON.parse(readFileSync(new URL('./conflict-lookup-cases.json', import.meta.url)));
const { question, anchor, currentGeneration } = cases;
const key = ({ relationshipId, entity, environment, field }) =>
  JSON.stringify([relationshipId, entity, environment, field]);

// ID-only postings. The builder sees slot metadata, not colour, rank,
// validity or the expected decision. Ties break by ID, not by disagreement.
export function buildIndex(bindings, generation) {
  const slots = new Map();
  let rows = 0;
  for (const binding of bindings) {
    const slot = key(binding);
    if (!slots.has(slot)) slots.set(slot, []);
    slots.get(slot).push(binding.id);
    rows++;
  }
  for (const ids of slots.values()) ids.sort();
  return { generation, slots, rows };
}

function nominate(index, next) {
  const trace = { keyLookups: 0, postingIdsRead: 0 };
  const fallback = reason => ({ ...trace, route: reason, id: next });
  if (!index) return fallback('no-index');
  if (index.generation !== currentGeneration) return fallback('wrong-gen');
  trace.keyLookups++;
  for (const id of index.slots.get(key(question)) ?? []) {
    trace.postingIdsRead++;
    if (id !== anchor) return { ...trace, route: 'same-slot', id };
  }
  return fallback('no-peer');
}

// Three separate reads of one coherent view. The host states which slot
// it is asking about, so selecting a peer does not need a preliminary read.
export function compare(view, { ranked, inventory, index }) {
  if (view?.generation !== currentGeneration) throw new Error('Expected the current synthetic view');
  if (ranked[0] !== anchor || ranked.length < 2) throw new Error('Expected anchor and next position');
  function check(ids) {
    const result = inspectColours(view, { ranked: ids, k: ids.length, inventory });
    // Audit only current, eligible statements. The original slot rule uses
    // version-bound structured values; it never parses these strings.
    const statements = result.slots.flatMap(slot => slot.evidence.map(note => ({
      id: note.id, text: view.snapshot.claims.find(c => c.id === note.id).statement,
    })));
    return { ids, extraChecks: result.examined - 1, ...result, statements };
  }
  const lookup = nominate(index, ranked[1]);
  return {
    viewGeneration: view.generation, inventory,
    indexBuild: { generation: index?.generation ?? null, metadataRows: index?.rows ?? 0 },
    lookup, blind: check(ranked.slice(0, 2)), directed: check([anchor, lookup.id]), allRanked: check(ranked),
  };
}

// A third theme note with its own source and the same colour as the brief.
// Its ID sorts before b, although the retriever puts it last.
function addAgreement(project) {
  const { snapshot, bindings } = project;
  const original = snapshot.claims.find(c => c.id === anchor);
  const source = { ...snapshot.sources.find(s => s.id === 'brief'), id: 'insert' };
  const peer = {
    ...original, id: 'a2', status: 'candidate', transitions: [],
    sources: [{ ...original.sources[0], sourceId: source.id }],
  };
  const before = { ...snapshot, claims: [...snapshot.claims, peer], sources: [...snapshot.sources, source] };
  const approved = applyMemoryCommand(before, {
    kind: 'confirm', claimId: peer.id, relationshipId: peer.relationshipId, now: peer.createdAt,
  });
  return { snapshot: approved, bindings: [...bindings, { ...bindings.find(b => b.id === anchor), id: peer.id }] };
}

function run(input) {
  const base = colourProject(input.second, input.source);
  const project = input.extraTeal ? addAgreement(base) : base;
  const inventory = input.open ? null : [...cases.closedIds, ...(input.extraTeal ? ['a2'] : [])];
  const metadata = project.bindings.filter(b => input.index !== 'omit-b' || b.id !== 'b');
  const index = input.index === 'absent' ? null : buildIndex(metadata, input.index === 'previous' ? 41 : 42);
  // These view labels are fixed host inputs, not read back from the index.
  const view = { ...project, generation: 42 };
  return { input, ...compare(view, { ranked: input.ranked, index, inventory }) };
}

export function evaluate() {
  return {
    protocol: cases.protocol, question, currentGeneration, anchor,
    cost: 'Additional candidate positions checked after a. Only directed uses an index; build and lookup separate.',
    rows: cases.rows.map(run),
  };
}

function print({ rows }) {
  console.log('Synthetic reader / day / theme | R = review conflict; ? = none seen yet; - = none in closed sample.');
  console.log('Case          | Blind +1 | Directed +1 | All +N | Route     | Index rows built');
  const symbols = { confirm_conflict: 'R', none_seen_in_window: '?', none_in_closed_sample: '-' };
  const show = arm => (arm.ids[1] + ' ' + symbols[arm.decision]);
  for (const { input, lookup, indexBuild, blind, directed, allRanked } of rows) {
    console.log([input.name.padEnd(13), show(blind).padEnd(8), show(directed).padEnd(11),
      ('+' + allRanked.extraChecks + ' ' + symbols[allRanked.decision]).padEnd(6),
      lookup.route.padEnd(9), indexBuild.metadataRows].join(' | '));
  }
  console.log('Only same-slot uses a peer. Otherwise directed falls back to the next rank.');
  console.log('+N counts extra candidate checks, not time. --json: citations, unchecked IDs and lookup work.');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (!args.length) print(evaluate());
  else if (args.length === 1 && args[0] === '--json') console.log(JSON.stringify(evaluate(), null, 2));
  else {
    console.error('Usage: node evaluation/conflict-lookup.mjs [--json]');
    process.exitCode = 1;
  }
}

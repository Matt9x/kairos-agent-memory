import { fileURLToPath } from 'node:url';
import { applyMemoryCommand } from '../src/features/memory/memoryCore.mjs';
import { recallRanked } from './ranked-recall.mjs';

const relationshipId = 'stationery';
const recordedAt = '2026-09-15T00:00:00.000Z';
const now = '2026-09-15T00:00:01.000Z';

// Host data, not inferred from text and not part of the persistence protocol.
// Each colour slot is explicitly single-valued within this synthetic project.
export function colourProject(second = {}, change = {}) {
  const slot = { entity: 'reader', environment: 'day', field: 'theme' };
  const entries = [
    { ...slot, id: 'a', source: 'brief', value: 'teal' },
    { ...slot, id: 'b', source: 'sketch', value: 'plum', ...second },
    { ...slot, id: 'badge', source: 'legend', field: 'badge', value: 'gold' },
  ];
  const bindings = entries.map(({ source, ...data }) => ({ ...data, relationshipId, claimVersion: 'c1' }));
  const sources = entries.map(({ source, entity, environment, field, value }) => ({
    id: source, relationshipId, sourceVersion: 'v1', sourceDigest: null, visibility: 'active',
    content: [entity, environment, field, value].join(' / '),
  }));
  const claims = entries.map(({ id, source }, i) => ({
    id, relationshipId, status: 'candidate', visibility: 'active', statement: sources[i].content,
    sourceVersion: 'c1', sourceDigest: null, createdAt: recordedAt, updatedAt: recordedAt,
    sources: [{ sourceId: source, sourceVersion: 'v1', sourceDigest: null }],
  }));
  const state = claims.reduce((snapshot, claim) => applyMemoryCommand(snapshot, {
    relationshipId, kind: 'confirm', claimId: claim.id, now: recordedAt,
  }), { relationships: [{ id: relationshipId, state: 'active' }], sources, claims });
  // Withdrawals happen after the three notes have been confirmed.
  const current = sources.map(s => s.id === 'sketch' ? { ...s, ...change } : s);
  return { snapshot: { ...state, sources: current }, bindings };
}

function readBinding(bindings, claim) {
  const matches = bindings.filter(row => row?.relationshipId === relationshipId
    && row.id === claim.id && row.claimVersion === claim.sourceVersion);
  const [row] = matches;
  if (matches.length !== 1 || !['reader', 'cover'].includes(row.entity)
      || !['day', 'night'].includes(row.environment)
      || !['theme', 'badge', 'cursor'].includes(row.field)
      || !['teal', 'plum', 'gold'].includes(row.value)) {
    throw new TypeError('Expected one structured colour binding for each eligible claim revision');
  }
  return row;
}

// Only an independently declared inventory can close this sample. Exhausting
// the supplied hits, counting positions or seeing one value cannot do that.
function coverageOf(snapshot, inventory, checked) {
  if (inventory == null) return { extent: 'unknown_remainder', unexamined: null };
  const scope = snapshot.claims.filter(c => c.relationshipId === relationshipId);
  if (!Array.isArray(inventory) || new Set(inventory).size !== inventory.length
      || scope.length !== inventory.length || !scope.every(c => inventory.includes(c.id))) {
    throw new TypeError('Inventory must match the closed project sample');
  }
  const unexamined = inventory.filter(id => !checked.has(id)).sort();
  return { extent: unexamined.length ? 'known_gap' : 'closed_sample', unexamined };
}

export function inspectColours({ snapshot, bindings }, { ranked, k, inventory }) {
  const prefix = ranked.slice(0, k);
  const hits = prefix.map(claimId => ({ metadata: { claimId } }));
  // Ask for every eligible ID in the prefix, before any display truncation.
  const { items, examined } = recallRanked(snapshot, hits, {
    relationshipId, now, candidateBudget: k, limit: k,
  });
  const checked = new Set(prefix);
  const coverage = coverageOf(snapshot, inventory, checked);
  const eligible = items.map(item => item.id).sort(); // stable presentation, not precedence
  const groups = new Map();
  for (const id of eligible) {
    const claim = snapshot.claims.find(c => c.id === id);
    const { entity, environment, field, value } = readBinding(bindings, claim);
    const key = JSON.stringify([relationshipId, entity, environment, field]);
    if (!groups.has(key)) groups.set(key, { entity, environment, field, evidence: [] });
    groups.get(key).evidence.push({
      id, claimVersion: claim.sourceVersion, value, sources: claim.sources.map(ref => ({ ...ref })),
    });
  }

  const slots = [...groups.values()];
  for (const slot of slots) {
    const conflict = new Set(slot.evidence.map(note => note.value)).size > 1;
    // Silence in a prefix is not clearance for a single exposed value.
    slot.needsConfirmation = conflict ? true : coverage.extent === 'closed_sample' ? false : null;
  }
  const decision = slots.some(slot => slot.needsConfirmation) ? 'confirm_conflict'
    : coverage.extent === 'closed_sample' ? 'none_in_closed_sample' : 'none_seen_in_window';
  const filtered = [...checked].filter(id => !eligible.includes(id)).sort();
  return { decision, coverage, examined, filtered, slots };
}

export function demonstrate() {
  const current = colourProject();
  // The host knows the complete IDs for these cases, except the open feed.
  const inventory = ['a', 'b', 'badge'];
  const ranked = ['a', 'badge', 'b'];
  function row(name, project = current, input = {}) {
    const query = { inventory, ranked, k: 3, ...input };
    const result = inspectColours(project, query);
    const record = { name, query: structuredClone(query), ...result };
    if (result.filtered.includes('b')) {
      const { id, invalidatedAt, validUntil } = project.snapshot.sources.find(s => s.id === 'sketch');
      record.changedSource = { id, invalidatedAt: invalidatedAt ?? null, validUntil: validUntil ?? null };
    }
    return record;
  }
  // Compare every order of the same three IDs; these are not traffic samples.
  const orders = [];
  for (const last of inventory) {
    const pair = inventory.filter(id => id !== last);
    for (const order of [[...pair, last], [...pair.toReversed(), last]]) {
      const result = k => inspectColours(current, { inventory, ranked: order, k }).decision;
      orders.push({ ranked: order, k1: result(1), k2: result(2), k3: result(3) });
    }
  }
  return {
    protocol: 'synthetic-colour-conflict/v1', relationshipId, recordedAt, now, orders,
    rows: [
      row('two-values'),
      row('same-value', colourProject({ value: 'teal' })),
      row('other-entity', colourProject({ entity: 'cover' })),
      row('other-environment', colourProject({ environment: 'night' })),
      row('other-field', colourProject({ field: 'cursor' })),
      row('withdrawn', colourProject({}, { invalidatedAt: now })),
      row('expired', colourProject({}, { validUntil: now })),
      row('known-tail', current, { k: 2 }),
      row('open-feed', current, { ranked: ['a', 'badge'], inventory: null, k: 2 }),
      row('conflict-in-prefix', current, { ranked: ['b', 'a', 'badge'], k: 2 }),
    ],
  };
}

function print({ rows, orders }) {
  const slot = rows[0].slots.find(item => item.needsConfirmation);
  const describe = ({ value, sources: [ref] }) => value + ' (' + ref.sourceId + '@' + ref.sourceVersion + ')';
  console.log('Synthetic reader / day / theme: ' + slot.evidence.map(describe).join(' vs '));
  console.log('Ask a person to confirm. No winner chosen or settings changed.\n');
  console.log('Case               | Checked | Coverage          | Decision');
  for (const { name, examined, coverage, decision } of rows) {
    console.log([name.padEnd(18), String(examined).padEnd(7), coverage.extent.padEnd(17), decision].join(' | '));
  }
  const count = key => orders.filter(row => row[key] === 'confirm_conflict').length;
  console.log('\nConflicts seen across all ' + orders.length + ' orders of the same three IDs: '
    + ['k1', 'k2', 'k3'].map(key => key + ': ' + count(key)).join(' | '));
  console.log('Checked counts rank positions. Use --json for each field, citation and known gap.');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (!args.length) print(demonstrate());
  else if (args.length === 1 && args[0] === '--json') console.log(JSON.stringify(demonstrate(), null, 2));
  else {
    console.error('Usage: node examples/context-conflict.mjs [--json]');
    process.exitCode = 1;
  }
}

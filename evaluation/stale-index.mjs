import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  applyMemoryCommand, buildMemoryIndex, reconcileMemorySources,
} from '../src/features/memory/memoryCore.mjs';
import { recallRanked } from '../examples/ranked-recall.mjs';
import { input } from './stale-index-cases.mjs';

const { read, indexedAt, editedAt, confirmedAt, withdrawnAt, menus, query } = input;
const { relationshipId } = read;
const digest = text => createHash('sha256').update(text).digest('hex');
const ref = ({ id, sourceVersion, sourceDigest }) => ({ sourceId: id, sourceVersion, sourceDigest });
const confirm = (state, claimId, now) => applyMemoryCommand(state, { relationshipId, claimId, now, kind: 'confirm' });

function originalMenus() {
  const sources = menus.map(({ id, before }) => ({
    id: 'menu-' + id, content: before, sourceVersion: 'v1', sourceDigest: digest(before),
    relationshipId, visibility: 'active',
  }));
  const claims = menus.map(({ id, before }, i) => ({
    id, statement: before, sourceVersion: 'c1', sourceDigest: digest(before), sources: [ref(sources[i])],
    relationshipId, status: 'candidate', visibility: 'active', createdAt: indexedAt, updatedAt: indexedAt,
  }));
  const base = { relationships: [{ id: relationshipId, state: 'active' }], sources, claims };
  return claims.reduce((state, { id }) => confirm(state, id, indexedAt), base);
}

function updateMenus(initial) {
  const sources = initial.sources.map((source, i) => {
    const content = menus[i].after;
    return content ? { ...source, content, sourceVersion: 'v2', sourceDigest: digest(content) } : source;
  });
  let state = reconcileMemorySources({ ...initial, sources }, { relationshipId, now: editedAt });
  for (const [i, { id, after }] of menus.entries()) {
    if (!after) continue;
    state = applyMemoryCommand(state, {
      kind: 'edit', relationshipId, claimId: id, now: editedAt, statement: after,
      sourceVersion: 'c2', sourceDigest: digest(after), sources: [ref(sources[i])],
    });
  }
  // Explicit fixture confirmations, never inferred from a text match.
  for (const { id, after } of menus) if (after) state = confirm(state, id, confirmedAt);
  return {
    ...state,
    sources: sources.map((source, i) => menus[i].withdrawn ? { ...source, invalidatedAt: withdrawnAt } : source),
  };
}

// Simulate a host that keeps only the ordered IDs from a literal index.
// This is not searchMemory(oldIndex, current), which also checks revisions.
function postings(index) {
  return [...index].filter(([, entry]) => entry.text.includes(query)).map(([id]) => id);
}

function run(current, rankedIds, recheck = false) {
  const hits = rankedIds.map(claimId => ({ metadata: { claimId } }));
  const gate = recallRanked(current, hits, read);
  const textChecks = [];
  const delivered = gate.items.filter(({ id, statement }) => {
    if (!recheck) return true;
    // Fixed lowercase ASCII query. Check only already eligible current text.
    const matches = statement.toLowerCase().includes(query);
    textChecks.push({ id, matches });
    return matches;
  });
  const ids = delivered.map(item => item.id);
  const { offTopic, newMatch, retainedMatch, ineligible } = input.labels;
  const kept = id => ids.includes(id);
  const score = {
    offTopicReturned: offTopic.filter(kept), newMatchesMissed: newMatch.filter(id => !kept(id)),
    retainedMatchesKept: retainedMatch.filter(kept), ineligibleReturned: ineligible.filter(kept),
  };
  return { rankedIds, gate, textChecks, delivered, score };
}

export function evaluate() {
  const initial = originalMenus();
  const oldIds = postings(buildMemoryIndex(initial));
  const current = updateMenus(initial);
  const freshIds = postings(buildMemoryIndex(current));
  return {
    protocol: 'synthetic-stale-index/v1', input, initial, current,
    rows: {
      cached: run(current, oldIds),
      rebuilt: run(current, freshIds),
      rechecked: run(current, oldIds, true),
    },
  };
}

function print({ rows }) {
  console.log('Synthetic menus | query "' + query + '" | ' + menus.length + ' IDs | output cap ' + read.limit);
  console.log('Index      | Gated | Extra checks | Delivered | Off topic | New hits missed | Withdrawn');
  for (const [name, { gate, textChecks, delivered, score }] of Object.entries(rows)) {
    const costs = gate.examined + '/' + gate.candidateBudget;
    const ids = delivered.map(item => item.id).join(', ') || 'none';
    const wrong = score.offTopicReturned.length + '/' + delivered.length;
    const missed = score.newMatchesMissed.length + '/' + input.labels.newMatch.length;
    console.log([name.padEnd(10), costs.padEnd(5), String(textChecks.length).padEnd(12), ids.padEnd(9),
      wrong.padEnd(9), missed.padEnd(15), score.ineligibleReturned.length].join(' | '));
  }
  console.log('Extra checks inspect only returned text. No refills. Index builds and scans are not counted.');
  console.log('Use --json for menus, versions, original gates and final items. See evaluation/STALE-INDEX.md.');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const result = evaluate();
  if (process.argv.includes('--json')) console.log(JSON.stringify(result, null, 2));
  else print(result);
}

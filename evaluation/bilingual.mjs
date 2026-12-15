import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  applyMemoryCommand, buildMemoryIndex, searchMemory,
} from '../src/features/memory/memoryCore.mjs';

const fixture = readFileSync(new URL('./bilingual-cases.json', import.meta.url));
const input = JSON.parse(fixture);
const sha = value => createHash('sha256').update(value).digest('hex');
const { scope: relationshipId, indexedAt, readAt, limit, withdrawn } = input;

function setup() {
  const sources = [];
  const claims = Object.entries(input.notes).map(([id, statement]) => {
    const ref = { sourceId: 'source-' + id, sourceVersion: 'v1', sourceDigest: sha(statement) };
    sources.push({
      id: ref.sourceId, relationshipId, visibility: 'active', content: statement,
      sourceVersion: ref.sourceVersion, sourceDigest: ref.sourceDigest,
    });
    return {
      id, statement, relationshipId, visibility: 'active', status: 'candidate', sources: [ref],
      sourceVersion: 'c1', sourceDigest: null, createdAt: indexedAt, updatedAt: indexedAt,
    };
  });
  const initial = { relationships: [{ id: relationshipId, state: 'active' }], claims, sources };
  const active = claims.reduce((state, { id }) => applyMemoryCommand(state, {
    kind: 'confirm', claimId: id, relationshipId, now: indexedAt,
  }), initial);
  const current = structuredClone(active);
  current.sources.find(row => row.id === 'source-' + withdrawn).invalidatedAt = readAt;
  return { active, current };
}

// Count a block only when the same query actually found the old ID in the
// active control. An unrelated but current item is not a provenance failure.
export function score(rows) {
  const counts = {
    queries: rows.length, targets: 0, missed: 0, liveHits: 0, offTopic: 0,
    matchedWhileActive: 0, blocked: 0, staleReturned: 0,
  };
  for (const { active, current, relevant } of rows) {
    const live = current.filter(id => id !== withdrawn);
    counts.targets += relevant.length;
    counts.missed += relevant.filter(id => !live.includes(id)).length;
    counts.liveHits += live.length;
    counts.offTopic += live.filter(id => !relevant.includes(id)).length;
    if (active.includes(withdrawn)) {
      counts.matchedWhileActive++;
      if (!current.includes(withdrawn)) counts.blocked++;
    }
    if (current.includes(withdrawn)) counts.staleReturned++;
  }
  return counts;
}

export function evaluate() {
  const { active, current } = setup();
  const index = buildMemoryIndex(active);
  const search = (snapshot, query) => searchMemory(index, snapshot, {
    relationshipId, now: readAt, query, limit,
  }).map(hit => hit.claimId);
  const run = ({ id, relevant }, query) => ({
    id, query, active: search(active, query), current: search(current, query), relevant,
  });
  const direct = input.cases.map(row => run(row, row.query));
  const pairs = input.cases.filter(row => row.spaced);
  const spaced = pairs.map(row => run(row, row.spaced));
  const paired = direct.filter(row => pairs.some(pair => pair.id === row.id));
  return {
    protocol: 'synthetic-bilingual-lexical/v1', input, fixtureSHA256: sha(fixture), direct, spaced,
    counts: { direct: score(direct), paired: score(paired), spaced: score(spaced) },
  };
}

function print({ counts, direct, spaced }) {
  console.log('Synthetic bilingual keywords | ' + input.poolSize + ' claims | output cap ' + limit);
  console.log('Query set     | Queries | Missed/targets | Off-topic/live | Blocked/matched | Stale hits');
  for (const [name, c] of Object.entries(counts)) {
    const ratio = (a, b) => a + '/' + b;
    console.log([name.padEnd(13), String(c.queries).padEnd(7), ratio(c.missed, c.targets).padEnd(14),
      ratio(c.offTopic, c.liveHits).padEnd(14), ratio(c.blocked, c.matchedWhileActive).padEnd(15),
      c.staleReturned].join(' | '));
  }
  console.log('Paired is a subset of direct. Compare only paired vs spaced (manual spaces).');
  const show = row => row.query + ' → ' + (row.current.join(', ') || 'none');
  for (const row of spaced) {
    console.log(show(direct.find(original => original.id === row.id)) + ' | ' + show(row));
  }
  console.log('Use --json for all queries and IDs. See evaluation/BILINGUAL.md.');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const report = evaluate();
  if (process.argv.includes('--json')) console.log(JSON.stringify(report, null, 2));
  else print(report);
}

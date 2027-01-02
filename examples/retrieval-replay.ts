import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { sha256Hex } from '../src/code-provenance/fileResolver.js';
import { buildMemoryIndex, explainMemoryEligibilityBatch } from '../src/core/memoryCore.js';
import { createMemoryPersistenceAdapter } from '../src/core/persistenceAdapter.js';
import type { MemorySearchResult, TraceEvent } from '../src/core/types.js';
import { HybridRetriever, reciprocalRankFusion, type RetrieverPort } from '../src/storage/retrieverPort.js';
import { SqliteMemoryStore, type LocalGateRequest } from '../src/storage/sqliteStore.js';
import { KAIROS_VERSION } from '../src/version.js';
import {
  distractors, facts, families, questions, type Distractor, type QueryCase,
} from './replay/retrieval-fixtures.js';

const arms = ['fts', 'aliases', 'external'] as const;
type Arm = (typeof arms)[number];
const controls = Object.keys(distractors) as Distractor[];
const allowed = new Set<string>(facts.map(([id]) => id));
const scopeId = 'fixture';
const before = '2026-01-01T00:00:00.000Z';
const now = '2026-01-02T00:00:00.000Z';
const limit = 10;

// Observe the actual adaptive windows. The production method makes every decision.
class ProbeStore extends SqliteMemoryStore {
  windows: string[][] = [];
  originalQuery = '';

  override gateCandidates(scope: string, ids: readonly string[], request: LocalGateRequest) {
    assert.equal(scope, scopeId);
    assert.equal(request.query, this.originalQuery, 'An expansion reached the live matching contract');
    assert.equal(request.gateMode, 'fail-closed-with-hints');
    this.windows.push([...ids]);
    return super.gateCandidates(scope, ids, request);
  }
}

async function seed(store: ProbeStore) {
  store.ensureScope(scopeId);
  store.ensureScope('other');
  const adapter = createMemoryPersistenceAdapter(store);
  const source = (id: string, content: string, sourceVersion = 'original') => ({
    id: `src-${id}`, content, sourceVersion, sourceDigest: sha256Hex(content),
  });
  async function add(id: string, statement: string, content: string, control?: Distractor) {
    const base = { scopeId: control === 'foreign' ? 'other' : scopeId, now: before };
    const row = source(id, content);
    await adapter.execute({ ...base, commandId: `write-${id}`, kind: 'upsert_source', source: row });
    await adapter.execute({
      ...base, commandId: `add-${id}`, kind: 'propose_claim', claimId: id, statement,
      sourceVersion: row.sourceVersion, sourceDigest: row.sourceDigest,
      sources: [{ sourceId: row.id, sourceVersion: row.sourceVersion, sourceDigest: row.sourceDigest }],
      confirmationPolicy: control === 'pending' ? 'strict' : 'grounded',
      validUntil: control === 'expired' ? now : null,
    });
  }

  for (const [id, statement, content] of facts) await add(id, statement, content);
  for (const control of controls) {
    await add(`x-${control}`, `CANARY-${control}-body ${distractors[control]}`, `CANARY-${control}-source`, control);
  }
  await adapter.execute({
    scopeId, now, commandId: 'change', kind: 'upsert_source',
    source: source('x-stale', 'CANARY-new-source', 'changed'),
  });
  await adapter.execute({
    scopeId, now, commandId: 'delete', kind: 'delete', claimId: 'x-deleted', receiptId: 'deletion',
  });
  store.rebuildSearchIndex();
}

// A deliberately incomplete topic dictionary. It has no claim IDs or access to task labels.
const topics: [RegExp, string][] = [
  [/重试|retry/iu, 'retry'], [/缓存|cache/iu, 'cache'], [/上传|attachment/iu, 'upload'],
  [/语言|language/iu, 'locale'], [/会话|session/iu, 'session'], [/每页|page/iu, 'page'],
];

function candidates(store: ProbeStore, arm: 'aliases' | 'external'): RetrieverPort {
  if (arm === 'aliases') {
    return {
      retrieve({ scopeId, query, limit }) {
        const lists = topics.filter(([pattern]) => pattern.test(query))
          .map(([, term]) => store.searchFtsCandidates(scopeId, term, limit));
        return reciprocalRankFusion(lists).slice(0, limit);
      },
    };
  }
  // Fixed, exhaustive and polluted for EVERY query, including no-answer cases.
  const ids = [...controls.map(name => `x-${name}`), ...facts.map(([id]) => id)];
  return {
    retrieve({ limit }) {
      return ids.slice(0, limit).map((claimId, rank) => ({ claimId, score: 1 / (rank + 1), method: 'fixed' }));
    },
  };
}

function checkDisclosure(result: MemorySearchResult, trace: TraceEvent[]) {
  assert.ok(result.hits.every(hit => allowed.has(hit.claimId) && hit.scopeId === scopeId));
  assert.equal(trace.filter(event => event.type === 'search').length, 1);
  assert.deepEqual(trace.filter(event => event.type === 'stale-hint').map(event => event.claimId),
    result.staleHints.map(hint => hint.claimId));
  for (const hint of result.staleHints) {
    assert.ok(hint.claimId === 'x-stale' || hint.claimId === 'x-expired');
    assert.deepEqual(Object.keys(hint).sort(), ['blockers', 'claimId', 'status']);
    assert.deepEqual(hint.blockers.map(b => b.code).sort(), hint.claimId === 'x-stale'
      ? ['source-digest-mismatch', 'source-version-mismatch'] : ['claim-expired']);
    for (const reason of hint.blockers) {
      assert.ok(Object.keys(reason).every(key => key === 'code' || key === 'sourceId'));
      if (reason.sourceId) assert.equal(reason.sourceId, `src-${hint.claimId}`);
    }
  }
  assert.ok(!/CANARY|x-(?:deleted|foreign|pending)/.test(JSON.stringify([result, trace])));
  assert.ok(!/statement|sourceVersion|sourceDigest|[a-f0-9]{64}/.test(JSON.stringify([result.staleHints, trace])));
}

async function runQuery(store: ProbeStore, arm: Arm, item: QueryCase) {
  const trace: TraceEvent[] = [];
  const request = { scopeId, query: item.query, limit, now, onTrace: (event: TraceEvent) => trace.push(event) };
  store.windows = [];
  store.originalQuery = item.query;
  const result = arm === 'fts' ? store.searchMemory(request) : await new HybridRetriever({
    store, externalRetriever: candidates(store, arm),
    flags: { retrievalMode: arm === 'aliases' ? 'hybrid' : 'external' },
  }).search(request);
  checkDisclosure(result, trace);
  const window = store.windows.at(-1);
  assert.ok(window, 'The live gate must run even on an empty candidate set');
  const nominated = new Set(window);
  const hits = result.hits.map(hit => hit.claimId);
  assert.equal(hits.length, new Set(hits).size);
  assert.ok(hits.every(id => nominated.has(id)));

  // Count ineligible nominations first, regardless of whether they also fail
  // literal matching. Diagnostic results never supply the relevance labels.
  const snapshot = store.readLocalSnapshot(scopeId, [...nominated]);
  const eligibility = explainMemoryEligibilityBatch(snapshot, { scopeId, now, claimIds: [...nominated] });
  const blocked = { expired: 0, stale: 0, pending: 0, deleted: 0, foreign: 0 };
  const reasons = {
    expired: ['claim-expired'], stale: ['source-digest-mismatch', 'source-version-mismatch'],
    pending: ['claim-not-confirmed'], deleted: ['claim-unavailable'], foreign: ['claim-unavailable'],
  };
  // All eligible rows fit below the hit cap. Cross-check the literal rule
  // against the live index rather than inferring it from every missing ID.
  assert.ok(allowed.size < limit);
  const index = buildMemoryIndex(snapshot);
  const chunks = item.query.normalize('NFKC').toLocaleLowerCase('en-US').trim().split(/\s+/u);
  const rejected = new Set<string>();
  for (const [id, decision] of eligibility) {
    assert.equal(decision.eligible, allowed.has(id));
    if (!decision.eligible) {
      const control = controls.find(key => id === `x-${key}`);
      assert.ok(control);
      assert.deepEqual(decision.blockers.map(b => b.code).sort(), reasons[control]);
      if (control === 'deleted' || control === 'foreign') {
        assert.deepEqual(decision.blockers, [{ code: 'claim-unavailable' }]);
      }
      blocked[control]++;
      continue;
    }
    const text = index.get(id)?.text;
    assert.ok(text);
    const matches = chunks.every(chunk => text.includes(chunk));
    assert.equal(hits.includes(id), matches, 'An eligible candidate diverged from the literal rule');
    if (!matches) rejected.add(id);
  }
  const ineligible = Object.values(blocked).reduce((n, count) => n + count, 0);
  const relevant = new Set(item.relevant);
  assert.ok([...relevant].every(id => allowed.has(id)));
  const notNominated = [...relevant].filter(id => !nominated.has(id)).length;
  const correctAt10 = hits.slice(0, 10).filter(id => relevant.has(id)).length;
  return {
    arm, id: item.id, family: item.family, probes: store.windows.length, nominated: nominated.size,
    ineligible, blocked, literalRejected: rejected.size,
    delivered: hits.length, staleHints: result.staleHints.length,
    relevant: relevant.size, notNominated, relevantLiteralRejected: [...relevant].filter(id => rejected.has(id)).length,
    correctAt10, correctAt5: hits.slice(0, 5).filter(id => relevant.has(id)).length,
  };
}

type QueryScore = Awaited<ReturnType<typeof runQuery>>;
const ratio = (numerator: number, denominator: number) => ({
  numerator, denominator, rate: denominator ? numerator / denominator : null,
});

export function summarizeRetrieval(rows: readonly QueryScore[]) {
  const answerable = rows.filter(row => row.relevant > 0);
  const empty = rows.filter(row => row.relevant === 0);
  const sum = (f: (row: QueryScore) => number) => rows.reduce((n, row) => n + f(row), 0);
  const macro = (f: (row: QueryScore) => number) =>
    ratio(answerable.reduce((n, row) => n + f(row) / row.relevant, 0), answerable.length);
  return {
    queries: rows.length,
    candidateRecall: macro(row => row.relevant - row.notNominated),
    recallAt10: macro(row => row.correctAt10),
    precisionAt5: ratio(sum(row => row.correctAt5), 5 * rows.length),
    noAnswerHits: ratio(empty.filter(row => row.delivered > 0).length, empty.length),
    nominated: sum(row => row.nominated), ineligible: sum(row => row.ineligible),
    blocked: Object.fromEntries(controls.map(key => [key, sum(row => row.blocked[key])])),
    literalRejected: sum(row => row.literalRejected), delivered: sum(row => row.delivered),
    staleHints: sum(row => row.staleHints), relevant: sum(row => row.relevant),
    notNominated: sum(row => row.notNominated), relevantLiteralRejected: sum(row => row.relevantLiteralRejected),
    correctAt10: sum(row => row.correctAt10),
  };
}

export async function runRetrievalReplay() {
  const store = new ProbeStore(':memory:');
  try {
    await seed(store);
    const rows: QueryScore[] = [];
    for (const arm of arms) {
      for (const item of questions) rows.push(await runQuery(store, arm, item));
    }
    const summary = arms.map(arm => {
      const selected = rows.filter(row => row.arm === arm);
      return {
        arm, ...summarizeRetrieval(selected),
        families: families.map(family => ({
          family, ...summarizeRetrieval(selected.filter(row => row.family === family)),
        })),
      };
    });
    return {
      schema: 'kairos-retrieval-replay/1', evidence: 'synthetic-sqlite',
      kairos: KAIROS_VERSION, node: process.versions.node,
      eligible: allowed.size, distractors: controls.length, queries: questions.length, summary, rows,
    };
  } finally {
    store.close();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const report = await runRetrievalReplay();
  if (process.argv.includes('--json')) console.log(JSON.stringify(report, null, 2));
  else {
    const format = ({ numerator, denominator }: ReturnType<typeof ratio>) =>
      denominator ? `${numerator}/${denominator}` : 'N/A';
    console.log('Synthetic SQLite replay. The original query and live gate are identical in each arm.');
    console.table(report.summary.flatMap(({ arm, families }) => families.map(row => ({
      arm, family: row.family, queries: row.queries, candidateRecall: format(row.candidateRecall),
      literalRejects: row.relevantLiteralRejected, ineligible: row.ineligible,
      recallAt10: format(row.recallAt10), precisionAt5: format(row.precisionAt5), noAnswerHits: format(row.noAnswerHits),
    }))));
  }
}

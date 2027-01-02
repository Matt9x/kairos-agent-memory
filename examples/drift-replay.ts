import assert from 'node:assert/strict';
import { mkdtempSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { resolveSource } from '../src/code-provenance/resolver.js';
import {
  applyMemoryCommand,
  buildMemoryIndex,
  evaluateCandidateClaims,
  explainMemoryEligibility,
  searchMemory,
} from '../src/core/memoryCore.js';
import type {
  ConfirmationPolicy,
  MemoryIndex,
  MemorySearchResult,
  MemorySnapshot,
} from '../src/core/types.js';
import { KAIROS_VERSION } from '../src/version.js';
import { changes, fixture, type Revision } from './replay/fixtures.js';

const base = { scopeId: 'replay', now: '2026-01-01T00:00:00.000Z' };
const filename = 'policy.js';
const file = 'file:policy.js';
const target = 'symbol:policy.js#maxRetries';
const dependency = 'symbol:policy.js#quota';
const neighbor = 'symbol:policy.js#retryDelay';
const bindings = { file: [file], symbol: [target], multi: [target, dependency] };
type Binding = keyof typeof bindings;
const arms = Object.keys(bindings) as Binding[];
type Change = (typeof changes)[number];

type Outcome = 'hit' | 'review' | 'miss';
interface Observation {
  truth: 'still-true' | 'flipped' | 'unknown';
  outcome: Outcome;
  unresolved: boolean;
}

const ratio = (numerator: number, denominator: number) => ({
  numerator, denominator, rate: denominator ? numerator / denominator : null,
});

export function summarizeDrift(rows: readonly Observation[]) {
  const known = rows.filter(row => !row.unresolved && row.truth !== 'unknown');
  const flipped = known.filter(row => row.truth === 'flipped');
  const preserved = known.filter(row => row.truth === 'still-true');
  return {
    coverage: ratio(known.length, rows.length),
    unknownTruth: rows.filter(row => row.truth === 'unknown').length,
    unresolved: rows.filter(row => row.unresolved).length,
    stalePass: ratio(flipped.filter(row => row.outcome === 'hit').length, flipped.length),
    extraReview: ratio(preserved.filter(row => row.outcome === 'review').length, preserved.length),
    silentMisses: known.filter(row => row.outcome === 'miss').length,
  };
}

// Kernel-only replay. A revision is an opaque synthetic version token, not a
// commit. Unchanged digests keep their old version. No Git process is needed.
function observeSources(repoRoot: string, state: MemorySnapshot, revision: Revision, ids: readonly string[]) {
  const current = fixture(revision);
  writeFileSync(join(repoRoot, filename), current.content);
  let unresolved = false;
  for (const id of ids) {
    const old = state.sources.find(row => row.id === id);
    const resolved = resolveSource(id, { repoRoot });
    if (!resolved) {
      assert.ok(old, 'A required source could not be resolved at baseline');
      if (id !== target || current.retries !== undefined) unresolved = true;
      state = applyMemoryCommand(state, {
        ...base, kind: 'upsert_source',
        source: {
          id, content: old.content, sourceVersion: old.sourceVersion, sourceDigest: old.sourceDigest,
          invalidatedAt: base.now,
        },
      });
    } else if (old?.sourceDigest !== resolved.digest || old.invalidatedAt != null) {
      state = applyMemoryCommand(state, {
        ...base, kind: 'upsert_source',
        source: { id, content: resolved.content, sourceVersion: revision, sourceDigest: resolved.digest },
      });
    }
  }
  return { state, current, unresolved };
}

function references(state: MemorySnapshot, ids: readonly string[]) {
  return ids.map(sourceId => {
    const source = state.sources.find(row => row.id === sourceId);
    assert.ok(source && !source.invalidatedAt);
    return { sourceId, sourceVersion: source.sourceVersion, sourceDigest: source.sourceDigest };
  });
}

function seed(repoRoot: string, binding: Binding, value = 3, confirmationPolicy: ConfirmationPolicy = 'grounded') {
  const blank: MemorySnapshot = {
    scopes: [base.scopeId, 'other'].map(id => ({ id, state: 'active' })),
    sources: [], claims: [],
  };
  const ids = [...bindings[binding], neighbor];
  const { state, current } = observeSources(repoRoot, blank, 'original', ids);
  const proposed = applyMemoryCommand(state, {
    ...base, kind: 'propose_claim', confirmationPolicy, claimId: 'target',
    statement: `maxRetries returns ${value}`, sourceVersion: 'initial', sourceDigest: null,
    sources: references(state, bindings[binding]),
  });
  const withNeighbor = applyMemoryCommand(proposed, {
    ...base, kind: 'propose_claim', confirmationPolicy: 'grounded', claimId: 'stable',
    statement: 'retryDelay returns 250', sourceVersion: 'initial', sourceDigest: null,
    sources: references(state, [neighbor]),
  });
  return { initial: withNeighbor, ids, original: current };
}

function classify(result: MemorySearchResult, claimId: string): Outcome {
  const hit = result.hits.some(row => row.claimId === claimId);
  const hint = result.staleHints.some(row => row.claimId === claimId);
  assert.ok(!(hit && hint), 'Hit and hint must be disjoint');
  return hit ? 'hit' : hint ? 'review' : 'miss';
}

function observeClaim(state: MemorySnapshot, claimId = 'target', cached?: MemoryIndex) {
  const request = { ...base, query: claimId === 'target' ? 'maxRetries' : 'retryDelay' };
  const fresh = searchMemory(buildMemoryIndex(state), state, request);
  const outcome = classify(fresh, claimId);
  if (cached) assert.equal(classify(searchMemory(cached, state, request), claimId), outcome);
  const local = evaluateCandidateClaims(state, { ...request, candidateIds: [claimId] });
  assert.equal(classify(local, claimId), outcome);
  const decision = explainMemoryEligibility(state, { ...base, claimId });
  if (outcome === 'hit') assert.ok(decision.eligible, 'Ineligible hit');
  return { outcome, blockers: [...new Set(decision.blockers.map(reason => reason.code))].sort() };
}

function replay(repoRoot: string, change: Change, binding: Binding) {
  const { initial, ids, original } = seed(repoRoot, binding);
  const frozenClaims = structuredClone(initial.claims);
  const before = observeClaim(initial).outcome;
  assert.equal(observeClaim(initial, 'stable').outcome, 'hit');
  assert.equal(original.delay, 250);
  assert.equal(before, 'hit');
  assert.equal(original.retries, 3);
  const cached = buildMemoryIndex(initial);
  let state = initial;
  let current = original;
  let unresolved = false;
  const intermediate: Outcome[] = [];
  for (const [i, revision] of change.steps.entries()) {
    const next = observeSources(repoRoot, state, revision, ids);
    state = next.state;
    current = next.current;
    unresolved ||= next.unresolved;
    if (i < change.steps.length - 1) intermediate.push(observeClaim(state, 'target', cached).outcome);
  }
  assert.deepEqual(state.claims, frozenClaims, 'Source sync must not rewrite claims');
  assert.equal(current.delay, original.delay);
  const truth: Observation['truth'] = current.retries === original.retries ? 'still-true' : 'flipped';
  return {
    change: change.change, binding, truth, before, intermediate, unresolved,
    ...observeClaim(state, 'target', cached),
    stable: observeClaim(state, 'stable', cached).outcome,
  };
}

function confirmEdit(state: MemorySnapshot, value: number) {
  const edited = applyMemoryCommand(state, {
    ...base, kind: 'edit', claimId: 'target', statement: `maxRetries returns ${value}`,
    sources: references(state, bindings.multi), sourceVersion: 'edited', sourceDigest: null,
  });
  return applyMemoryCommand(edited, { ...base, kind: 'confirm', claimId: 'target' });
}

function replayControls(repoRoot: string) {
  const wrong = seed(repoRoot, 'multi', 99);
  const strict = seed(repoRoot, 'multi', 99, 'strict');
  const { initial, ids } = seed(repoRoot, 'multi');
  const drift = observeSources(repoRoot, initial, 'indirect-change', ids);
  const rechecked = applyMemoryCommand(drift.state, { ...base, kind: 'reconcile' });
  const rolledBack = observeSources(repoRoot, rechecked, 'original', ids);
  const blind = confirmEdit(drift.state, 3);

  const cached = buildMemoryIndex(initial);
  const foreign = { ...base, scopeId: 'other', query: 'maxRetries' };
  const other = [
    searchMemory(cached, initial, foreign),
    searchMemory(cached, drift.state, foreign),
    searchMemory(buildMemoryIndex(drift.state), drift.state, foreign),
  ];
  const hidden = explainMemoryEligibility(initial, { ...foreign, claimId: 'target' });
  const deleted = applyMemoryCommand(drift.state, {
    ...base, kind: 'delete', claimId: 'target', receiptId: 'retire',
  });
  const afterDelete = observeClaim(deleted);
  const policy = observeSources(repoRoot, initial, 'partial-rule', ids);
  const stable = (snapshot: MemorySnapshot) => snapshot.claims.find(row => row.id === 'stable');
  const stableBeforeEdit = structuredClone(stable(policy.state));
  const repaired = confirmEdit(policy.state, 2);
  return {
    wrongAtWrite: {
      trueAtWrite: wrong.original.retries === 99,
      grounded: observeClaim(wrong.initial).outcome, strict: observeClaim(strict.initial).outcome,
    },
    unverifiedRefresh: {
      trueAfter: drift.current.retries === 3,
      before: observeClaim(drift.state).outcome, after: observeClaim(blind).outcome,
    },
    crossScope: {
      probes: other.length,
      hits: other.flatMap(result => result.hits).length,
      hints: other.flatMap(result => result.staleHints).length,
      blockers: hidden.blockers.map(b => b.code),
    },
    deleted: {
      cached: classify(searchMemory(cached, deleted, { ...base, query: 'maxRetries' }), 'target'),
      rebuilt: afterDelete.outcome, blockers: afterDelete.blockers,
    },
    reconciledRollback: observeClaim(rolledBack.state).outcome,
    localRepair: {
      trueAfter: policy.current.retries === 2,
      after: observeClaim(repaired).outcome, stable: observeClaim(repaired, 'stable').outcome,
      stableUnchanged: isDeepStrictEqual(stable(repaired), stableBeforeEdit),
    },
  };
}

/** Synthetic, local evidence only. No user repositories, model calls or traces. */
export function runDriftReplay() {
  const repoRoot = mkdtempSync(join(tmpdir(), 'kairos-drift-'));
  try {
    const rows = changes.flatMap(change => arms.map(binding => replay(repoRoot, change, binding)));
    const summary = arms.map(binding => {
      const arm = rows.filter(row => row.binding === binding);
      const reviews = arm.filter(row => row.outcome === 'review').length;
      return {
        binding, ...summarizeDrift(arm),
        reviews, referencesIfAllRechecked: reviews * bindings[binding].length,
        stableRegressions: arm.filter(row => row.stable !== 'hit').length,
      };
    });
    return {
      schema: 'kairos-drift-replay/1', evidence: 'synthetic-kernel',
      kairos: KAIROS_VERSION, node: process.versions.node, platform: process.platform, arch: process.arch,
      rows, summary, controls: replayControls(repoRoot),
    };
  } finally {
    rmSync(join(repoRoot, filename), { force: true });
    rmdirSync(repoRoot);
  }
}

function formatReport(report: ReturnType<typeof runDriftReplay>) {
  const fraction = ({ numerator, denominator }: ReturnType<typeof ratio>) =>
    denominator ? `${numerator}/${denominator}` : 'N/A';
  const table = (...cells: string[]) => cells.map((value, index) => value.padEnd([22, 12, 9, 9][index] ?? 0)).join(' ');
  const lines = [
    'Synthetic kernel replay',
    table('change', 'truth', ...arms),
    table('unchanged', 'true', ...arms.map(binding => report.rows.find(row => row.binding === binding)!.before)),
  ];
  for (const { change } of changes) {
    const matches = report.rows.filter(row => row.change === change);
    lines.push(table(change, matches[0]!.truth, ...matches.map(row => row.unresolved ? 'unknown' : row.outcome)));
  }
  lines.push('', table('binding', 'stale pass', 'extra', 'coverage', 'misses'));
  for (const row of report.summary) lines.push(table(
    row.binding, fraction(row.stalePass), fraction(row.extraReview), fraction(row.coverage), String(row.silentMisses),
  ));
  return lines.join('\n');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const report = runDriftReplay();
  console.log(process.argv.includes('--json') ? JSON.stringify(report, null, 2) : formatReport(report));
}

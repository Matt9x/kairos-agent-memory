import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync, unlinkSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  applyMemoryCommand,
  buildMemoryIndex,
  explainMemoryEligibility,
  previewMemoryReconciliation,
  searchMemory,
} from '../src/core/memoryCore.js';
import type {
  EligibilityBlocker,
  MemoryCoreCommand,
  MemorySnapshot,
} from '../src/core/types.js';

// Entirely synthetic: no messages are imported or sent to a provider.
const now = '2026-09-15T00:00:00.000Z';
const scopeId = 'synthetic-scope';
const digest = (value: string): string => createHash('sha256').update(value).digest('hex');
const base = { scopeId, now } as const;
const search = (state: MemorySnapshot, query: string, index = buildMemoryIndex(state)) =>
  searchMemory(index, state, { ...base, query });
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
type DemoCommand = DistributiveOmit<MemoryCoreCommand, 'scopeId' | 'now'>;
const apply = (state: MemorySnapshot, command: DemoCommand): MemorySnapshot =>
  applyMemoryCommand(state, { ...command, ...base } as MemoryCoreCommand);
const formatBlockers = (blockers: EligibilityBlocker[]): string =>
  blockers.map(({ code, sourceId }) => (sourceId ? `${code}(${sourceId})` : code)).join(', ');

export function runDemo({ explain = false } = {}): string[] {
  const content = 'The synthetic participant prefers tea for the afternoon break.';
  const revised = 'The synthetic participant now prefers water for the afternoon break.';
  const originalRef = { sourceId: 'source-1', sourceVersion: 'v1', sourceDigest: digest(content) };
  const revisedRef = { sourceId: 'source-1', sourceVersion: 'v2', sourceDigest: digest(revised) };

  let state: MemorySnapshot = {
    scopes: [{ id: scopeId, state: 'active' }],
    sources: [],
    claims: [],
  };
  const lines: string[] = [];

  function showEligibility(): void {
    if (!explain) return;
    const result = explainMemoryEligibility(state, { ...base, claimId: 'claim-1' });
    const reasons = formatBlockers(result.blockers);
    lines.push(`  ${result.claimId} ${result.eligible ? 'eligible' : 'blocked by ' + reasons}`);
  }
  function showPreview(): void {
    if (!explain) return;
    const changes = previewMemoryReconciliation(state, base);
    if (!changes.length) lines.push('  preview 0 changes');
    for (const { claimId, from, to } of changes) lines.push(`  preview ${claimId} ${from} -> ${to}`);
  }

  state = apply(state, {
    kind: 'upsert_source',
    source: { id: 'source-1', content, sourceVersion: 'v1', sourceDigest: digest(content) },
  });
  assert.equal(state.sources[0]?.sourceVersion, 'v1');
  lines.push('source upserted: source-1@v1');

  state = apply(state, {
    kind: 'propose_claim',
    claimId: 'claim-1',
    statement: 'Tea is the preferred afternoon drink.',
    sourceVersion: 'v1',
    sourceDigest: digest('tea-claim-v1'),
    sources: [originalRef],
  });
  assert.equal(state.claims[0]?.status, 'candidate');
  assert.deepEqual(search(state, 'tea'), { hits: [], staleHints: [] });
  lines.push('candidate: 0 retrieval hits');
  showEligibility();

  state = apply(state, { kind: 'confirm', claimId: 'claim-1' });
  assert.equal(state.claims[0]?.status, 'confirmed');
  assert.equal(search(state, 'tea').hits.length, 1);
  lines.push('confirmed: 1 retrieval hit');
  showEligibility();

  // Example-only JSON checkpoint. This is not an encrypted, transactional,
  // concurrent or crash-safe production storage implementation.
  const directory = mkdtempSync(join(tmpdir(), 'kairos-memory-demo-'));
  const checkpoint = join(directory, 'checkpoint.json');
  let written = false;
  try {
    writeFileSync(checkpoint, JSON.stringify(state), { encoding: 'utf8', flag: 'wx' });
    written = true;
    state = JSON.parse(readFileSync(checkpoint, 'utf8')) as MemorySnapshot;
    assert.equal(search(state, 'tea').hits.length, 1);
    lines.push('reloaded checkpoint: 1 retrieval hit');

    const oldIndex = buildMemoryIndex(state);
    assert.deepEqual(state.claims[0]?.sources, [originalRef]);
    lines.push('historical ref retained: source-1@v1');

    // Source drift through the explicit lifecycle command. The historical ref
    // persisted on the claim must remain untouched.
    state = apply(state, {
      kind: 'upsert_source',
      source: { id: 'source-1', content: revised, sourceVersion: 'v2', sourceDigest: digest(revised) },
    });
    assert.equal(state.sources[0]?.sourceVersion, 'v2');
    assert.deepEqual(state.claims[0]?.sources, [originalRef]);
    lines.push('source changed: source-1@v2');

    const stale = search(state, 'tea', oldIndex);
    assert.equal(stale.hits.length, 0);
    assert.deepEqual(stale.staleHints.map((hint) => [hint.claimId, hint.status]), [['claim-1', 'confirmed']]);
    assert.deepEqual(stale.staleHints[0]?.blockers, [
      { code: 'source-version-mismatch', sourceId: 'source-1' },
      { code: 'source-digest-mismatch', sourceId: 'source-1' },
    ]);
    assert.equal(search(state, 'tea').hits.length, 0);
    lines.push('stale confirmed claim: 0 retrieval hits');
    const staleHint = stale.staleHints[0]!;
    lines.push(`stale hint: ${staleHint.claimId} ${staleHint.status} blocked by ${formatBlockers(staleHint.blockers)}`);
    showEligibility();
    showPreview();

    state = apply(state, { kind: 'reconcile' });
    assert.equal(state.claims[0]?.status, 'needs_review');
    assert.equal(state.claims[0]?.invalidatedAt, now);
    assert.deepEqual(state.claims[0]?.sources, [originalRef]);
    writeFileSync(checkpoint, JSON.stringify(state), 'utf8');
    state = JSON.parse(readFileSync(checkpoint, 'utf8')) as MemorySnapshot;
    assert.equal(state.claims[0]?.status, 'needs_review');
    assert.equal(search(state, 'tea').hits.length, 0);
    lines.push('reconciled: needs_review, 0 retrieval hits');
    showPreview();

    state = apply(state, {
      kind: 'edit',
      claimId: 'claim-1',
      statement: 'Water is the preferred afternoon drink.',
      sourceVersion: 'v2',
      sourceDigest: digest('water-claim-v2'),
      sources: [revisedRef],
    });
    state = apply(state, { kind: 'confirm', claimId: 'claim-1' });
    assert.equal(search(state, 'tea').hits.length, 0);
    assert.equal(search(state, 'water').hits.length, 1);
    lines.push('refreshed and confirmed: tea=0, water=1');
    showEligibility();
  } finally {
    if (written) unlinkSync(checkpoint);
    rmdirSync(directory);
  }
  return lines;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  console.log(runDemo({ explain: process.argv.slice(2).includes('--explain') }).join('\n'));
}

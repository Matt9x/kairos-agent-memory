import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync, unlinkSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  applyMemoryCommand, buildMemoryIndex, explainMemoryEligibility,
  previewMemoryReconciliation, reconcileMemorySources, searchMemory,
} from '../src/features/memory/memoryCore.mjs';

// Entirely synthetic: no messages are imported or sent to a provider.
const now = '2026-09-15T00:00:00.000Z';
const relationshipId = 'synthetic-context';
const digest = (text) => createHash('sha256').update(text).digest('hex');
const request = { relationshipId, now, query: 'tea' };
const command = (kind, extra = {}) => ({ kind, relationshipId, claimId: 'claim-1', now, ...extra });
const search = (state, index = buildMemoryIndex(state)) => searchMemory(index, state, request);

export function runDemo({ explain = false } = {}) {
  const content = 'The synthetic participant prefers tea for the afternoon break.';
  let state = {
    relationships: [{ id: relationshipId, state: 'active' }],
    sources: [{ id: 'source-1', relationshipId, content, sourceVersion: 'v1', sourceDigest: digest(content), visibility: 'active' }],
    claims: [{
      id: 'claim-1', relationshipId, statement: 'Tea is the preferred afternoon drink.',
      status: 'candidate', visibility: 'active', sourceVersion: 'v1', sourceDigest: digest('tea-claim-v1'),
      sources: [{ sourceId: 'source-1', sourceVersion: 'v1', sourceDigest: digest(content) }],
      createdAt: now, updatedAt: now, validFrom: now,
    }],
  };
  const lines = [];
  function showEligibility() {
    if (!explain) return;
    const result = explainMemoryEligibility(state, { relationshipId, now, claimId: 'claim-1' });
    const reasons = result.blockers.map(({ code, sourceId }) => sourceId ? `${code}(${sourceId})` : code);
    lines.push(`  ${result.claimId} ${result.eligible ? 'eligible' : 'blocked by ' + reasons.join(', ')}`);
  }
  function showPreview() {
    if (!explain) return;
    const changes = previewMemoryReconciliation(state, { relationshipId, now });
    if (!changes.length) lines.push('  preview 0 changes');
    for (const { claimId, from, to } of changes) lines.push(`  preview ${claimId} ${from} -> ${to}`);
  }
  assert.equal(search(state).length, 0);
  lines.push('candidate: 0 retrieval hits');
  showEligibility();
  state = applyMemoryCommand(state, command('confirm'));
  assert.equal(search(state).length, 1);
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
    state = JSON.parse(readFileSync(checkpoint, 'utf8'));
    assert.equal(search(state).length, 1);
    lines.push('reloaded checkpoint: 1 retrieval hit');

    const oldIndex = buildMemoryIndex(state);
    assert.deepEqual(state.claims[0].sources, [{ sourceId: 'source-1', sourceVersion: 'v1', sourceDigest: digest(content) }]);
    lines.push('historical ref retained: source-1@v1');
    const revised = 'The synthetic participant now prefers water for the afternoon break.';
    state.sources[0] = { ...state.sources[0], content: revised, sourceVersion: 'v2', sourceDigest: digest(revised) };
    assert.equal(state.sources[0].sourceVersion, 'v2');
    lines.push('source changed: source-1@v2');
    assert.equal(search(state, oldIndex).length, 0);
    assert.equal(search(state).length, 0);
    lines.push('stale confirmed claim: 0 retrieval hits');
    showEligibility();
    showPreview();

    state = reconcileMemorySources(state, request);
    assert.equal(state.claims[0].status, 'needs_review');
    assert.equal(state.claims[0].invalidatedAt, now);
    writeFileSync(checkpoint, JSON.stringify(state), 'utf8');
    state = JSON.parse(readFileSync(checkpoint, 'utf8'));
    assert.equal(state.claims[0].status, 'needs_review');
    assert.equal(search(state).length, 0);
    lines.push('reconciled: needs_review, 0 retrieval hits');
    showPreview();

    state = applyMemoryCommand(state, command('edit', {
      statement: 'Water is the preferred afternoon drink.', sourceVersion: 'v2', sourceDigest: digest('water-claim-v2'),
      sources: [{ sourceId: 'source-1', sourceVersion: 'v2', sourceDigest: digest(revised) }],
    }));
    state = applyMemoryCommand(state, command('confirm'));
    assert.equal(search(state).length, 0);
    assert.equal(searchMemory(buildMemoryIndex(state), state, { ...request, query: 'water' }).length, 1);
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

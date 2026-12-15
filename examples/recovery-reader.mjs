import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createMemoryPersistenceAdapter } from '../src/features/memory/memoryPersistenceAdapter.mjs';
import { digest } from './checkpoint-pair.mjs';
import { rankedIds, scope } from './project-memory.mjs';
import { createFloorReader } from './source-floor.mjs';

// The host separately labels these two exact restart fixtures. A digest
// identifies a view; neither the digest nor a guide version sets the floor.
const generations = new Map([
  ['33a05069f0c5f35250232d8c9f19a51ebb7a9e386163e6326d3d6fbbb5a62460', 41],
  ['2a7a93de1186d20a2cc0ef32bed64c6e3a6b35c378a78f5c5c7e1f25567a5a16', 42],
]);

export async function assess(bytes, floor) {
  const sha256 = digest(bytes);
  const generation = generations.get(sha256);
  if (generation === undefined) {
    return {
      sha256, generation: null, minimum: null, freshness: 'unknown',
      decision: 'withheld', reason: 'unrecognized_checkpoint', items: null,
    };
  }
  const raw = JSON.parse(bytes);
  const adapter = createMemoryPersistenceAdapter({ readMemoryScope: () => raw });
  const snapshot = await adapter.readScopedMemory(scope);
  const view = { relationshipId: raw.relationship.id, generation, snapshot };
  const hits = rankedIds.map(claimId => ({ metadata: { claimId } }));
  const { minimum, decision, reason, ranked } = createFloorReader(floor)(
    view, hits, { ...scope, candidateBudget: 2, limit: 2 },
  );
  const freshness = reason === 'below_floor' || reason === 'floor_met' ? reason : 'unknown';
  return { sha256, generation, minimum, freshness, decision, reason, items: ranked?.items ?? null };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (!process.send) {
    console.error('Run node examples/recovery-floor.mjs instead.');
    process.exitCode = 1;
  } else {
    assert.equal(dirname(process.cwd()), realpathSync(tmpdir()));
    assert.match(basename(process.cwd()), /^kairos-recovery-[A-Za-z0-9]{6}$/);
    const [{ floor }] = await once(process, 'message');
    const row = await assess(readFileSync('checkpoint.json'), floor);
    process.send(row, () => process.disconnect());
  }
}

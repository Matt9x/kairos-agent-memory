import { createHash } from 'node:crypto';
import { createMemoryPersistenceAdapter } from '../src/features/memory/memoryPersistenceAdapter.mjs';
import { rankedIds, recall, scope, walkthrough } from './project-memory.mjs';

// Only the two synthetic port states. Persist the claim's historical refs,
// never a new reference assembled from the current guide.
function encode(state) {
  return Buffer.from(JSON.stringify({
    relationship: state.relationships[0],
    evidenceItems: state.sources.map(s => ({
      id: s.id, relationship_id: s.relationshipId, content: s.content,
      source_version: s.sourceVersion, source_digest: s.sourceDigest,
    })),
    memoryClaims: state.claims.map(c => ({
      id: c.id, relationship_id: c.relationshipId, statement: c.statement, status: c.status,
      source_version: c.sourceVersion, source_digest: c.sourceDigest,
      source_refs_json: JSON.stringify(c.sources), invalidated_at: c.invalidatedAt ?? null,
      created_at: c.createdAt, updated_at: c.updatedAt,
    })),
    receipts: [],
  }));
}

const [[, initial], , [, reconciled]] = walkthrough();
export const previous = encode(initial);
export const next = encode(reconciled);
export const digest = bytes => createHash('sha256').update(bytes).digest('hex');

export async function inspect(bytes) {
  // A known-answer check for this closed experiment only. An arbitrary
  // checkpoint cannot be authenticated by recomputing a checksum over itself.
  if (!previous.equals(bytes) && !next.equals(bytes)) return { error: 'unknown_checkpoint' };
  const raw = JSON.parse(bytes);
  const adapter = createMemoryPersistenceAdapter({ readMemoryScope: () => raw });
  const state = await adapter.readScopedMemory(scope);
  const claim = state.claims.find(c => c.id === 'port');
  const guide = state.sources.find(s => s.id === 'service-guide');
  return {
    sha256: digest(bytes), guide: guide.sourceVersion, ref: claim.sources[0].sourceVersion,
    status: claim.status, context: recall(state, rankedIds, scope),
  };
}

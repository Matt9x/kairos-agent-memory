import { applyMemoryCommand } from '../src/features/memory/memoryCore.mjs';
import { confirmedAt, notes, read } from './ranked-window-cases.mjs';

// The CLI and offline page both build this fixture using the memory core.
export function currentSnapshot() {
  const { relationshipId } = read;
  const sources = notes.map(({ id, statement }) => ({
    id: 'source-' + id, relationshipId, content: statement,
    sourceVersion: 'v1', sourceDigest: id + '-1', visibility: 'active',
  }));
  const claims = notes.map(({ id, statement }, i) => ({
    id, statement, relationshipId, status: 'candidate', visibility: 'active',
    sourceVersion: 'c1', sourceDigest: null, createdAt: confirmedAt, updatedAt: confirmedAt,
    sources: [{ sourceId: sources[i].id, sourceVersion: 'v1', sourceDigest: sources[i].sourceDigest }],
  }));
  const initial = { relationships: [{ id: relationshipId, state: 'active' }], sources, claims };
  const confirmed = claims.reduce((snapshot, { id }) => applyMemoryCommand(snapshot, {
    relationshipId, now: confirmedAt, kind: 'confirm', claimId: id,
  }), initial);

  // Revise only current sources. The claims stay confirmed and reference v1.
  const current = sources.map((source, i) => {
    const { id, statement, revision } = notes[i];
    if (revision === undefined) return source;
    const sourceDigest = revision === statement ? source.sourceDigest : id + '-2';
    return { ...source, content: revision, sourceVersion: 'v2', sourceDigest };
  });
  return { ...confirmed, sources: current };
}

import { validityIssue } from '../../data/localDataCore.mjs';

// Shared by raw snapshots, persisted historical refs and incoming refresh commands.
export const text = (value) => typeof value === 'string' && value.trim().length > 0;
export const validDigest = (value) => value === null || text(value);
export const refCopy = ({ sourceId, sourceVersion, sourceDigest }) => ({ sourceId, sourceVersion, sourceDigest });

function validRef(ref) {
  return ref !== null && typeof ref === 'object' && !Array.isArray(ref)
    && Object.hasOwn(ref, 'sourceId') && text(ref.sourceId)
    && Object.hasOwn(ref, 'sourceVersion') && text(ref.sourceVersion)
    && Object.hasOwn(ref, 'sourceDigest') && validDigest(ref.sourceDigest);
}

export function validRefs(refs) {
  if (!Array.isArray(refs) || !refs.length) return false;
  if (refs.length === 1) return validRef(refs[0]);
  const ids = new Set();
  // Array.every/map skip holes. A missing ref must invalidate the whole collection.
  for (const ref of refs) {
    if (!validRef(ref) || ids.has(ref.sourceId)) return false;
    ids.add(ref.sourceId);
  }
  return true;
}

export function sourceIssue(source, relationshipId, now) {
  if (source?.relationshipId !== relationshipId || source.visibility !== 'active') return 'source-unavailable';
  if (!text(source.content) || !text(source.sourceVersion) || !Object.hasOwn(source, 'sourceDigest') || !validDigest(source.sourceDigest)) return 'source-malformed';
  const issue = validityIssue(source, now);
  return issue ? `source-${issue}` : null;
}

// Report only IDs already in the claim. Never disclose current text or digest values.
export function sourceBlockers(refs, { sources, relationshipId, now }) {
  if (!validRefs(refs)) return [{ code: 'source-refs-invalid' }];
  const blockers = [];
  for (const ref of refs) {
    const { sourceId } = ref;
    const source = sources.get(sourceId);
    const issue = sourceIssue(source, relationshipId, now);
    if (issue) {
      blockers.push({ code: issue, sourceId });
      continue;
    }
    if (source.sourceVersion !== ref.sourceVersion) blockers.push({ code: 'source-version-mismatch', sourceId });
    if (source.sourceDigest !== ref.sourceDigest) blockers.push({ code: 'source-digest-mismatch', sourceId });
  }
  return blockers;
}

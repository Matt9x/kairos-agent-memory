// Synthetic, hand-labelled cases. Expectations are data, not answers calculated
// by Kairos. Each case starts from the same confirmed claims and a fresh copy of
// the source rows. Only sources change; neither statement nor scope of a claim
// changes. "Blocked" means source-ineligible under SPEC §§5–6, not false.
export const indexedAt = '2026-01-01T00:00:00.000Z';
export const queriedAt = '2026-01-02T00:00:00.000Z';
export const request = { relationshipId: 'project', query: 'release', now: queriedAt, limit: 10 };
export const candidates = ['deploy', 'tag'];

const revision = { sourceVersion: 'v2', sourceDigest: 'd2', content: 'Deploy from main.' };

// Keys under before/after identify source IDs. A null patch removes that row.
// The before patch is applied before confirmation; the after patch after indexing.
export const cases = [
  { id: 'unchanged', blocked: [] },
  { id: 'expires-1ms-later', before: { guide: { validUntil: '2026-01-02T00:00:00.001Z' } }, blocked: [] },
  { id: 'unrelated-update', after: { unrelated: revision }, blocked: [] },
  { id: 'two-refs-intact', twoRefs: true, blocked: [] },
  { id: 'version-only', after: { guide: { sourceVersion: 'v2' } }, blocked: ['deploy'] },
  { id: 'digest-only', after: { guide: { sourceDigest: 'd2', content: 'Deploy from main.' } }, blocked: ['deploy'] },
  { id: 'source-edited', after: { guide: revision }, blocked: ['deploy'] },
  { id: 'source-removed', after: { guide: null }, blocked: ['deploy'] },
  { id: 'source-hidden', after: { guide: { visibility: 'trashed' } }, blocked: ['deploy'] },
  { id: 'expires-now', before: { guide: { validUntil: queriedAt } }, blocked: ['deploy'] },
  { id: 'revoked', after: { guide: { invalidatedAt: queriedAt } }, blocked: ['deploy'] },
  { id: 'scope-changed', after: { guide: { relationshipId: 'other' } }, blocked: ['deploy'] },
  { id: 'second-ref-edited', twoRefs: true, after: { approval: revision }, blocked: ['deploy'] },
  { id: 'no-valid-hits', after: { guide: revision, tags: null }, blocked: ['deploy', 'tag'] },
];

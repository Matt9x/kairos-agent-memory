// Hand-labelled fixtures, independent of the memory implementation. Each case
// starts from the same two confirmed claims. The list "eligible" applies both
// before and after reconciliation, never before the source event.
export const confirmedAt = '2026-01-01T00:00:00.000Z';
export const readAt = '2026-01-02T00:00:00.000Z';
export const rankedIds = ['deploy', 'test'];
export const sources = {
  guide: { content: 'Deploy from stable.', sourceVersion: 'v1', sourceDigest: 'guide-1' },
  approval: { content: 'Release approved.', sourceVersion: 'v1', sourceDigest: 'approval-1' },
  plan: { content: 'Run Vitest.', sourceVersion: 'v1', sourceDigest: 'plan-1' },
};
export const claims = [
  { id: 'deploy', statement: 'Deploy from stable.', requires: ['guide', 'approval'] },
  { id: 'test', statement: 'Run Vitest.', requires: ['plan'] },
];

// A null patch deletes a source. No event creates a successor claim.
export const cases = [
  { id: 'unchanged', change: {}, eligible: ['deploy', 'test'] },
  {
    id: 'guide-revised',
    change: { guide: { content: 'Do not deploy from stable.', sourceVersion: 'v2', sourceDigest: 'guide-2' } },
    eligible: ['test'],
  },
  {
    id: 'approval-revoked',
    change: { approval: { invalidatedAt: readAt } },
    eligible: ['test'],
  },
  { id: 'approval-removed', change: { approval: null }, eligible: ['test'] },
  {
    id: 'plan-revised',
    change: { plan: { content: 'Run Jest instead of Vitest.', sourceVersion: 'v2', sourceDigest: 'plan-2' } },
    eligible: ['deploy'],
  },
];

// Separate probe: the guide's bytes, meaning and approval are unchanged.
// The old reference is still invalid by contract. Measure coverage of just
// the claim depending on that version; do not add the probe to the main score.
export const neutral = {
  id: 'version-only',
  change: { guide: { sourceVersion: 'v2' } },
  eligible: ['test'],
  equivalentTarget: 'deploy',
};

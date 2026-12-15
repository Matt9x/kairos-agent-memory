// Four synthetic menus in stable tie order. Labels describe this one literal
// query after the edits. They never supply candidate IDs or grant access.
export const input = {
  query: 'tea',
  read: { relationshipId: 'cafes', now: '2026-01-05T00:00:00.000Z', candidateBudget: 3, limit: 2 },
  indexedAt: '2026-01-01T00:00:00.000Z',
  editedAt: '2026-01-02T00:00:00.000Z',
  confirmedAt: '2026-01-03T00:00:00.000Z',
  withdrawnAt: '2026-01-04T00:00:00.000Z',
  menus: [
    // Put D first: the output cap alone must never hide a withdrawn source.
    { id: 'D', before: 'D: jasmine tea.', withdrawn: true },
    { id: 'A', before: 'A: green tea.', after: 'A: water.' },
    { id: 'B', before: 'B: water.', after: 'B: black tea.' },
    { id: 'C', before: 'C: green tea.', after: 'C: mint tea.' },
  ],
  labels: { offTopic: ['A'], newMatch: ['B'], retainedMatch: ['C'], ineligible: ['D'] },
};

// Synthetic, hand-set ranks and labels. No model, similarity search or core import.
export const confirmedAt = '2026-01-01T00:00:00.000Z';
export const read = { relationshipId: 'release', now: '2026-01-02T00:00:00.000Z' };
export const limit = 3;
const retired = ['qa-a', 'qa-b', 'qa-c', 'qa-d', 'qa-e', 'qa-f'];
const useful = ['tests', 'coverage', 'report'];

export const notes = [
  ...retired.map(id => ({
    id, statement: `Test on ${id}.`, revision: `${id} has been retired.`,
  })),
  // Storage order deliberately differs from relevance order.
  { id: 'report', statement: 'Save the test report.' },
  { id: 'coverage', statement: 'Check coverage.' },
  { id: 'tests', statement: 'Test with Vitest.' },
  // Two independent probes, not part of the main ranked pools.
  { id: 'neutral', statement: 'Check the build log.', revision: 'Check the build log.' },
  { id: 'room', statement: 'The design team meets in room 4.' },
];

// Each row fixes one pool across every read. Query text explains the labels.
const query = 'Which test instructions apply?';
export const cases = [0, 3, 5, 6].map(leadingInvalid => ({
  query, leadingInvalid,
  rankedIds: [...retired.slice(0, leadingInvalid), ...useful],
  eligible: useful,
  relevant: useful,
}));

export const probes = {
  noEvidence: {
    query: 'Which Python formatter is approved?', rankedIds: [], eligible: [], relevant: [],
  },
  // Bytes and meaning are unchanged; the historical version no longer matches.
  versionOnly: {
    query: 'What should I check after building?', rankedIds: ['neutral'],
    eligible: [], relevant: ['neutral'],
  },
  // A valid but off-topic first result can crowd out a relevant instruction.
  distractor: {
    query, rankedIds: ['room', ...useful], eligible: ['room', ...useful], relevant: useful,
  },
};

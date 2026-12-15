import { cases, limit, probes, read } from '../../evaluation/ranked-window-cases.mjs';
import { currentSnapshot } from '../../evaluation/ranked-window-snapshot.mjs';
import { recallRanked } from '../ranked-recall.mjs';

const snapshot = currentSnapshot();
export const choices = cases.map(row => row.leadingInvalid).concat('empty');
export const budgets = [3, 6];

// The synthetic fixture exposes the whole rank for illustration. Only the
// selected prefix goes through the adapter; the rest has no decision.
export function rankFrame(leading, candidateBudget) {
  const fixture = leading === 'empty' ? probes.noEvidence : cases.find(c => c.leadingInvalid === leading);
  return check(fixture, candidateBudget);
}

function check(fixture, candidateBudget) {
  if (!fixture || !budgets.includes(candidateBudget)) throw new RangeError('Unknown candidate window');
  const { rankedIds, query } = fixture;
  const hits = rankedIds.map(claimId => ({ metadata: { claimId } }));
  const result = recallRanked(snapshot, hits, { ...read, limit, candidateBudget });
  const checks = rankedIds.slice(0, result.examined).map(id => {
    const { sources: [ref] } = snapshot.claims.find(c => c.id === id);
    const source = snapshot.sources.find(s => s.id === ref.sourceId);
    return { id, ref: { ...ref }, current: {
      sourceVersion: source.sourceVersion, sourceDigest: source.sourceDigest, content: source.content,
    }, included: result.items.some(item => item.id === id) };
  });
  return { query, rankedIds: [...rankedIds], read: { ...read }, checks, result };
}

// The seeded H4/R1 pair, frozen here so the offline page needs no Node crypto.
// Tests compare the complete orders and all four read outputs against the CLI.
export const placements = ['front', 'spread'];
const ranks = {
  front: ['qa-d', 'qa-e', 'qa-c', 'room', 'qa-a', 'qa-f', 'qa-b', 'report', 'tests', 'coverage'],
  spread: ['qa-d', 'room', 'qa-e', 'report', 'qa-c', 'qa-a', 'tests', 'qa-f', 'qa-b', 'coverage'],
};
const labels = { tests: 'relevant', coverage: 'relevant', report: 'relevant', room: 'unrelated' };

export function relevanceFrame(placement, candidateBudget) {
  if (!placements.includes(placement)) throw new RangeError('Unknown placement');
  // The gate receives IDs only. Manual annotations are attached after recall.
  const frame = check({ rankedIds: ranks[placement], query: cases[0].query }, candidateBudget);
  return {
    ...frame,
    pair: { protocol: 'synthetic-paired-budget/v1', headSlot: 4, roomSlot: 1, placement },
    manual: {
      labels: { ...labels },
      returned: frame.result.items.map(({ id }) => ({ id, label: labels[id] })),
    },
  };
}

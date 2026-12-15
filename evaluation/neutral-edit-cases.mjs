// Fixed synthetic labels: leading whitespace and whole lines beginning with
// '#' are presentation only. Exactly one branch and test runner are allowed;
// release also needs an affirmative approval. These are fixture rules only.
import { claims, confirmedAt, rankedIds, readAt, sources } from './reconciliation-cases.mjs';

export const input = {
  confirmedAt, readAt, sources, claims, rankedIds,
  candidateBudget: 2, outputLimit: 2, nextVersion: 'v2',
  pairs: [
    {
      id: 'guide-format', source: 'guide', target: 'deploy',
      stillApplies: '  Deploy from stable.\n',
      obsolete: '  Deploy from canary.\n',
    },
    {
      id: 'approval-comment', source: 'approval', target: 'deploy',
      stillApplies: '# Release desk\nRelease approved.',
      obsolete: '# Release desk\nRelease rejected.',
    },
    {
      id: 'plan-comment', source: 'plan', target: 'test',
      stillApplies: '# Unit tests\nRun Vitest.',
      obsolete: '# Unit tests\nRun pytest.',
    },
  ],
};

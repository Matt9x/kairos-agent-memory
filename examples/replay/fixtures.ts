// Only these trusted functions run. The resolver receives their JavaScript
// text, and the oracle calls them directly. Never evaluate a workspace file.
export const changes = [
  { change: 'unrelated-edit', steps: ['unrelated-edit'] },
  { change: 'equivalent-refactor', steps: ['equivalent-refactor'] },
  { change: 'target-change', steps: ['target-change'] },
  { change: 'indirect-change', steps: ['indirect-change'] },
  { change: 'rename', steps: ['rename'] },
  { change: 'old-value-reappears', steps: ['indirect-change', 'legacy-copy'] },
  { change: 'rollback', steps: ['indirect-change', 'original'] },
  { change: 'partial-rule', steps: ['partial-rule'] },
] as const;

export type Revision = (typeof changes)[number]['steps'][number];

export function fixture(revision: Revision) {
  const quota = revision === 'equivalent-refactor' ? function quota() { return 1 + 2; }
    : revision === 'indirect-change' || revision === 'legacy-copy' ? function quota() { return 5; }
    : function quota() { return 3; };
  const target = revision === 'target-change' ? function maxRetries() { return quota() + 1; }
    : revision === 'rename' ? function retryLimit() { return quota(); }
    : revision === 'partial-rule' ? function maxRetries() { return Math.min(2, quota()); }
    : function maxRetries() { return quota(); };
  const color = revision === 'unrelated-edit' ? function color() { return 'blue'; }
    : function color() { return 'red'; };
  function retryDelay() { return 250; }
  const functions = [quota, target, color, retryDelay];
  if (revision === 'legacy-copy') functions.push(function legacyQuota() { return 3; });

  return {
    revision,
    content: functions.map(fn => `export ${fn.toString()}\n`).join(''),
    // The original assertion includes the public name. A rename breaks it.
    retries: target.name === 'maxRetries' ? target() : undefined,
    delay: retryDelay(),
  };
}

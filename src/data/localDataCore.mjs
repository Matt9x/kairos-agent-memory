const claimTransitions = {
  candidate: ['confirmed', 'needs_review', 'trashed', 'purged'],
  confirmed: ['needs_review', 'superseded', 'archived', 'trashed', 'purged'],
  needs_review: ['confirmed', 'superseded', 'archived', 'trashed', 'purged'],
  superseded: ['archived', 'trashed', 'purged'],
  archived: ['trashed', 'purged'],
  trashed: ['purged'],
  purged: [],
};

function transition(transitions, current, next, label) {
  if (!transitions[current]?.includes(next)) throw new Error(`Illegal ${label} transition: ${current} -> ${next}`);
  return next;
}
export const transitionClaim = (current, next) => transition(claimTransitions, current, next, 'claim');
export function assertIsoUtcTimestamp(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) || Number.isNaN(Date.parse(value)) || new Date(value).toISOString() !== value) throw new Error('Timestamp must be canonical ISO UTC');
  return value;
}

/** A scoped caller has already checked now. Validity windows are [from, until). */
export function validityIssue({ invalidatedAt, validFrom, validUntil }, now) {
  if (invalidatedAt != null) return 'invalidated';
  try {
    if (validFrom != null) assertIsoUtcTimestamp(validFrom);
    if (validUntil != null) assertIsoUtcTimestamp(validUntil);
  } catch { return 'invalid-window'; }
  if (validFrom != null && validUntil != null && validFrom >= validUntil) return 'invalid-window';
  if (validFrom != null && validFrom > now) return 'not-yet-valid';
  if (validUntil != null && validUntil <= now) return 'expired';
  return null;
}

export function claimStateIssues(claim, now) {
  const issues = [];
  if (claim.status !== 'confirmed') issues.push('claim-not-confirmed');
  const issue = validityIssue(claim, now);
  if (issue) issues.push(`claim-${issue}`);
  return issues;
}

export const isClaimRetrievable = (claim, now = new Date().toISOString()) => claimStateIssues(claim, now).length === 0;

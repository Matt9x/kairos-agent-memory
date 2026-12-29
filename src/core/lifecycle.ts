import type { ClaimStatus, MemoryClaim } from './types.js';

/** Canonical persistence table vocabulary used when validating receipt targets. */
export const canonicalTables: readonly string[] = Object.freeze(['scopes', 'sources', 'claims']);

const claimTransitions: Record<ClaimStatus, readonly ClaimStatus[]> = {
  candidate: ['confirmed', 'needs_review', 'trashed', 'purged'],
  confirmed: ['needs_review', 'superseded', 'archived', 'trashed', 'purged'],
  needs_review: ['confirmed', 'superseded', 'archived', 'trashed', 'purged'],
  superseded: ['archived', 'trashed', 'purged'],
  archived: ['trashed', 'purged'],
  trashed: ['purged'],
  purged: [],
};

function transition(
  transitions: Record<string, readonly string[]>,
  current: string,
  next: string,
  label: string,
): string {
  if (!Object.hasOwn(transitions, current) || !transitions[current]?.includes(next)) {
    throw new Error(`Illegal ${label} transition: ${current} -> ${next}`);
  }
  return next;
}

export function transitionClaim(current: ClaimStatus, next: ClaimStatus): ClaimStatus {
  return transition(claimTransitions, current, next, 'claim') as ClaimStatus;
}

export function assertIsoUtcTimestamp(value: unknown): string {
  if (
    typeof value !== 'string'
    || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)
    || Number.isNaN(Date.parse(value))
    || new Date(value).toISOString() !== value
  ) {
    throw new Error('Timestamp must be canonical ISO UTC');
  }
  return value;
}

export interface ValidityWindow {
  invalidatedAt?: string | null;
  validFrom?: string | null;
  validUntil?: string | null;
}

export type ValidityIssue = 'invalidated' | 'invalid-window' | 'not-yet-valid' | 'expired' | null;

/** Validity windows are half-open: [validFrom, validUntil). A scoped caller has already checked now. */
export function validityIssue(
  { invalidatedAt, validFrom, validUntil }: ValidityWindow,
  now: string,
): ValidityIssue {
  if (invalidatedAt != null) return 'invalidated';
  try {
    if (validFrom != null) assertIsoUtcTimestamp(validFrom);
    if (validUntil != null) assertIsoUtcTimestamp(validUntil);
  } catch {
    return 'invalid-window';
  }
  if (validFrom != null && validUntil != null && validFrom >= validUntil) return 'invalid-window';
  if (validFrom != null && validFrom > now) return 'not-yet-valid';
  if (validUntil != null && validUntil <= now) return 'expired';
  return null;
}

export function claimStateIssues(
  claim: Pick<MemoryClaim, 'status' | 'invalidatedAt' | 'validFrom' | 'validUntil'>,
  now: string,
): string[] {
  const issues: string[] = [];
  if (claim.status !== 'confirmed') issues.push('claim-not-confirmed');
  const issue = validityIssue(claim, now);
  if (issue) issues.push(`claim-${issue}`);
  return issues;
}

export function isClaimRetrievable(
  claim: Pick<MemoryClaim, 'status' | 'invalidatedAt' | 'validFrom' | 'validUntil'>,
  now: string = new Date().toISOString(),
): boolean {
  return claimStateIssues(claim, now).length === 0;
}

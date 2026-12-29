import { validityIssue } from './lifecycle.js';
import type { EligibilityBlocker, HistoricalSourceRef, MemorySource, SourceDigest } from './types.js';

export const isNonEmptyText = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0;

/** Explicit digest semantics: only a non-empty string or an explicit null is valid. */
export const validDigest = (value: unknown): value is SourceDigest =>
  value === null || isNonEmptyText(value);

export function refCopy({ sourceId, sourceVersion, sourceDigest }: HistoricalSourceRef): HistoricalSourceRef {
  return { sourceId, sourceVersion, sourceDigest };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validRef(ref: unknown): ref is HistoricalSourceRef {
  if (!isPlainObject(ref)) return false;
  return Object.hasOwn(ref, 'sourceId') && isNonEmptyText(ref.sourceId)
    && Object.hasOwn(ref, 'sourceVersion') && isNonEmptyText(ref.sourceVersion)
    && Object.hasOwn(ref, 'sourceDigest') && validDigest(ref.sourceDigest);
}

export function validRefs(refs: unknown): refs is HistoricalSourceRef[] {
  if (!Array.isArray(refs) || !refs.length) return false;
  const ids = new Set<string>();
  // Array iteration visits holes as undefined, which validRef rejects.
  for (let index = 0; index < refs.length; index++) {
    const ref: unknown = refs[index];
    if (!validRef(ref) || ids.has(ref.sourceId)) return false;
    ids.add(ref.sourceId);
  }
  return true;
}

export function sourceIssue(source: unknown, scopeId: string, now: string): string | null {
  if (!isPlainObject(source) || source.scopeId !== scopeId || source.visibility !== 'active') {
    return 'source-unavailable';
  }
  if (
    !isNonEmptyText(source.content)
    || !isNonEmptyText(source.sourceVersion)
    || !Object.hasOwn(source, 'sourceDigest')
    || !validDigest(source.sourceDigest)
  ) {
    return 'source-malformed';
  }
  const issue = validityIssue({
    invalidatedAt: source.invalidatedAt as string | null | undefined,
    validFrom: source.validFrom as string | null | undefined,
    validUntil: source.validUntil as string | null | undefined,
  }, now);
  return issue ? `source-${issue}` : null;
}

export interface SourceContext {
  sources: Map<string, MemorySource>;
  scopeId: string;
  now: string;
}

/** Report only IDs already in the claim. Never disclose current text or version/digest values. */
export function sourceBlockers(refs: unknown, { sources, scopeId, now }: SourceContext): EligibilityBlocker[] {
  if (!validRefs(refs)) return [{ code: 'source-refs-invalid' }];
  const blockers: EligibilityBlocker[] = [];
  for (const ref of refs) {
    const { sourceId } = ref;
    const source = sources.get(sourceId);
    const issue = sourceIssue(source, scopeId, now);
    if (issue) {
      blockers.push({ code: issue, sourceId });
      continue;
    }
    const current = source as MemorySource;
    if (current.sourceVersion !== ref.sourceVersion) {
      blockers.push({ code: 'source-version-mismatch', sourceId });
    }
    if (current.sourceDigest !== ref.sourceDigest) {
      blockers.push({ code: 'source-digest-mismatch', sourceId });
    }
  }
  return blockers;
}

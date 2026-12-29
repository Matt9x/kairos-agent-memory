import {
  assertIsoUtcTimestamp,
  claimStateIssues,
  transitionClaim,
} from './lifecycle.js';
import {
  isNonEmptyText as text,
  refCopy,
  sourceBlockers,
  sourceIssue,
  validDigest,
  validRefs,
} from './provenance.js';
import type {
  ArchiveCommand,
  ConfirmCommand,
  DeleteCommand,
  EditCommand,
  EligibilityBlocker,
  EligibilityDecision,
  EvaluateCandidateClaimsRequest,
  ExplainMemoryEligibilityBatchRequest,
  EvidenceSearchHit,
  ExplainMemoryRequest,
  FilterEligibleRequest,
  HistoricalSourceRef,
  MemoryClaim,
  MemoryCoreCommand,
  MemoryIndex,
  MemoryIndexEntry,
  MemorySearchHit,
  MemorySearchResult,
  MemorySnapshot,
  MemorySnapshotLike,
  MemorySource,
  ProposeClaimCommand,
  ReconcileRequest,
  ReconciliationChange,
  Scope,
  SearchEvidenceRequest,
  SearchMemoryRequest,
  SelectEvidenceRequest,
  SelectedEvidence,
  StaleClaimHint,
  SupersedeCommand,
  TraceSink,
  UpsertSourceCommand,
} from './types.js';

const normalize = (value: string): string => value.normalize('NFKC').toLocaleLowerCase('en-US').trim();

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

interface ScopeBase {
  scopeId: string;
  now: string;
}

interface FullScopeContext extends ScopeBase {
  sources: Map<string, MemorySource>;
  claims: Map<string, MemoryClaim>;
}

function indexById<T extends { id: string }>(rows: T[] | undefined, kind: string): Map<string, T>;
function indexById<T extends { id: string }, R>(
  rows: T[] | undefined,
  kind: string,
  project: (row: T) => R,
): Map<string, R>;
function indexById<T extends { id: string }, R = T>(
  rows: T[] | undefined,
  kind: string,
  project?: (row: T) => R,
): Map<string, R> {
  if (!Array.isArray(rows)) throw new Error(`Invalid ${kind} projection`);
  const index = new Map<string, R>();
  for (const row of rows) {
    const id = (row as { id?: unknown } | null | undefined)?.id;
    if (!text(id)) throw new Error(`Invalid ${kind} ID`);
    if (index.has(id)) throw new Error(`Duplicate ${kind} ID`);
    index.set(id, project ? project(row) : row as unknown as R);
  }
  return index;
}

// Claim-only maintenance does not need the source projection. A missing source
// projection must never look like a complete but empty set of current sources.
function memoryScope(
  snapshot: MemorySnapshotLike,
  request: ScopeBase,
  projection: 'claims',
): ScopeBase & { claims: Map<string, MemoryClaim> };
function memoryScope(
  snapshot: MemorySnapshotLike,
  request: ScopeBase,
  projection: 'sources',
): ScopeBase & { sources: Map<string, MemorySource> };
function memoryScope(snapshot: MemorySnapshotLike, request: ScopeBase): FullScopeContext;
function memoryScope(
  snapshot: MemorySnapshotLike,
  { scopeId, now }: ScopeBase,
  projection: 'all' | 'claims' | 'sources' = 'all',
): ScopeBase & { sources?: Map<string, MemorySource>; claims?: Map<string, MemoryClaim> } {
  assertIsoUtcTimestamp(now);
  const scopes: Scope[] = Array.isArray(snapshot.scopes) ? snapshot.scopes : [];
  const matches = scopes.filter((scope) => scope.id === scopeId);
  if (!text(scopeId) || matches.length !== 1 || matches[0]?.state !== 'active') {
    throw new Error('Invalid scope');
  }
  const context: ScopeBase & { sources?: Map<string, MemorySource>; claims?: Map<string, MemoryClaim> } = {
    scopeId,
    now,
  };
  if (projection !== 'claims') context.sources = indexById(snapshot.sources, 'source');
  if (projection !== 'sources') context.claims = indexById(snapshot.claims, 'claim');
  return context;
}

function claimBlockers(claim: MemoryClaim | undefined, context: FullScopeContext): EligibilityBlocker[] {
  if (
    !claim
    || claim.scopeId !== context.scopeId
    || claim.visibility !== 'active'
    || claim.status === 'trashed'
    || claim.status === 'purged'
  ) {
    return [{ code: 'claim-unavailable' }];
  }
  const blockers: EligibilityBlocker[] = claimStateIssues(claim, context.now).map((code) => ({ code }));
  if (
    !text(claim.statement)
    || !text(claim.sourceVersion)
    || !Object.hasOwn(claim, 'sourceDigest')
    || !validDigest(claim.sourceDigest)
  ) {
    blockers.push({ code: 'claim-malformed' });
  }
  return blockers.concat(sourceBlockers(claim.sources, context));
}

/** Inspect the live eligibility gate without looking up any query or cached text. */
export function explainMemoryEligibility(
  snapshot: MemorySnapshot,
  { scopeId, claimId, now }: ExplainMemoryRequest,
): EligibilityDecision {
  if (!text(claimId)) throw new Error('Invalid claim ID');
  const context = memoryScope(snapshot, { scopeId, now });
  const blockers = claimBlockers(context.claims.get(claimId), context);
  return { claimId, eligible: blockers.length === 0, blockers };
}

/**
 * Batch eligibility diagnosis. Builds the scoped claim/source maps once and
 * reuses the same `claimBlockers` path as `explainMemoryEligibility`, avoiding
 * O(N^2) map reconstruction when callers check an entire scope.
 */
export function explainMemoryEligibilityBatch(
  snapshot: MemorySnapshotLike,
  { scopeId, now, claimIds }: ExplainMemoryEligibilityBatchRequest,
): Map<string, EligibilityDecision> {
  const context = memoryScope(snapshot, { scopeId, now });
  const ids = claimIds ?? snapshot.claims.map((claim) => claim.id);
  const decisions = new Map<string, EligibilityDecision>();
  for (const claimId of ids) {
    if (decisions.has(claimId)) continue;
    const blockers = claimBlockers(context.claims.get(claimId), context);
    decisions.set(claimId, { claimId, eligible: blockers.length === 0, blockers });
  }
  return decisions;
}

function move(claim: MemoryClaim, next: MemoryClaim['status'], now: string): MemoryClaim {
  const status = transitionClaim(claim.status, next);
  return {
    ...claim,
    status,
    updatedAt: now,
    transitions: [...(claim.transitions ?? []), { from: claim.status, to: status, at: now }],
  };
}

function assertCommandWindow(validFrom: unknown, validUntil: unknown): void {
  try {
    if (validFrom != null) assertIsoUtcTimestamp(validFrom);
    if (validUntil != null) assertIsoUtcTimestamp(validUntil);
  } catch {
    throw new Error('Invalid claim validity window');
  }
  if (typeof validFrom === 'string' && typeof validUntil === 'string' && validFrom >= validUntil) {
    throw new Error('Invalid claim validity window');
  }
}

const SOURCE_UPSERT_FIELDS = new Set([
  'id', 'content', 'sourceVersion', 'sourceDigest', 'validFrom', 'validUntil', 'invalidatedAt',
]);

function applyUpsertSource(
  snapshot: MemorySnapshot,
  sourceInput: unknown,
  context: FullScopeContext,
): MemorySnapshot {
  if (!isPlainObject(sourceInput)) throw new Error('Invalid source upsert');
  if (Object.keys(sourceInput).some((key) => !SOURCE_UPSERT_FIELDS.has(key))) {
    throw new Error('Invalid source upsert');
  }
  const {
    id, content, sourceVersion, sourceDigest, validFrom, validUntil, invalidatedAt,
  } = sourceInput;
  if (
    !text(id)
    || !text(content)
    || !text(sourceVersion)
    || !Object.hasOwn(sourceInput, 'sourceDigest')
    || !validDigest(sourceDigest)
  ) {
    throw new Error('Invalid source upsert');
  }
  const existing = context.sources.get(id);
  if (existing && existing.scopeId !== context.scopeId) throw new Error('Invalid source scope');
  assertCommandWindow(validFrom, validUntil);
  try {
    if (invalidatedAt != null) assertIsoUtcTimestamp(invalidatedAt);
  } catch {
    throw new Error('Invalid source upsert');
  }
  const nextSource: MemorySource = {
    id,
    scopeId: context.scopeId,
    content,
    sourceVersion,
    sourceDigest,
    visibility: 'active',
    validFrom: (validFrom ?? null) as string | null,
    validUntil: (validUntil ?? null) as string | null,
    invalidatedAt: (invalidatedAt ?? null) as string | null,
  };
  // Updating a source never rewrites any claim's persisted historical refs.
  const index = snapshot.sources.findIndex((row) => row.id === id);
  const sources = snapshot.sources.map((row, position) => position === index ? nextSource : row);
  if (index === -1) sources.push(nextSource);
  return { ...snapshot, sources };
}

function applyProposeClaim(
  snapshot: MemorySnapshot,
  command: ProposeClaimCommand,
  context: FullScopeContext,
): MemorySnapshot {
  const policy = command.confirmationPolicy ?? 'strict';
  if (policy !== 'strict' && policy !== 'grounded') throw new Error('Invalid confirmation policy');
  const {
    scopeId, now, claimId, statement, sourceVersion, sourceDigest, sources,
  } = command;
  if (!text(claimId)) throw new Error('Invalid claim ID');
  if (context.claims.has(claimId)) throw new Error('Duplicate claim ID');
  if (
    !text(statement)
    || !text(sourceVersion)
    || !Object.hasOwn(command, 'sourceDigest')
    || !validDigest(sourceDigest)
    || !validRefs(sources)
  ) {
    throw new Error('Invalid proposed claim');
  }
  assertCommandWindow(command.validFrom, command.validUntil);
  const claim: MemoryClaim = {
    id: claimId,
    scopeId,
    statement: statement.trim(),
    status: policy === 'strict' ? 'candidate' : 'confirmed',
    visibility: 'active',
    sourceVersion,
    sourceDigest,
    sources: sources.map(refCopy),
    validFrom: command.validFrom ?? null,
    validUntil: command.validUntil ?? null,
    invalidatedAt: null,
    createdAt: now,
    updatedAt: now,
  };
  if (policy === 'grounded' && claimBlockers(claim, context).length) {
    throw new Error('Grounded proposal rejected: claim fails live eligibility gate');
  }
  return { ...snapshot, claims: [...snapshot.claims, claim] };
}

/** Pure command result. Persist the complete result atomically through the canonical writer. */
export function applyMemoryCommand(snapshot: MemorySnapshot, command: MemoryCoreCommand): MemorySnapshot {
  const { scopeId, now, kind } = command;
  const context = memoryScope(snapshot, { scopeId, now });

  if (kind === 'upsert_source') {
    return applyUpsertSource(snapshot, (command as UpsertSourceCommand).source, context);
  }
  if (kind === 'propose_claim') {
    return applyProposeClaim(snapshot, command as ProposeClaimCommand, context);
  }
  if (kind === 'reconcile') {
    return reconcileMemorySources(snapshot, { scopeId, now });
  }

  const claimCommand = command as ConfirmCommand | EditCommand | SupersedeCommand | ArchiveCommand | DeleteCommand;
  const { claimId } = claimCommand;
  const claim = context.claims.get(claimId);
  if (claim?.scopeId !== scopeId || claim.visibility !== 'active') throw new Error('Invalid claim scope');
  let updated: MemoryClaim;

  if (kind === 'confirm') {
    updated = move(claim, 'confirmed', now);
    if (claimBlockers(updated, context).length) {
      throw new Error('Invalid source or validity; refresh evidence before confirmation');
    }
  } else if (kind === 'edit') {
    const edit = command as EditCommand;
    if (
      !text(edit.statement)
      || !text(edit.sourceVersion)
      || edit.sourceVersion === claim.sourceVersion
      || (Object.hasOwn(edit, 'sourceDigest') && !validDigest(edit.sourceDigest))
      || !['candidate', 'confirmed', 'needs_review'].includes(claim.status)
    ) {
      throw new Error('Invalid claim edit');
    }
    updated = claim.status === 'needs_review' ? { ...claim } : move(claim, 'needs_review', now);
    updated = {
      ...updated,
      statement: edit.statement.trim(),
      sourceVersion: edit.sourceVersion,
      sourceDigest: edit.sourceDigest ?? null,
      updatedAt: now,
    };
    if (edit.sources !== undefined) {
      if (sourceBlockers(edit.sources, context).length) throw new Error('Invalid refreshed source');
      updated = { ...updated, sources: edit.sources.map(refCopy), invalidatedAt: null };
    }
  } else if (kind === 'supersede') {
    const replacement = context.claims.get((command as SupersedeCommand).replacementClaimId);
    if (!replacement || replacement === claim || claimBlockers(replacement, context).length) {
      throw new Error('Invalid replacement scope or source');
    }
    updated = { ...move(claim, 'superseded', now), supersededBy: replacement.id };
  } else if (kind === 'delete' || kind === 'archive') {
    updated = move(claim, kind === 'delete' ? 'trashed' : 'archived', now);
  } else {
    throw new Error('Invalid memory command');
  }
  return { ...snapshot, claims: snapshot.claims.map((row) => row === claim ? updated : row) };
}

export function archiveUnconfirmed(
  snapshot: MemorySnapshot,
  { scopeId, now }: ScopeBase,
): MemorySnapshot {
  memoryScope(snapshot, { scopeId, now }, 'claims');
  const cutoff = Date.parse(now) - 90 * 86400000;
  return {
    ...snapshot,
    claims: snapshot.claims.map((claim) => {
      if (
        claim.scopeId !== scopeId
        || claim.visibility !== 'active'
        || !['candidate', 'needs_review'].includes(claim.status)
      ) {
        return claim;
      }
      assertIsoUtcTimestamp(claim.createdAt);
      if (Date.parse(claim.createdAt) > cutoff) return claim;
      return move(claim.status === 'candidate' ? move(claim, 'needs_review', now) : claim, 'archived', now);
    }),
  };
}

export function pendingClaims(snapshot: MemorySnapshot, { scopeId, now }: ScopeBase): MemoryClaim[] {
  memoryScope(snapshot, { scopeId, now }, 'claims');
  return snapshot.claims
    .filter((claim) => claim.scopeId === scopeId
      && claim.visibility === 'active'
      && ['candidate', 'needs_review'].includes(claim.status))
    .map((claim) => {
      if (!validRefs(claim.sources)) throw new Error('Invalid historical source refs');
      return { ...claim, sources: claim.sources.map(refCopy) };
    });
}

function reconciliationChange(claim: MemoryClaim, context: FullScopeContext): ReconciliationChange | null {
  if (claim.scopeId !== context.scopeId || claim.visibility !== 'active') return null;
  if (!['candidate', 'confirmed', 'needs_review'].includes(claim.status)) return null;
  if (claim.status === 'needs_review' && claim.invalidatedAt != null) return null;
  const blockers = sourceBlockers(claim.sources, context);
  if (!blockers.length) return null;
  return { claimId: claim.id, from: claim.status, to: 'needs_review', blockers };
}

/** Source-driven changes only. No application of a cached preview is supported. */
export function previewMemoryReconciliation(snapshot: MemorySnapshot, request: ScopeBase): ReconciliationChange[] {
  const context = memoryScope(snapshot, request);
  const changes: ReconciliationChange[] = [];
  for (const claim of snapshot.claims) {
    const change = reconciliationChange(claim, context);
    if (change) changes.push(change);
  }
  return changes;
}

export function reconcileMemorySources(snapshot: MemorySnapshot, request: ReconcileRequest): MemorySnapshot {
  const context = memoryScope(snapshot, request);
  const changes: ReconciliationChange[] = [];
  const claims = snapshot.claims.map((claim) => {
    const change = reconciliationChange(claim, context);
    if (!change) return claim;
    changes.push(change);
    const updated = change.from === change.to ? claim : move(claim, change.to, context.now);
    return { ...updated, invalidatedAt: claim.invalidatedAt ?? context.now };
  });
  if (request.onTrace) {
    request.onTrace({ type: 'reconcile', scopeId: context.scopeId, changeCount: changes.length });
    for (const change of changes) {
      request.onTrace({
        type: 'reconcile-change',
        scopeId: context.scopeId,
        claimId: change.claimId,
        status: change.to,
        blockerCodes: change.blockers.map((blocker) => blocker.code),
      });
    }
  }
  return { ...snapshot, claims };
}

export function selectEvidence(
  snapshot: MemorySnapshot,
  { scopeId, now, selection }: SelectEvidenceRequest,
): SelectedEvidence[] {
  const context = memoryScope(snapshot, { scopeId, now }, 'sources');
  if (!Array.isArray(selection)) throw new Error('Invalid selected source');
  const selected = new Map<string, HistoricalSourceRef>();
  for (const ref of selection) {
    if (sourceBlockers([ref], context).length) throw new Error('Invalid selected source');
    selected.set(ref.sourceId, ref);
  }
  return [...selected.values()].map((ref) => ({
    ...refCopy(ref),
    scopeId,
    content: context.sources.get(ref.sourceId)!.content,
    method: 'manual' as const,
    eligibilityReasons: ['active-scope', 'active-source', 'source-version-matches', 'user-selected'],
  }));
}

export function searchEvidence(
  snapshot: MemorySnapshot,
  { scopeId, now, query, limit = 10 }: SearchEvidenceRequest,
): EvidenceSearchHit[] {
  const { sources } = memoryScope(snapshot, { scopeId, now }, 'sources');
  if (typeof query !== 'string' || !Number.isInteger(limit) || limit < 1 || limit > 100) {
    throw new Error('Invalid search request');
  }
  const chunks = normalize(query).split(/\s+/u).filter(Boolean);
  if (!chunks.length) return [];
  const matches: EvidenceSearchHit[] = [];
  for (const source of sources.values()) {
    if (sourceIssue(source, scopeId, now)) continue;
    const content = normalize(source.content);
    if (!chunks.every((chunk) => content.includes(chunk))) continue;
    matches.push({
      sourceId: source.id,
      sourceVersion: source.sourceVersion,
      sourceDigest: source.sourceDigest,
      scopeId,
      content: source.content,
      kind: 'evidence',
      method: 'lexical',
      eligibilityReasons: ['active-scope', 'active-source', 'literal-match'],
    });
    if (matches.length === limit) break;
  }
  return matches;
}

function searchableText(claim: MemoryClaim, sources: Map<string, MemorySource>): string {
  const parts: string[] = text(claim.statement) ? [claim.statement] : [];
  if (validRefs(claim.sources)) {
    for (const ref of claim.sources) {
      const source = sources.get(ref.sourceId);
      if (
        source
        && source.scopeId === claim.scopeId
        && source.visibility === 'active'
        && text(source.content)
      ) {
        parts.push(source.content);
      }
    }
  }
  return normalize(parts.join('\n'));
}

/** Disposable derived index. Never persist as canonical memory or authorize from cached eligibility. */
export function buildMemoryIndex(snapshot: MemorySnapshotLike): MemoryIndex {
  const sources = indexById(snapshot.sources, 'source');
  return indexById(snapshot.claims, 'claim', (claim) => ({
    statement: claim.statement,
    sourceVersion: claim.sourceVersion,
    sourceDigest: claim.sourceDigest,
    text: text(claim.statement) && validRefs(claim.sources) ? searchableText(claim, sources) : '',
  }) as MemoryIndexEntry);
}

const STALE_BLOCKER_CODES: ReadonlySet<string> = new Set([
  'claim-not-confirmed',
  'claim-invalidated',
  'claim-not-yet-valid',
  'claim-expired',
  'claim-invalid-window',
  'source-unavailable',
  'source-invalidated',
  'source-not-yet-valid',
  'source-expired',
  'source-invalid-window',
  'source-version-mismatch',
  'source-digest-mismatch',
]);

function evaluateClaimAgainstGate(
  claim: MemoryClaim,
  context: FullScopeContext,
  chunks: string[],
  cached: MemoryIndexEntry | undefined,
): { hit: boolean; staleHint: StaleClaimHint | null } {
  const cachedMatch = cached !== undefined
    && cached.statement === claim.statement
    && cached.sourceVersion === claim.sourceVersion
    && cached.sourceDigest === claim.sourceDigest
    && chunks.every((chunk) => cached.text.includes(chunk));
  const currentText = searchableText(claim, context.sources);
  const liveMatch = chunks.every((chunk) => currentText.includes(chunk));
  const blockers = claimBlockers(claim, context);

  // Hits keep the strict V1.1 candidate + live-gate semantics.
  if (cachedMatch && blockers.length === 0 && liveMatch) {
    return { hit: true, staleHint: null };
  }

  // Stale hints are scoped, visible, previously-confirmed-or-reconciled only.
  const staleStatus = claim.status === 'confirmed'
    || (claim.status === 'needs_review' && claim.invalidatedAt != null);
  if (
    claim.scopeId === context.scopeId
    && claim.visibility === 'active'
    && staleStatus
    && blockers.length > 0
    && (cachedMatch || liveMatch)
    && blockers.some((blocker) => STALE_BLOCKER_CODES.has(blocker.code))
  ) {
    return {
      hit: false,
      staleHint: {
        claimId: claim.id,
        status: claim.status as StaleClaimHint['status'],
        blockers,
      },
    };
  }
  return { hit: false, staleHint: null };
}

function currentIndexEntry(claim: MemoryClaim, sources: Map<string, MemorySource>): MemoryIndexEntry {
  return {
    statement: claim.statement,
    sourceVersion: claim.sourceVersion,
    sourceDigest: claim.sourceDigest,
    text: text(claim.statement) && validRefs(claim.sources) ? searchableText(claim, sources) : '',
  };
}

function toSearchHit(claim: MemoryClaim, scopeId: string): MemorySearchHit {
  return {
    claimId: claim.id,
    statement: claim.statement,
    scopeId,
    sourceVersion: claim.sourceVersion,
    sourceDigest: claim.sourceDigest,
    sources: claim.sources.map(refCopy),
    method: 'lexical',
    eligibilityReasons: ['active-scope', 'confirmed', 'active-validity', 'source-version-matches', 'literal-match'],
  };
}

function emitSearchTrace(
  onTrace: TraceSink | undefined,
  scopeId: string,
  hits: MemorySearchHit[],
  staleHints: StaleClaimHint[],
): void {
  if (!onTrace) return;
  onTrace({ type: 'search', scopeId, hitCount: hits.length, staleHintCount: staleHints.length });
  for (const hint of staleHints) {
    onTrace({
      type: 'stale-hint',
      scopeId,
      claimId: hint.claimId,
      status: hint.status,
      blockerCodes: hint.blockers.map((blocker) => blocker.code),
    });
  }
}

function parseSearchChunks(query: unknown, limit: unknown): string[] {
  if (typeof query !== 'string' || !Number.isInteger(limit) || (limit as number) < 1 || (limit as number) > 100) {
    throw new Error('Invalid search request');
  }
  return normalize(query).split(/\s+/u).filter(Boolean);
}

/**
 * Literal retrieval with a live eligibility gate.
 *
 * `hits` contains only confirmed, live-eligible claims. `staleHints` explains,
 * without disclosing payloads, why a query-matching previously confirmed claim
 * (or a source-drift-marked needs_review claim) is currently blocked.
 */
export function searchMemory(
  index: MemoryIndex,
  snapshot: MemorySnapshotLike,
  { scopeId, now, query, limit = 10, onTrace }: SearchMemoryRequest,
): MemorySearchResult {
  const context = memoryScope(snapshot, { scopeId, now });
  const chunks = parseSearchChunks(query, limit);
  if (!chunks.length) {
    if (onTrace) onTrace({ type: 'search', scopeId, hitCount: 0, staleHintCount: 0 });
    return { hits: [], staleHints: [] };
  }
  const matches: MemoryClaim[] = [];
  const staleHints: StaleClaimHint[] = [];
  for (const claim of snapshot.claims) {
    const evaluation = evaluateClaimAgainstGate(claim, context, chunks, index.get(claim.id));
    if (evaluation.hit) matches.push(claim);
    else if (evaluation.staleHint) staleHints.push(evaluation.staleHint);
  }
  const hits = matches
    .sort((a, b) => a.id.localeCompare(b.id, 'en'))
    .slice(0, limit)
    .map((claim) => toSearchHit(claim, scopeId));
  staleHints.sort((a, b) => a.claimId.localeCompare(b.claimId, 'en'));
  emitSearchTrace(onTrace, scopeId, hits, staleHints);
  return { hits, staleHints };
}

/**
 * Local batch gate for a partial projection (candidate claims + their referenced sources).
 * Reuses the exact `claimBlockers` / `sourceBlockers` path and matches `searchMemory`
 * evaluated against a freshly built index over the same canonical snapshot.
 *
 * When `candidateIds` is supplied, only those claims are evaluated and hits preserve
 * that ranked candidate order (for BM25 / RRF retrieval); otherwise hits sort by claimId.
 */
export function evaluateCandidateClaims(
  snapshot: MemorySnapshotLike,
  { scopeId, now, query, limit = 10, candidateIds, onTrace }: EvaluateCandidateClaimsRequest,
): MemorySearchResult {
  const context = memoryScope(snapshot, { scopeId, now });
  const chunks = parseSearchChunks(query, limit);
  if (!chunks.length) {
    if (onTrace) onTrace({ type: 'search', scopeId, hitCount: 0, staleHintCount: 0 });
    return { hits: [], staleHints: [] };
  }
  let candidates: MemoryClaim[];
  if (candidateIds) {
    const seen = new Set<string>();
    candidates = [];
    for (const claimId of candidateIds) {
      if (seen.has(claimId)) continue;
      seen.add(claimId);
      const claim = context.claims.get(claimId);
      if (claim && claim.scopeId === scopeId) candidates.push(claim);
    }
  } else {
    candidates = snapshot.claims;
  }
  const matches: MemoryClaim[] = [];
  const staleHints: StaleClaimHint[] = [];
  for (const claim of candidates) {
    const evaluation = evaluateClaimAgainstGate(
      claim,
      context,
      chunks,
      currentIndexEntry(claim, context.sources),
    );
    if (evaluation.hit) matches.push(claim);
    else if (evaluation.staleHint) staleHints.push(evaluation.staleHint);
  }
  const ordered = candidateIds
    ? matches
    : [...matches].sort((a, b) => a.id.localeCompare(b.id, 'en'));
  const hits = ordered.slice(0, limit).map((claim) => toSearchHit(claim, scopeId));
  staleHints.sort((a, b) => a.claimId.localeCompare(b.claimId, 'en'));
  emitSearchTrace(onTrace, scopeId, hits, staleHints);
  return { hits, staleHints };
}

/** Dense experiments must apply exactly the same live eligibility gate. No shipping dense backend. */
export function filterEligibleClaimIds(
  snapshot: MemorySnapshot,
  { scopeId, now, ids }: FilterEligibleRequest,
): string[] {
  const context = memoryScope(snapshot, { scopeId, now });
  return [...new Set(ids)].filter((id) => claimBlockers(context.claims.get(id), context).length === 0);
}

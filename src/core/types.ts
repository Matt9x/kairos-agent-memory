/**
 * V2 domain types for the Kairos provenance-aware memory core.
 *
 * This module contains types only. The pure core has no third-party runtime
 * dependencies; everything here is erased at compile time.
 */

export type ClaimStatus =
  | 'candidate'
  | 'confirmed'
  | 'needs_review'
  | 'superseded'
  | 'archived'
  | 'trashed'
  | 'purged';

export type VisibilityState = 'active' | 'deleting' | 'trashed' | 'archived' | 'purged';

/** Opaque caller-supplied digest token. `null` must be explicit; `undefined` is invalid. */
export type SourceDigest = string | null;

export type ConfirmationPolicy = 'strict' | 'grounded';

export type MemoryCommandKind =
  | 'confirm'
  | 'edit'
  | 'supersede'
  | 'archive'
  | 'delete'
  | 'upsert_source'
  | 'propose_claim'
  | 'reconcile';

export type BlockerCode =
  | 'claim-unavailable'
  | 'claim-not-confirmed'
  | 'claim-malformed'
  | 'claim-invalidated'
  | 'claim-not-yet-valid'
  | 'claim-expired'
  | 'claim-invalid-window'
  | 'source-unavailable'
  | 'source-malformed'
  | 'source-refs-invalid'
  | 'source-invalidated'
  | 'source-not-yet-valid'
  | 'source-expired'
  | 'source-invalid-window'
  | 'source-version-mismatch'
  | 'source-digest-mismatch'
  | (string & {});

export interface HistoricalSourceRef {
  sourceId: string;
  sourceVersion: string;
  sourceDigest: SourceDigest;
}

/** Public, non-leaking blocker shape. Never carries statements, source text, versions or digest values. */
export interface EligibilityBlocker {
  code: BlockerCode;
  sourceId?: string;
}

export interface EligibilityDecision {
  claimId: string;
  eligible: boolean;
  blockers: EligibilityBlocker[];
}

export interface Scope {
  id: string;
  state: string;
}

export interface MemorySource {
  id: string;
  scopeId: string;
  content: string;
  sourceVersion: string;
  sourceDigest: SourceDigest;
  visibility: VisibilityState;
  validFrom?: string | null;
  validUntil?: string | null;
  invalidatedAt?: string | null;
}

export interface ClaimTransition {
  from: ClaimStatus;
  to: ClaimStatus;
  at: string;
}

export interface MemoryClaim {
  id: string;
  scopeId: string;
  statement: string;
  status: ClaimStatus;
  sourceVersion: string;
  sourceDigest: SourceDigest;
  /** Persisted historical source refs. Facts about the past; never rewritten from current sources. */
  sources: HistoricalSourceRef[];
  visibility: VisibilityState;
  validFrom?: string | null;
  validUntil?: string | null;
  invalidatedAt?: string | null;
  createdAt: string;
  updatedAt: string;
  transitions?: ClaimTransition[];
  supersededBy?: string;
}

export interface MemorySnapshot {
  scopes: Scope[];
  sources: MemorySource[];
  claims: MemoryClaim[];
}

/* ---------------------------------------------------------------------------
 * Pure command vocabulary
 * ------------------------------------------------------------------------- */

interface CoreCommandBase {
  scopeId: string;
  now: string;
}

export interface ConfirmCommand extends CoreCommandBase {
  kind: 'confirm';
  claimId: string;
}

export interface EditCommand extends CoreCommandBase {
  kind: 'edit';
  claimId: string;
  statement: string;
  sourceVersion: string;
  sourceDigest?: SourceDigest;
  sources?: HistoricalSourceRef[];
}

export interface SupersedeCommand extends CoreCommandBase {
  kind: 'supersede';
  claimId: string;
  replacementClaimId: string;
}

export interface ArchiveCommand extends CoreCommandBase {
  kind: 'archive';
  claimId: string;
}

export interface DeleteCommand extends CoreCommandBase {
  kind: 'delete';
  claimId: string;
  receiptId: string;
}

export interface SourceUpsertInput {
  id: string;
  content: string;
  sourceVersion: string;
  sourceDigest: SourceDigest;
  validFrom?: string | null;
  validUntil?: string | null;
  invalidatedAt?: string | null;
}

export interface UpsertSourceCommand extends CoreCommandBase {
  kind: 'upsert_source';
  source: SourceUpsertInput;
}

export interface ProposeClaimCommand extends CoreCommandBase {
  kind: 'propose_claim';
  claimId: string;
  statement: string;
  sourceVersion: string;
  sourceDigest: SourceDigest;
  sources: HistoricalSourceRef[];
  validFrom?: string | null;
  validUntil?: string | null;
  confirmationPolicy?: ConfirmationPolicy;
}

export interface ReconcileCommand extends CoreCommandBase {
  kind: 'reconcile';
}

export type MemoryCoreCommand =
  | ConfirmCommand
  | EditCommand
  | SupersedeCommand
  | ArchiveCommand
  | DeleteCommand
  | UpsertSourceCommand
  | ProposeClaimCommand
  | ReconcileCommand;

/** Commands accepted by the persistence adapter carry an idempotency command id. */
export type MemoryCommand = MemoryCoreCommand & { commandId: string };

/* ---------------------------------------------------------------------------
 * Query / trace types
 * ------------------------------------------------------------------------- */

export interface TraceEvent {
  type: string;
  scopeId?: string;
  claimId?: string;
  commandId?: string;
  commandKind?: MemoryCommandKind;
  status?: string;
  blockerCodes?: string[];
  hitCount?: number;
  staleHintCount?: number;
  changeCount?: number;
  policy?: ConfirmationPolicy;
  phase?: string;
  [key: string]: unknown;
}

export type TraceSink = (event: TraceEvent) => void;

/**
 * Reserved protocol switches for future ablation experiments. M1 always runs
 * the live gate, supports both confirmation policies, and persists source refs
 * (reference granularity); these flags are typed but not yet wired to alternate
 * implementations.
 */
export type GateMode = 'fail-closed' | 'fail-closed-with-hints' | 'off';
export type RetrievalMode = 'fts5' | 'external' | 'hybrid';
export type ProvenanceGranularity = 'source-ref' | 'source-snapshot' | 'file' | 'section' | 'symbol';

export interface ProtocolFlags {
  gateMode?: GateMode;
  retrievalMode?: RetrievalMode;
  confirmationPolicy?: ConfirmationPolicy;
  provenanceGranularity?: ProvenanceGranularity;
  [flag: string]: unknown;
}

export interface BaseQuery {
  scopeId: string;
  now: string;
}

export interface ExplainMemoryRequest extends BaseQuery {
  claimId: string;
}

export interface ExplainMemoryEligibilityBatchRequest extends BaseQuery {
  /** Optional subset of claim ids; omitted means every claim in the snapshot. */
  claimIds?: readonly string[];
}

export interface FilterEligibleRequest extends BaseQuery {
  ids: string[];
}

export interface SearchEvidenceRequest extends BaseQuery {
  query: string;
  limit?: number;
}

export interface SelectEvidenceRequest extends BaseQuery {
  selection: HistoricalSourceRef[];
}

export interface ReconcileRequest extends BaseQuery {
  onTrace?: TraceSink;
}

export interface SearchMemoryRequest extends BaseQuery {
  query: string;
  limit?: number;
  onTrace?: TraceSink;
}

export interface EvaluateCandidateClaimsRequest extends BaseQuery {
  query: string;
  limit?: number;
  /** Optional ranked candidate order. When supplied, only these claims are evaluated and hits keep this order. */
  candidateIds?: readonly string[];
  onTrace?: TraceSink;
}

export type MemorySnapshotLike = Pick<MemorySnapshot, 'scopes' | 'sources' | 'claims'>;

export interface ArchiveUnconfirmedRequest extends BaseQuery {
  onTrace?: TraceSink;
}

export interface MemoryIndexEntry {
  statement: string;
  sourceVersion: string;
  sourceDigest: SourceDigest;
  text: string;
}

/** Disposable derived index. It accelerates candidate discovery and never authorizes recall. */
export type MemoryIndex = Map<string, MemoryIndexEntry>;

export interface MemorySearchHit {
  claimId: string;
  statement: string;
  scopeId: string;
  sourceVersion: string;
  sourceDigest: SourceDigest;
  sources: HistoricalSourceRef[];
  method: 'lexical';
  eligibilityReasons: string[];
}

/**
 * Non-leaking stale hint. Only ids, lifecycle status and blocker codes/ids are
 * exposed; never statements, source text, versions or digest values.
 */
export interface StaleClaimHint {
  claimId: string;
  status: 'confirmed' | 'needs_review';
  blockers: EligibilityBlocker[];
}

export interface MemorySearchResult {
  hits: MemorySearchHit[];
  staleHints: StaleClaimHint[];
}

export interface ReconciliationChange {
  claimId: string;
  from: ClaimStatus;
  to: 'needs_review';
  blockers: EligibilityBlocker[];
}

export interface EvidenceSearchHit {
  sourceId: string;
  sourceVersion: string;
  sourceDigest: SourceDigest;
  scopeId: string;
  content: string;
  kind: 'evidence';
  method: 'lexical';
  eligibilityReasons: string[];
}

export interface SelectedEvidence extends HistoricalSourceRef {
  scopeId: string;
  content: string;
  method: 'manual';
  eligibilityReasons: string[];
}


/* ---------------------------------------------------------------------------
 * Pluggable retrieval layer
 * ------------------------------------------------------------------------- */

export interface RetrieverQuery {
  scopeId: string;
  query: string;
  limit: number;
}

export interface RetrievalCandidate {
  claimId: string;
  score: number;
  method: string;
}

/* ---------------------------------------------------------------------------
 * Persistence port contract
 * ------------------------------------------------------------------------- */

export interface RawScopeRow {
  id: string;
  state: string;
}

export interface RawSourceRow {
  id: string;
  scope_id: string;
  content: string;
  source_version: string;
  source_digest: SourceDigest;
  valid_from?: string | null;
  valid_until?: string | null;
  invalidated_at?: string | null;
}

export interface RawClaimRow {
  id: string;
  scope_id: string;
  statement: string;
  status: string;
  source_version: string;
  source_digest: SourceDigest;
  source_refs_json: string;
  valid_from?: string | null;
  valid_until?: string | null;
  invalidated_at?: string | null;
  created_at: string;
  updated_at: string;
  transitions_json?: string;
  superseded_by?: string | null;
}

export interface ReceiptTarget {
  table: string;
  id: string;
}

export interface RawLifecycleReceipt {
  id: string;
  scopeId: string;
  status: string;
  targets: ReceiptTarget[];
}

/** Raw scoped projection returned by the caller-owned storage port. */
export interface RawScopeProjection {
  scope: RawScopeRow | null;
  sources: RawSourceRow[];
  claims: RawClaimRow[];
  receipts: RawLifecycleReceipt[];
}

export interface MemoryCommandReceipt {
  command: MemoryCommand;
  status: 'persisted' | 'trashed';
}

export interface PersistMemoryCommandRequest {
  commandId: string;
  scopeId: string;
  command: MemoryCommand;
  /** Complete desired claim rows for every claim created or changed by the command. */
  desiredClaims: MemoryClaim[];
  /** Complete desired source rows for every source created or changed by the command. */
  desiredSources: MemorySource[];
}

export interface TrashMemoryRequest {
  commandId: string;
  scopeId: string;
  command: MemoryCommand;
  receiptId: string;
  claimId: string;
}

/**
 * Generic storage port. The port owns transactions, durability and idempotency
 * receipt persistence; the adapter validates commands before and state after.
 */
export interface MemoryStoragePort {
  readMemoryScope(request: { scopeId: string }): Promise<RawScopeProjection> | RawScopeProjection;
  lookupMemoryCommand(
    request: { commandId: string; scopeId: string },
  ): Promise<MemoryCommandReceipt | undefined> | MemoryCommandReceipt | undefined;
  persistMemoryCommand(
    request: PersistMemoryCommandRequest,
  ): Promise<MemoryCommandReceipt> | MemoryCommandReceipt;
  trash(request: TrashMemoryRequest): Promise<MemoryCommandReceipt> | MemoryCommandReceipt;
}

export interface MemoryPersistenceAdapterOptions {
  onTrace?: TraceSink;
}

export interface ReadScopedMemoryRequest extends BaseQuery {}

export interface MemoryPersistenceAdapter {
  readScopedMemory(request: ReadScopedMemoryRequest): Promise<MemorySnapshot>;
  rebuildLexicalIndex(request: ReadScopedMemoryRequest): Promise<void>;
  /** Drop a derived cache after a separate, externally committed transaction. */
  invalidateLexicalIndex?(scopeId: string): void;
  searchMemory(request: SearchMemoryRequest): Promise<MemorySearchResult>;
  searchEvidence(request: SearchEvidenceRequest): Promise<EvidenceSearchHit[]>;
  selectEvidence(request: SelectEvidenceRequest): Promise<SelectedEvidence[]>;
  pendingClaims(request: ReadScopedMemoryRequest): Promise<MemoryClaim[]>;
  explainMemoryEligibility(request: ExplainMemoryRequest): Promise<EligibilityDecision>;
  previewMemoryReconciliation(request: ReconcileRequest): Promise<ReconciliationChange[]>;
  execute(command: MemoryCommand): Promise<MemoryCommandReceipt>;
}

import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, realpathSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createMemoryPersistenceAdapter, MemoryPersistenceError } from '../core/persistenceAdapter.js';
import { explainMemoryEligibility, explainMemoryEligibilityBatch, previewMemoryReconciliation } from '../core/memoryCore.js';
import type {
  ConfirmationPolicy,
  EligibilityBlocker,
  EligibilityDecision,
  HistoricalSourceRef,
  MemoryClaim,
  MemoryCommand,
  MemoryPersistenceAdapter,
  MemorySearchHit,
  MemorySearchResult,
  MemorySnapshotLike,
  SourceDigest,
  StaleClaimHint,
  TraceEvent,
  TraceSink,
} from '../core/types.js';
import { GitWorkspaceSyncer, type SyncOptions, type SyncedSource } from '../code-provenance/gitSync.js';
import { sha256Hex } from '../code-provenance/fileResolver.js';
import { parseSourceId, tryParseSourceId } from '../code-provenance/sourceUri.js';
import { requireSqliteFts5, SqliteMemoryStore, type ClaimReviewRecord } from '../storage/sqliteStore.js';
import { resolveSource } from '../code-provenance/resolver.js';
import { suggestSourceDependencies, type SourceDependencySuggestions } from '../code-provenance/sourceSuggestions.js';
import type { ProvenanceGranularity, SyncSummary } from '../code-provenance/types.js';
import { createJsonlTraceSink } from './trace.js';

export type ServiceProvenanceGranularity = 'file' | 'section' | 'symbol';

export interface WorkspaceMemoryServiceOptions {
  repoRoot: string;
  /** Defaults to `<repoRoot>/.kairos/memory.db`. `:memory:` is supported for tests. */
  dbPath?: string;
  /** Defaults to `workspace`. */
  scopeId?: string;
  /** Bind an existing nonempty, unbound scope after verifying its root and backing up the store. */
  adoptUnboundScope?: boolean;
  /** Defaults to `grounded`. */
  defaultPolicy?: ConfirmationPolicy;
  /** Reject legacy refresh without a review id. Applies to this service/client. */
  requireReview?: boolean;
  /** Optional JSONL trace output (one TraceEvent per line). */
  traceFile?: string;
  onTrace?: TraceSink;
  /** Automatic discovery granularity for Git sync (defaults to `file`). */
  provenanceGranularity?: ServiceProvenanceGranularity;
  /** Test seam; production defaults to the system clock. */
  now?: () => string;
}

export class KairosWorkspaceError extends Error {
  readonly code: string;
  readonly details: Record<string, unknown>;
  readonly nextActions: AgentNextAction[];

  constructor(code: string, message: string, details: Record<string, unknown> = {}, nextActions: AgentNextAction[] = []) {
    super(message);
    this.name = 'KairosWorkspaceError';
    this.code = code;
    this.details = details;
    this.nextActions = nextActions;
  }
}

export interface AgentNextAction {
  action: string;
  claimId?: string;
  sourceIds?: string[];
  files?: string[];
  tool?: string;
  arguments?: Record<string, unknown>;
  message: string;
}

export interface RememberInput {
  statement: string;
  sources: string[];
  policy?: ConfirmationPolicy;
  claimId?: string;
  commandId?: string;
  validFrom?: string | null;
  validUntil?: string | null;
}

export interface RememberResult {
  ok: true;
  claimId: string;
  status: MemoryClaim['status'];
  policy: ConfirmationPolicy;
  statement: string;
  sources: HistoricalSourceRef[];
  eligible: boolean;
  blockers: EligibilityBlocker[];
  nextActions: AgentNextAction[];
}

export interface RecallInput {
  query: string;
  limit?: number;
  autoSync?: boolean;
}

export interface RecallResult {
  ok: true;
  observation: Observation;
  scopeId: string;
  query: string;
  limit: number;
  hits: MemorySearchHit[];
  staleHints: StaleClaimHint[];
  syncSummary: SyncSummary | null;
  nextActions: AgentNextAction[];
}

export type ReconcileMode = 'preview' | 'apply' | 'suggest' | 'review' | 'refresh' | 'archive' | 'delete' | 'supersede';

export interface ReconcileInput {
  mode: ReconcileMode;
  reviewId?: string;
  reason?: string;
  claimId?: string;
  commandId?: string;
  /** Optional replacement source URIs for `refresh`; defaults to the claim's historical refs. */
  sources?: string[];
  /** Optional replacement statement for `refresh` (use when the fact text itself changed). */
  statement?: string;
  /** Required for `supersede`: the live-eligible replacement claim id. */
  replacementClaimId?: string;
  /** Optional deterministic receipt id for `delete`. */
  receiptId?: string;
}

export interface ReconcilePreviewChange {
  claimId: string;
  from: MemoryClaim['status'];
  to: 'needs_review';
  blockers: EligibilityBlocker[];
}

export interface PendingClaimSummary {
  claimId: string;
  status: MemoryClaim['status'];
  kind: 'candidate' | 'needs_review' | 'stale';
  blockers: EligibilityBlocker[];
}

export interface ReconcileResult {
  ok: true;
  observation?: Observation;
  reviewId?: string;
  evidence?: { required: string[]; added: string[]; removed: string[] };
  suggestions?: SourceDependencySuggestions;
  reviewBound?: boolean;
  replayed?: boolean;
  mode: ReconcileMode;
  claimId?: string;
  changes?: ReconcilePreviewChange[];
  remaining?: ReconcilePreviewChange[];
  /** Non-leaking list of pending/stale claims (candidate, needs_review, blocked confirmed). */
  pending?: PendingClaimSummary[];
  refreshed?: boolean;
  confirmed?: boolean;
  retired?: boolean;
  replacementClaimId?: string;
  statement?: string;
  status?: MemoryClaim['status'];
  eligible?: boolean;
  blockers?: EligibilityBlocker[];
  sources?: HistoricalSourceRef[];
  nextActions: AgentNextAction[];
}

export interface Observation {
  basis: 'stored_projection' | 'workspace_sync';
  checkedAt: string;
  lastSyncAt: string | null;
}

export interface ExplainResult {
  ok: true;
  observation: Observation;
  claimId: string;
  status: MemoryClaim['status'] | null;
  eligible: boolean;
  blockers: EligibilityBlocker[];
  nextActions: AgentNextAction[];
}

export interface StatusCounts {
  total: number;
  confirmed: number;
  candidate: number;
  needs_review: number;
  drifted: number;
  superseded: number;
  archived: number;
}

export interface StatusResult {
  ok: true;
  observation: Observation;
  requireReview: boolean;
  scopeId: string;
  repoRoot: string;
  dbPath: string;
  policy: ConfirmationPolicy;
  counts: StatusCounts;
  lastSyncAt: string | null;
  lastSync: (SyncSummary & { at?: string }) | null;
  nextActions: AgentNextAction[];
}

export interface DoctorIssue {
  claimId: string;
  status: MemoryClaim['status'];
  kind: 'drifted' | 'pending' | 'blocked';
  blockers: EligibilityBlocker[];
  nextActions: AgentNextAction[];
}

export interface DoctorReport {
  ok: boolean;
  observation: Observation;
  scopeId: string;
  checkedAt: string;
  syncSummary: SyncSummary | null;
  issues: DoctorIssue[];
  driftedCount: number;
  pendingCount: number;
}

export interface InspectResult {
  found: boolean;
  observation: Observation;
  reviews?: ClaimReviewRecord[];
  scopeId: string;
  claimId: string;
  claim?: MemoryClaim;
  eligibility?: EligibilityDecision;
  nextActions: AgentNextAction[];
}

export const DEFAULT_SCOPE_ID = 'workspace';
export const CALL_HOST_SCOPE = 'kairos-ide-bindings-v1';

const ROOT_BINDING = 'workspace_root_v1';

function canonicalWorkspaceRoot(path: string): { root: string; identity: string } {
  try {
    const root = realpathSync.native(path);
    const stat = statSync(root, { bigint: true });
    // A new directory can occupy the previous pathname. Bind the physical root,
    // not a Git commit or branch, and never persist the raw path or file IDs.
    if (stat.isDirectory()) {
      const identity = sha256Hex(JSON.stringify([ROOT_BINDING, root, String(stat.dev), String(stat.ino)]));
      return { root, identity };
    }
  } catch {
    // Avoid including a private absolute path in a startup error.
  }
  throw new KairosWorkspaceError(
    'WORKSPACE_ROOT_UNAVAILABLE',
    'WORKSPACE_ROOT_UNAVAILABLE. The workspace root must be an accessible directory.',
  );
}

function bindingMismatch(): never {
  throw new KairosWorkspaceError(
    'WORKSPACE_SCOPE_MISMATCH',
    'WORKSPACE_SCOPE_MISMATCH. This scope is bound to another workspace. Choose a different scope or database.',
  );
}

/** Check only the selected scope. Never infer ownership from HEAD or matching source files. */
function needsRootBinding(db: DatabaseSync, scopeId: string, identity: string, adopt: boolean): boolean {
  const tables = new Set(db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").all().map(row => row.name));
  if (tables.has('scopes')) {
    const scope = db.prepare('SELECT state FROM scopes WHERE id = ?').get(scopeId);
    if (scope && scope.state !== 'active') throw new MemoryPersistenceError('SCOPE_HIDDEN');
  }
  if (tables.has('workspace_meta')) {
    const saved = db.prepare('SELECT value FROM workspace_meta WHERE scope_id = ? AND key = ?').get(scopeId, ROOT_BINDING);
    if (saved) {
      if (saved.value !== identity) bindingMismatch();
      return false;
    }
  }
  if (!adopt) {
    // Older schemas lack some tables. Check for data without loading any payload.
    for (const table of ['claims', 'sources', 'commands', 'receipts', 'workspace_meta', 'claim_reviews']) {
      if (tables.has(table) && db.prepare(`SELECT 1 FROM ${table} WHERE scope_id = ? LIMIT 1`).get(scopeId)) {
        throw new KairosWorkspaceError(
          'WORKSPACE_SCOPE_UNBOUND',
          'WORKSPACE_SCOPE_UNBOUND. Back up the database and verify its original workspace before explicitly adopting this scope.',
        );
      }
    }
  }
  return true;
}

function bindWorkspace(store: SqliteMemoryStore, scopeId: string, identity: string, adopt: boolean): void {
  // Serialize first use and repeat the read-only preflight under the writer lock.
  store.db.exec('BEGIN IMMEDIATE');
  try {
    const unbound = needsRootBinding(store.db, scopeId, identity, adopt);
    store.ensureScope(scopeId);
    if (unbound) {
      store.db.prepare('INSERT INTO workspace_meta (scope_id, key, value, updated_at) VALUES (?, ?, ?, ?)')
        .run(scopeId, ROOT_BINDING, identity, new Date().toISOString());
      if (store.getMeta(scopeId, ROOT_BINDING)?.value !== identity) {
        throw new KairosWorkspaceError('WORKSPACE_SCOPE_UNVERIFIED', 'Could not verify the workspace binding.');
      }
    }
    store.db.exec('COMMIT');
  } catch (error) {
    try { store.db.exec('ROLLBACK'); } catch { /* Preserve the original failure. */ }
    throw error;
  }
}

/** Deterministic claim-level source version/digest derived from historical refs. */
export function claimBundleForSources(refs: readonly HistoricalSourceRef[]): {
  sourceVersion: string;
  sourceDigest: SourceDigest;
} {
  if (refs.length === 1) {
    // Preserve explicit null digests; never coerce null to an empty string.
    return { sourceVersion: refs[0]!.sourceVersion, sourceDigest: refs[0]!.sourceDigest };
  }
  const versionKey = refs.map((ref) => `${ref.sourceId}\u0000${ref.sourceVersion}`).join('\u0001');
  return {
    sourceVersion: `multi:${sha256Hex(versionKey).slice(0, 16)}`,
    sourceDigest: sha256Hex(JSON.stringify(refs)),
  };
}

function requireText(value: unknown, label: string, maxLength = 100_000): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new KairosWorkspaceError('INVALID_ARGUMENT', `${label} must be a non-empty string`);
  }
  if (value.length > maxLength) {
    throw new KairosWorkspaceError('INVALID_ARGUMENT', `${label} is too long`);
  }
  return value.trim();
}

function validateLimit(value: unknown, fallback = 10, max = 50): number {
  if (value === undefined) return fallback;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > max) {
    throw new KairosWorkspaceError('INVALID_ARGUMENT', `limit must be an integer between 1 and ${max}`);
  }
  return value;
}

function sourceIdsFromBlockers(blockers: readonly EligibilityBlocker[]): string[] {
  const ids: string[] = [];
  for (const blocker of blockers) {
    if (blocker.sourceId && !ids.includes(blocker.sourceId)) ids.push(blocker.sourceId);
  }
  return ids;
}

function filesFromSourceIds(sourceIds: readonly string[]): string[] {
  const files: string[] = [];
  for (const sourceId of sourceIds) {
    const parsed = tryParseSourceId(sourceId);
    const relpath = parsed?.relpath ?? sourceId;
    if (!files.includes(relpath)) files.push(relpath);
  }
  return files;
}

function isDriftBlocker(blocker: EligibilityBlocker): boolean {
  return blocker.code.startsWith('source-') || blocker.code === 'claim-invalidated';
}

function refreshAction(claimId: string, sourceIds: string[]): AgentNextAction {
  return {
    action: 'refresh_claim',
    claimId,
    sourceIds,
    tool: 'memory_reconcile',
    arguments: { mode: 'refresh', claimId },
    message: 'After re-reading the current source, call memory_reconcile with mode="refresh" for this claim.',
  };
}

function readAction(claimId: string, sourceIds: string[]): AgentNextAction {
  const files = filesFromSourceIds(sourceIds);
  return {
    action: 'read_source',
    claimId,
    sourceIds,
    files,
    message: `Re-read the latest source (${files.join(', ') || 'referenced source'}) before refreshing claim ${claimId}. Do not rely on stale memory.`,
  };
}

function syncBeforeUse(): AgentNextAction {
  return {
    action: 'sync_before_use',
    tool: 'memory_recall',
    message: 'This is a stored projection. Run memory_recall with autoSync=true before relying on it.',
  };
}

/** Actionable guidance derived only from non-leaking blockers. */
export function actionsForBlockers(
  claimId: string,
  status: MemoryClaim['status'] | null,
  blockers: readonly EligibilityBlocker[],
): AgentNextAction[] {
  if (!blockers.length) return [];
  const codes = new Set(blockers.map((blocker) => blocker.code));
  const sourceIds = sourceIdsFromBlockers(blockers);
  const actions: AgentNextAction[] = [];

  if (codes.has('claim-unavailable')) {
    actions.push({
      action: 'no_action',
      claimId,
      message: 'Claim is unavailable in this scope (deleted, hidden or never existed). Do not infer its contents.',
    });
    return actions;
  }

  if (status === 'superseded' || status === 'archived') {
    actions.push({
      action: 'no_action',
      claimId,
      message: `Claim is ${status} and is not retrievable.`,
    });
    return actions;
  }

  const sourceRelated = blockers.some((blocker) =>
    blocker.code.startsWith('source-') || blocker.code === 'claim-invalidated');
  if (sourceRelated) {
    if (sourceIds.length) actions.push(readAction(claimId, sourceIds));
    actions.push(refreshAction(claimId, sourceIds));
    if (codes.has('source-unavailable') || codes.has('source-invalidated')) {
      actions.push({
        action: 'restore_or_rewrite',
        claimId,
        sourceIds,
        message: 'If the file or symbol was removed intentionally, do not refresh; retire this claim (memory_reconcile mode="archive" or "delete") and record a new memory only after reading the replacement source.',
      });
    }
    const retireMode = status === 'candidate' ? 'delete' : 'archive';
    actions.push({
      action: 'retire_if_obsolete',
      claimId,
      tool: 'memory_reconcile',
      arguments: { mode: retireMode, claimId },
      message: retireMode === 'delete'
        ? 'A candidate cannot be archived. If it is no longer worth confirming, retire it with memory_reconcile mode="delete".'
        : 'If the memory is no longer true after re-reading the source, retire it with memory_reconcile mode="archive" (or "delete") so it stops appearing in staleHints/doctor.',
    });
  } else if (codes.has('claim-not-confirmed')) {
    actions.push(refreshAction(claimId, sourceIds));
  } else if (
    codes.has('claim-expired') || codes.has('claim-not-yet-valid') || codes.has('claim-invalid-window')
  ) {
    actions.push({
      action: 'no_refresh',
      claimId,
      message: 'Claim validity window blocks retrieval; refreshing source evidence cannot make it eligible.',
    });
  }
  return actions;
}

function actionsForStaleHints(hints: readonly StaleClaimHint[]): AgentNextAction[] {
  const actions: AgentNextAction[] = [];
  for (const hint of hints) {
    const sourceIds = sourceIdsFromBlockers(hint.blockers);
    if (sourceIds.length) actions.push(readAction(hint.claimId, sourceIds));
    actions.push(refreshAction(hint.claimId, sourceIds));
    actions.push({
      action: 'retire_if_obsolete',
      claimId: hint.claimId,
      sourceIds,
      tool: 'memory_reconcile',
      arguments: { mode: 'archive', claimId: hint.claimId },
      message: 'If re-reading shows the memory is no longer true, retire it with memory_reconcile mode="archive" (or "delete") instead of refreshing; otherwise it keeps appearing as stale.',
    });
  }
  return actions;
}

function wrapCommandError(error: unknown, context: string): KairosWorkspaceError {
  if (error instanceof KairosWorkspaceError) return error;
  const message = error instanceof Error ? error.message : String(error);
  let code = 'MEMORY_COMMAND_REJECTED';
  if (/Grounded proposal rejected/i.test(message)) code = 'GROUNDED_REJECTED';
  else if (/Duplicate claim ID/i.test(message)) code = 'CLAIM_ALREADY_EXISTS';
  else if (/Invalid source|Invalid refreshed source/i.test(message)) code = 'SOURCE_INVALID';
  return new KairosWorkspaceError(code, `${context}: ${message}`, { cause: message });
}

/**
 * High-level workspace memory facade shared by the MCP server and the CLI.
 * It composes SqliteMemoryStore, the persistence adapter and GitWorkspaceSyncer
 * without changing any core provenance invariant.
 */
export class WorkspaceMemoryService {
  readonly repoRoot: string;
  readonly dbPath: string;
  readonly scopeId: string;
  readonly defaultPolicy: ConfirmationPolicy;
  readonly requireReview: boolean;
  readonly provenanceGranularity: ServiceProvenanceGranularity;
  readonly traceFile?: string;
  readonly store: SqliteMemoryStore;
  readonly adapter: MemoryPersistenceAdapter;
  readonly syncer: GitWorkspaceSyncer;

  private readonly nowFn: () => string;
  private readonly workspaceIdentity?: string;
  private readonly extraTrace?: TraceSink;
  private readonly fileTrace?: TraceSink;
  private closed = false;

  constructor(options: WorkspaceMemoryServiceOptions, role?: 'call-host') {
    try {
      requireSqliteFts5();
    } catch (error) {
      if (!(error instanceof MemoryPersistenceError) || error.code !== 'SQLITE_FTS5_REQUIRED') throw error;
      throw new KairosWorkspaceError(error.code,
        'SQLITE_FTS5_REQUIRED. Use a Node.js 22.16+ LTS or 24+ build that includes SQLite FTS5.');
    }
    const root = resolve(options.repoRoot || '.');
    const configuredDb = typeof options.dbPath === 'string' && options.dbPath.trim() ? options.dbPath.trim() : undefined;
    const workspace = configuredDb === ':memory:' ? null : canonicalWorkspaceRoot(root);
    this.repoRoot = workspace?.root ?? root;
    this.workspaceIdentity = workspace?.identity;
    this.dbPath = configuredDb === ':memory:'
      ? ':memory:'
      : resolve(configuredDb ?? join(this.repoRoot, '.kairos', 'memory.db'));
    this.scopeId = (options.scopeId ?? DEFAULT_SCOPE_ID).trim() || DEFAULT_SCOPE_ID;
    if (this.scopeId === CALL_HOST_SCOPE && role !== 'call-host') {
      throw new KairosWorkspaceError('SCOPE_RESERVED', 'Use the IDE host to check this private call scope.');
    }
    const adopt = options.adoptUnboundScope === true;
    if (workspace && existsSync(this.dbPath)) {
      // A rejected open must not upgrade an old database or switch its journal mode.
      const existing = new DatabaseSync(this.dbPath, { readOnly: true });
      try {
        needsRootBinding(existing, this.scopeId, workspace.identity, adopt);
      } finally {
        existing.close();
      }
    }
    this.defaultPolicy = options.defaultPolicy ?? 'grounded';
    this.requireReview = options.requireReview ?? false;
    this.provenanceGranularity = options.provenanceGranularity ?? 'file';
    const configuredTrace = typeof options.traceFile === 'string' && options.traceFile.trim() ? options.traceFile.trim() : undefined;
    this.traceFile = configuredTrace ? resolve(configuredTrace) : undefined;
    this.nowFn = options.now ?? (() => new Date().toISOString());
    this.extraTrace = options.onTrace;
    this.fileTrace = this.traceFile
      ? createJsonlTraceSink(this.traceFile, {
        onError: (error) => {
          process.stderr.write(`kairos: trace write failed: ${error instanceof Error ? error.message : String(error)}\n`);
        },
      })
      : undefined;

    if (this.dbPath !== ':memory:') mkdirSync(dirname(this.dbPath), { recursive: true });
    this.store = new SqliteMemoryStore(this.dbPath);
    try {
      this.adapter = createMemoryPersistenceAdapter(this.store, { onTrace: this.emit });
      this.syncer = new GitWorkspaceSyncer({
        repoRoot: this.repoRoot,
        runtimeFiles: this.traceFile ? [this.traceFile] : [],
        store: this.store,
        scopeId: this.scopeId,
        onTrace: this.emit,
        provenanceGranularity: this.provenanceGranularity as ProvenanceGranularity,
      });
      if (workspace) bindWorkspace(this.store, this.scopeId, workspace.identity, adopt);
      else this.store.ensureScope(this.scopeId);
    } catch (error) {
      this.close();
      throw error;
    }
  }

  private readonly emit = (event: TraceEvent): void => {
    const enriched: TraceEvent = {
      ...event,
      timestamp: typeof event.timestamp === 'string' ? event.timestamp : new Date().toISOString(),
    };
    for (const sink of [this.extraTrace, this.fileTrace]) {
      if (!sink) continue;
      try {
        sink(enriched);
      } catch {
        // Observers never affect memory correctness.
      }
    }
  };

  close(): void {
    if (this.closed) return;
    this.closed = true;
    try {
      this.store.close();
    } catch {
      // Already closed by a signal handler.
    }
  }

  /** Emit a structured trace event to all configured trace sinks. */
  trace(event: TraceEvent): void {
    this.emit(event);
  }

  // A long-lived MCP server can outlive its checkout. Recheck the physical
  // directory and one indexed metadata row before a workspace operation.
  assertWorkspace(): void {
    if (!this.workspaceIdentity) return;
    if (canonicalWorkspaceRoot(this.repoRoot).identity !== this.workspaceIdentity ||
        this.store.getMeta(this.scopeId, ROOT_BINDING)?.value !== this.workspaceIdentity) {
      bindingMismatch();
    }
  }

  private now(): string {
    const value = this.nowFn();
    if (typeof value !== 'string' || Number.isNaN(Date.parse(value))) {
      throw new KairosWorkspaceError('CLOCK_INVALID', 'Clock returned an invalid timestamp');
    }
    return value;
  }

  private laterThan(previous: string): string {
    const next = this.now();
    if (next > previous) return next;
    return new Date(Date.parse(previous) + 1).toISOString();
  }

  private newId(prefix: string): string {
    return `${prefix}-${randomUUID()}`;
  }

  private recordSync(summary: SyncSummary): void {
    const at = this.now();
    this.store.setMeta(this.scopeId, 'last_sync_at', at, at);
    this.store.setMeta(this.scopeId, 'last_sync_summary', JSON.stringify({ ...summary, at }), at);
    this.emit({
      type: 'workspace-sync-recorded',
      scopeId: this.scopeId,
      at,
      head: summary.head,
      driftedClaimIds: summary.driftedClaimIds,
      updatedSources: summary.updatedSources,
      removedSources: summary.removedSources,
    });
  }

  private observation(checkedAt: string, synced = false): Observation {
    return {
      basis: synced ? 'workspace_sync' : 'stored_projection',
      checkedAt,
      lastSyncAt: this.store.getMeta(this.scopeId, 'last_sync_at')?.value ?? null,
    };
  }

  private guidance(actions: AgentNextAction[]): AgentNextAction[] {
    if (!this.requireReview) return actions;
    return actions.map(action => action.arguments?.mode === 'refresh'
      ? {
        ...action,
        action: 'review_claim',
        arguments: { ...action.arguments, mode: 'review' },
        message: 'Supply the proposed statement to memory_reconcile mode="review". Re-read every required source, then repeat the verified proposal with mode="refresh" and the reviewId.',
      } : action);
  }

  /** Incremental Git workspace sync + persistent last-sync metadata. */
  sync(options: SyncOptions = {}): SyncSummary {
    this.assertWorkspace();
    const summary = this.syncer.sync({ ...options, now: options.now ?? this.now() });
    this.recordSync(summary);
    return summary;
  }

  private resolveTrackedSources(sourceIds: readonly string[], now: string): Array<SyncedSource | null> {
    try {
      return this.syncer.trackSources(sourceIds, { now });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new KairosWorkspaceError('SOURCE_INVALID', 'Could not track the requested sources: ' + message);
    }
  }

  /** Record a claim bound to one or more file/section/symbol sources. */
  async remember(input: RememberInput): Promise<RememberResult> {
    this.assertWorkspace();
    const statement = requireText(input.statement, 'statement');
    const rawSources = Array.isArray(input.sources) ? input.sources : [];
    const sourceIds: string[] = [];
    for (const raw of rawSources) {
      if (typeof raw !== 'string' || !raw.trim()) {
        throw new KairosWorkspaceError('INVALID_ARGUMENT', 'sources must be a non-empty array of source URIs');
      }
      const sourceId = raw.trim();
      try {
        parseSourceId(sourceId);
      } catch (error) {
        throw new KairosWorkspaceError(
          'INVALID_SOURCE_URI',
          `Invalid source URI "${sourceId}": ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      if (!sourceIds.includes(sourceId)) sourceIds.push(sourceId);
    }
    if (!sourceIds.length) {
      throw new KairosWorkspaceError('INVALID_ARGUMENT', 'At least one file:, section: or symbol: source is required');
    }
    const policy: ConfirmationPolicy = input.policy ?? this.defaultPolicy;
    if (policy !== 'grounded' && policy !== 'strict') {
      throw new KairosWorkspaceError('INVALID_ARGUMENT', 'policy must be "grounded" or "strict"');
    }

    const now = this.now();
    const commandId = input.commandId === undefined ? this.newId('cmd') : requireText(input.commandId, 'commandId');
    const prior = this.store.lookupMemoryCommand({ scopeId: this.scopeId, commandId })?.command;
    const requestedId = input.claimId === undefined ? undefined : requireText(input.claimId, 'claimId');
    if (prior && (prior.kind !== 'propose_claim' || prior.statement !== statement ||
        (requestedId && prior.claimId !== requestedId) || prior.confirmationPolicy !== policy ||
        (prior.validFrom ?? null) !== (input.validFrom ?? null) || (prior.validUntil ?? null) !== (input.validUntil ?? null) ||
        JSON.stringify(prior.sources.map(ref => ref.sourceId)) !== JSON.stringify(sourceIds))) {
      throw new KairosWorkspaceError('COMMAND_ID_CONFLICT', 'This commandId has already been used for another request.');
    }
    const tracked = this.resolveTrackedSources(sourceIds, now);
    const missing = sourceIds.filter((_, index) => tracked[index] === null);
    if (missing.length) {
      throw new KairosWorkspaceError(
        'SOURCE_UNAVAILABLE',
        `Source not found or not resolvable in the current workspace: ${missing.join(', ')}. Use file:<path>, section:<path>#<heading-path> or symbol:<path>#<SymbolPath>.`,
        { sourceIds: missing },
        missing.map((sourceId) => {
          const parsed = tryParseSourceId(sourceId);
          return {
            action: 'inspect_source_uri',
            sourceIds: [sourceId],
            files: parsed ? [parsed.relpath] : [],
            message: parsed?.level === 'section'
              ? 'Check the Markdown heading slug path (nested headings use a/b) and re-run memory_remember.'
              : parsed?.level === 'symbol'
                ? 'Check the symbol path with the file contents (e.g. Class.method or top-level name) and re-run memory_remember.'
                : 'Check that the repository-relative file exists and re-run memory_remember.',
          };
        }),
      );
    }

    const refs: HistoricalSourceRef[] = tracked.map((source) => ({
      sourceId: source!.sourceId,
      sourceVersion: source!.sourceVersion,
      sourceDigest: source!.sourceDigest,
    }));
    const bundle = claimBundleForSources(refs);
    if (prior && JSON.stringify(prior.sources) !== JSON.stringify(refs)) {
      throw new KairosWorkspaceError('COMMAND_ID_CONFLICT', 'The previously recorded sources changed. Review before retrying.');
    }
    const claimId = requestedId ?? prior?.claimId ?? this.newId('claim');
    const command: MemoryCommand = {
      kind: 'propose_claim',
      scopeId: this.scopeId,
      now: prior?.now ?? now,
      commandId,
      claimId,
      statement,
      sourceVersion: bundle.sourceVersion,
      sourceDigest: bundle.sourceDigest,
      sources: refs,
      confirmationPolicy: policy,
    };
    if (input.validFrom !== undefined) command.validFrom = input.validFrom;
    if (input.validUntil !== undefined) command.validUntil = input.validUntil;

    try {
      await this.adapter.execute(prior ?? command);
    } catch (error) {
      throw wrapCommandError(error, 'memory_remember failed');
    }

    const snapshot = this.store.readLocalSnapshot(this.scopeId, [claimId]);
    const claim = snapshot.claims.find((row) => row.id === claimId);
    const decision = claim
      ? explainMemoryEligibility(snapshot, { scopeId: this.scopeId, now, claimId })
      : { claimId, eligible: false, blockers: [{ code: 'claim-unavailable' }] };
    const nextActions: AgentNextAction[] = claim?.status === 'confirmed' && decision.eligible
      ? [{ action: 'recall', message: 'Memory is confirmed and live-eligible. Use memory_recall to retrieve it.' }]
      : actionsForBlockers(claimId, claim?.status ?? null, decision.blockers);
    if (claim?.status === 'candidate') {
      nextActions.unshift({
        action: 'confirm_claim',
        claimId,
        tool: 'memory_reconcile',
        arguments: { mode: 'refresh', claimId },
        message: 'Stored as candidate (strict policy). Review it, then call memory_reconcile with mode="refresh" to confirm once eligible.',
      });
    }
    return {
      ok: true,
      claimId,
      status: claim?.status ?? (policy === 'grounded' ? 'confirmed' : 'candidate'),
      policy,
      statement: claim?.statement ?? statement,
      sources: refs,
      eligible: decision.eligible,
      blockers: decision.blockers,
      nextActions: this.guidance(nextActions),
    };
  }

  /** Retrieve live-eligible memories, optionally running incremental Git sync first. */
  async recall(input: RecallInput): Promise<RecallResult> {
    const query = requireText(input.query, 'query', 4_000);
    const limit = validateLimit(input.limit, 10, 50);
    let syncSummary: SyncSummary | null = null;
    if (input.autoSync !== false) {
      syncSummary = this.sync();
    } else {
      this.assertWorkspace();
    }
    const now = this.now();
    const result: MemorySearchResult = this.store.searchMemory({
      scopeId: this.scopeId,
      now,
      query,
      limit,
      onTrace: this.emit,
    });
    const nextActions: AgentNextAction[] = actionsForStaleHints(result.staleHints);
    if (!result.hits.length && !result.staleHints.length) {
      nextActions.push({
        action: 'remember_if_needed',
        message: 'No eligible memory matched. If this is durable project knowledge, call memory_remember with an exact file:/section:/symbol: source.',
      });
    } else if (syncSummary && result.hits.length && !result.staleHints.length) {
      nextActions.push({ action: 'use_hits', message: 'Use only the eligible hits as memory; they passed the live provenance gate.' });
    }
    if (result.staleHints.length) {
      nextActions.unshift({
        action: 'do_not_use_stale_memory',
        message: 'staleHints are NOT valid memory. Re-read the listed sources and refresh each hinted claim before relying on it.',
      });
    }
    if (!syncSummary) nextActions.unshift(syncBeforeUse());
    return {
      ok: true,
      observation: this.observation(now, !!syncSummary),
      scopeId: this.scopeId,
      query,
      limit,
      hits: result.hits,
      staleHints: result.staleHints,
      syncSummary,
      nextActions: this.guidance(nextActions),
    };
  }

  private previewAt(now: string): ReconcilePreviewChange[] {
    const snapshot: MemorySnapshotLike = this.store.readLocalSnapshot(this.scopeId);
    return previewMemoryReconciliation(snapshot, { scopeId: this.scopeId, now });
  }

  private pendingAt(now: string): PendingClaimSummary[] {
    const snapshot = this.store.readLocalSnapshot(this.scopeId);
    const relevant = snapshot.claims.filter((claim) =>
      claim.status === 'candidate' || claim.status === 'needs_review' || claim.status === 'confirmed');
    const decisions = explainMemoryEligibilityBatch(snapshot, {
      scopeId: this.scopeId,
      now,
      claimIds: relevant.map((claim) => claim.id),
    });
    const pending: PendingClaimSummary[] = [];
    for (const claim of relevant) {
      const decision = decisions.get(claim.id);
      if (!decision || decision.eligible) continue;
      pending.push({
        claimId: claim.id,
        status: claim.status,
        kind: (claim.status === 'confirmed' ? 'stale' : claim.status) as PendingClaimSummary['kind'],
        blockers: decision.blockers,
      });
    }
    return pending;
  }

  /** Preview/apply source-drift reconciliation, refresh a claim, or retire/supersede it. */
  async reconcile(input: ReconcileInput): Promise<ReconcileResult> {
    this.assertWorkspace();
    const mode = input.mode;
    if (!['preview', 'apply', 'suggest', 'review', 'refresh', 'archive', 'delete', 'supersede'].includes(mode)) {
      throw new KairosWorkspaceError(
        'INVALID_ARGUMENT',
        'mode must be "preview", "apply", "suggest", "review", "refresh", "archive", "delete" or "supersede"',
      );
    }
    if (mode !== 'refresh' && (input.reviewId !== undefined || input.reason !== undefined)) {
      throw new KairosWorkspaceError('INVALID_ARGUMENT', 'reviewId and reason are only valid with refresh');
    }
    if (mode === 'apply') this.sync();
    const now = this.now();
    if (mode === 'suggest') {
      if (!Array.isArray(input.sources) || input.sources.length !== 1) {
        throw new KairosWorkspaceError('INVALID_ARGUMENT', 'Suggest requires exactly one symbol source.');
      }
      const sourceId = requireText(input.sources[0], 'sources[0]', 2_000);
      const parsed = tryParseSourceId(sourceId);
      if (parsed?.level !== 'symbol' || this.syncer.excludes(parsed.relpath)) throw new KairosWorkspaceError('INVALID_ARGUMENT', 'Expected a symbol URI.');
      const file = resolveSource('file:' + parsed.relpath, { repoRoot: this.repoRoot, ignore: this.syncer.ignore });
      if (!file) throw new KairosWorkspaceError('SOURCE_UNAVAILABLE', 'Cannot read this source.');
      return {
        ok: true, mode, suggestions: suggestSourceDependencies(sourceId, file.content),
        nextActions: [{
          action: 'verify_sources',
          message: 'Suggestions are partial. Review every source and explicitly supply the chosen set; no claim was written.',
        }],
      };
    }
    if (mode === 'preview') {
      const changes = this.previewAt(now);
      const pending = this.pendingAt(now);
      this.emit({ type: 'reconcile-preview', scopeId: this.scopeId, changeCount: changes.length, pendingCount: pending.length });
      return {
        ok: true,
        mode,
        observation: this.observation(now),
        changes,
        pending,
        nextActions: this.guidance(changes.length
          ? [{
            action: 'apply_or_refresh',
            tool: 'memory_reconcile',
            arguments: { mode: 'apply' },
            message: 'Call memory_reconcile with mode="apply" to mark drifted claims needs_review, or begin a review with a proposed statement.',
          }]
          : pending.length
            ? [{
              action: 'review_or_refresh',
              tool: 'memory_reconcile',
              arguments: { mode: 'refresh', claimId: pending[0]!.claimId },
              message: 'Pending claims need review. For a strict candidate or needs_review claim whose sources are current, call memory_reconcile mode="refresh" only after verifying the statement is still true.',
            }]
            : [syncBeforeUse()]),
      };
    }

    if (mode === 'apply') {
      const changes = this.previewAt(now);
      const commandId = typeof input.commandId === 'string' && input.commandId.trim()
        ? input.commandId.trim()
        : this.newId('cmd');
      const previous = this.store.lookupMemoryCommand({ scopeId: this.scopeId, commandId })?.command;
      if (previous && previous.kind !== 'reconcile') {
        throw new KairosWorkspaceError('COMMAND_ID_CONFLICT', 'This commandId has already been used for another operation.');
      }
      try {
        await this.adapter.execute({
          kind: 'reconcile',
          scopeId: this.scopeId,
          now: previous?.now ?? now,
          commandId,
        });
      } catch (error) {
        throw wrapCommandError(error, 'memory_reconcile apply failed');
      }
      const later = this.laterThan(now);
      const remaining = this.previewAt(later);
      const pending = this.pendingAt(later);
      return {
        ok: true,
        mode,
        observation: this.observation(now, true),
        changes,
        remaining,
        pending,
        nextActions: this.guidance(changes.length
          ? [{
            action: 'refresh_claims',
            tool: 'memory_reconcile',
            arguments: { mode: 'refresh', claimId: changes[0]!.claimId },
            message: 'Drifted claims are now needs_review. Re-read each source, then call memory_reconcile with mode="refresh" and that claimId.',
          }]
          : [{ action: 'no_action', message: 'No source-driven reconciliation changes were pending.' }]),
      };
    }

    const claimId = requireText(input.claimId, 'claimId');
    if (mode === 'refresh' || mode === 'review') return this.refreshClaim(claimId, input, now);

    // Deleting a claim hides it behind its deletion receipt, so a retry of the
    // same delete command cannot find the claim in the local projection. Honor
    // the persisted command receipt here to keep caller commandId retries
    // idempotent instead of reporting CLAIM_NOT_FOUND.
    const suppliedCommandId = typeof input.commandId === 'string' && input.commandId.trim()
      ? input.commandId.trim()
      : undefined;
    if (mode === 'delete' && suppliedCommandId) {
      const prior = this.store.lookupMemoryCommand({ scopeId: this.scopeId, commandId: suppliedCommandId });
      if (prior && prior.command.kind === 'delete'
        && prior.command.scopeId === this.scopeId && prior.command.claimId === claimId) {
        const requestedReceiptId = typeof input.receiptId === 'string' && input.receiptId.trim()
          ? input.receiptId.trim()
          : undefined;
        if (requestedReceiptId !== undefined && requestedReceiptId !== prior.command.receiptId) {
          throw new KairosWorkspaceError(
            'COMMAND_ID_CONFLICT',
            `commandId "${suppliedCommandId}" was already used for a delete with a different receiptId`,
            { claimId, commandId: suppliedCommandId },
          );
        }
        // Revalidate the original lifecycle receipt and its effect. A historic
        // delete cannot report success if the claim has since been restored.
        try {
          await this.adapter.execute(prior.command);
        } catch (error) {
          throw wrapCommandError(error, 'Delete retry could not verify the original receipt');
        }
        return {
          ok: true,
          mode: 'delete',
          claimId,
          status: 'trashed',
          retired: true,
          eligible: false,
          blockers: [],
          nextActions: [{
            action: 'no_action',
            message: 'Claim was already deleted by this commandId; the operation is idempotent and stays hidden from retrieval and diagnostics.',
          }],
        };
      }
    }

    const beforeSnapshot = this.store.readLocalSnapshot(this.scopeId, [claimId]);
    const claim = beforeSnapshot.claims.find((row) => row.id === claimId);
    if (!claim) {
      throw new KairosWorkspaceError(
        'CLAIM_NOT_FOUND',
        `Claim "${claimId}" is not available in scope "${this.scopeId}"`,
        { claimId },
        [{ action: 'no_action', claimId, message: 'The claim does not exist, was already deleted, or belongs to another scope.' }],
      );
    }
    if (mode === 'archive' && claim.status === 'archived') {
      return {
        ok: true, mode, claimId, status: 'archived', retired: true, eligible: false, blockers: [],
        nextActions: [{ action: 'no_action', message: 'Claim is already archived and no longer participates in retrieval or diagnostics.' }],
      };
    }

    const baseCommandId = typeof input.commandId === 'string' && input.commandId.trim()
      ? input.commandId.trim()
      : this.newId('cmd');
    try {
      if (mode === 'archive') {
        await this.adapter.execute({
          kind: 'archive', scopeId: this.scopeId, now, commandId: baseCommandId, claimId,
        });
      } else if (mode === 'delete') {
        const receiptId = typeof input.receiptId === 'string' && input.receiptId.trim()
          ? input.receiptId.trim()
          : `receipt-${randomUUID()}`;
        await this.adapter.execute({
          kind: 'delete', scopeId: this.scopeId, now, commandId: baseCommandId, receiptId, claimId,
        });
      } else {
        const replacementClaimId = requireText(input.replacementClaimId, 'replacementClaimId');
        if (replacementClaimId === claimId) {
          throw new KairosWorkspaceError('INVALID_ARGUMENT', 'replacementClaimId must differ from claimId');
        }
        this.sync();
        if (!this.explain(replacementClaimId).eligible) {
          throw new KairosWorkspaceError('REPLACEMENT_INELIGIBLE',
            'Replacement is not eligible after workspace synchronization. The original was not retired.');
        }
        const previous = this.store.lookupMemoryCommand({ scopeId: this.scopeId, commandId: baseCommandId })?.command;
        await this.adapter.execute({
          kind: 'supersede',
          scopeId: this.scopeId,
          now: previous?.now ?? this.now(),
          commandId: baseCommandId,
          claimId,
          replacementClaimId,
        });
      }
    } catch (error) {
      throw wrapCommandError(error, `memory_reconcile ${mode} failed`);
    }

    const status: MemoryClaim['status'] = mode === 'archive' ? 'archived' : mode === 'delete' ? 'trashed' : 'superseded';
    return {
      ok: true,
      mode,
      claimId,
      status,
      retired: true,
      eligible: false,
      blockers: [],
      ...(mode === 'supersede' ? { replacementClaimId: requireText(input.replacementClaimId, 'replacementClaimId') } : {}),
      nextActions: [{
        action: 'remember_replacement',
        message: 'The claim is retired and will no longer appear in hits, staleHints or doctor. If a replacement fact exists, record it with memory_remember and exact sources.',
      }],
    };
  }

  private observeRefs(ids: string[]): HistoricalSourceRef[] {
    const observed = this.syncer.observeSources(ids);
    return observed.map((source, i) => {
      if (!source) throw new KairosWorkspaceError('SOURCE_UNAVAILABLE', 'Review source unavailable', { sourceId: ids[i] });
      return { sourceId: ids[i]!, sourceVersion: source.sourceVersion, sourceDigest: source.sourceDigest };
    });
  }

  private reviewClaim(
    claim: MemoryClaim,
    input: ReconcileInput,
    statement: string,
    evidence: NonNullable<ReconcileResult['evidence']>,
    now: string,
  ): ReconcileResult {
    const { scopeId, repoRoot, dbPath } = this;
    const claimId = claim.id;
    const ids = evidence.required;
    const refs = this.observeRefs(ids);
    const history = this.store.readClaimReviews(scopeId, claimId);
    // A deterministic observation stamp, not a signature, credential or proof that
    // a person read the text. Bind both the prior claim and the proposed change.
    const stamp = (before: MemoryClaim, previous: string | null) =>
      'review-v1-' + sha256Hex(JSON.stringify([repoRoot, dbPath, scopeId, before, previous, statement, refs]));
    const reviewId = stamp(claim, history.at(-1)?.reviewId ?? null);
    if (input.mode === 'review') {
      return {
        ok: true, mode: 'review', claimId, reviewId, evidence, status: claim.status,
        nextActions: [
          readAction(claimId, ids),
          {
            action: 'verify_statement',
            message: 'Verify the proposed statement against every required source. Repeat both statement and sources with refresh and this reviewId. Explain any changes to the evidence set.',
          },
        ],
      };
    }
    const supplied = requireText(input.reviewId, 'reviewId', 100);
    const reason = input.reason === undefined ? null : requireText(input.reason, 'reason', 1_000);
    const commandId = input.commandId === undefined ? this.newId('cmd') : requireText(input.commandId, 'commandId');
    const prior = history.findIndex(r => r.commandId === commandId);
    const conflict = (): never => {
      throw new KairosWorkspaceError('REVIEW_CHANGED',
        'The review no longer matches the claim, proposed change or sources. Start a new review.', { claimId });
    };
    if (prior >= 0) {
      const saved = history[prior]!;
      if (prior !== history.length - 1 || saved.reason !== reason || saved.reviewId !== supplied ||
          stamp(saved.before, history[prior - 1]?.reviewId ?? null) !== supplied ||
          JSON.stringify(saved.after) !== JSON.stringify(claim)) conflict();
      const decision = this.explain(claimId);
      return {
        ok: true, mode: 'refresh', claimId, reviewId: supplied, reviewBound: true, replayed: true, refreshed: false,
        confirmed: claim.status === 'confirmed', status: claim.status,
        eligible: decision.eligible, blockers: decision.blockers, nextActions: decision.nextActions,
      };
    }
    if (reviewId !== supplied) conflict();
    if ((evidence.added.length || evidence.removed.length) && !reason) {
      throw new KairosWorkspaceError('REASON_REQUIRED', 'Explain the change to the evidence set.', { evidence });
    }

    // Tracking may update the current projection. Historical refs only move in
    // the verified transaction, and a partial update cannot confirm the claim.
    const tracked = this.resolveTrackedSources(ids, now);
    if (tracked.some((s, i) => !s || s.sourceVersion !== refs[i]!.sourceVersion ||
        s.sourceDigest !== refs[i]!.sourceDigest)) conflict();
    const bundle = claimBundleForSources(refs);
    const changed = claim.statement !== statement || claim.invalidatedAt != null ||
      claim.sourceDigest !== bundle.sourceDigest || JSON.stringify(claim.sources) !== JSON.stringify(refs);
    const commands: MemoryCommand[] = [];
    if (changed) {
      commands.push({
        kind: 'edit', scopeId, claimId, commandId: commandId + ':edit', now,
        statement, sources: refs, sourceDigest: bundle.sourceDigest,
        sourceVersion: bundle.sourceVersion === claim.sourceVersion
          ? bundle.sourceVersion + '+review-' + reviewId.slice(-16) : bundle.sourceVersion,
      });
    }
    const reviewedAt = changed ? this.laterThan(now) : this.now();
    if (changed || claim.status !== 'confirmed') {
      commands.push({ kind: 'confirm', scopeId, claimId, commandId: commandId + ':confirm', now: reviewedAt });
    }
    try {
      this.store.commitClaimReview({ before: claim, commandId, reviewId, reason, reviewedAt,
        previousReviewId: history.at(-1)?.reviewId ?? null }, commands,
        () => JSON.stringify(this.observeRefs(ids)) === JSON.stringify(refs));
    } catch (error) {
      if (error instanceof MemoryPersistenceError) {
        throw new KairosWorkspaceError(error.code, 'Review did not commit. Check the claim and begin a new review.', { claimId });
      }
      if (error instanceof KairosWorkspaceError) throw error;
      throw new KairosWorkspaceError('REVIEW_NOT_COMMITTED', 'Review failed. No claim revision was committed.', { claimId });
    }
    this.adapter.invalidateLexicalIndex?.(scopeId);
    this.emit({ type: 'review-committed', scopeId, claimId, edited: changed, commandCount: commands.length });
    return {
      ok: true, mode: 'refresh', claimId, reviewId, reviewBound: true, replayed: false,
      refreshed: changed, confirmed: true, status: 'confirmed', eligible: true, blockers: [],
      nextActions: [{ action: 'recall', message: 'Run memory_recall with synchronization to retrieve the reviewed claim.' }],
    };
  }

  private async refreshClaim(claimId: string, input: ReconcileInput, now: string): Promise<ReconcileResult> {
    const beforeSnapshot = this.store.readLocalSnapshot(this.scopeId, [claimId]);
    const claim = beforeSnapshot.claims.find((row) => row.id === claimId);
    if (!claim) {
      throw new KairosWorkspaceError(
        'CLAIM_NOT_FOUND',
        `Claim "${claimId}" is not available in scope "${this.scopeId}"`,
        { claimId },
        [{ action: 'no_action', claimId, message: 'The claim does not exist, was deleted, or belongs to another scope.' }],
      );
    }
    if (!['candidate', 'confirmed', 'needs_review'].includes(claim.status)) {
      throw new KairosWorkspaceError(
        'CLAIM_NOT_REFRESHABLE',
        `Claim "${claimId}" has status "${claim.status}" and cannot be refreshed`,
        { claimId, status: claim.status },
        actionsForBlockers(claimId, claim.status, [{ code: 'claim-not-confirmed' }]),
      );
    }

    const updatedStatement = input.statement !== undefined
      ? requireText(input.statement, 'statement')
      : claim.statement;
    const statementChanged = updatedStatement !== claim.statement;
    if (input.sources !== undefined && (!Array.isArray(input.sources) || !input.sources.length)) {
      throw new KairosWorkspaceError('INVALID_ARGUMENT', 'Explicit sources must be a non-empty array');
    }
    const oldIds = claim.sources.map(ref => ref.sourceId);
    const sourceIds = input.sources === undefined ? oldIds :
      Array.from(input.sources, value => requireText(value, 'sources[]', 2_000));
    if (new Set(sourceIds).size !== sourceIds.length || sourceIds.some(id => !tryParseSourceId(id))) {
      throw new KairosWorkspaceError('INVALID_ARGUMENT', 'Review sources must be unique, valid source URIs');
    }
    if (!sourceIds.length) {
      throw new KairosWorkspaceError('SOURCE_UNAVAILABLE', `Claim "${claimId}" has no source refs to refresh`, { claimId });
    }

    const evidence = {
      required: sourceIds,
      added: sourceIds.filter(id => !oldIds.includes(id)),
      removed: oldIds.filter(id => !sourceIds.includes(id)),
    };
    if (input.mode === 'review' || input.reviewId !== undefined) {
      if (input.statement === undefined) {
        throw new KairosWorkspaceError('STATEMENT_REQUIRED', 'Restate the fact being reviewed explicitly.');
      }
      return this.reviewClaim(claim, input, updatedStatement, evidence, now);
    }
    if (this.requireReview || evidence.removed.length || evidence.added.length || input.reason !== undefined) {
      throw new KairosWorkspaceError('REVIEW_REQUIRED', 'Use review first, then refresh with reviewId and statement.', { evidence });
    }
    const tracked = this.resolveTrackedSources(sourceIds, now);
    const missing = sourceIds.filter((_, index) => tracked[index] === null);
    if (missing.length) {
      // Refresh current-source invalidations so the failure is explicit in the DB.
      this.sync();
      throw new KairosWorkspaceError(
        'SOURCE_UNAVAILABLE',
        `Cannot refresh claim "${claimId}": source not found or no longer resolvable: ${missing.join(', ')}. Restore the file/symbol (or record a new memory from replacement sources).`,
        { claimId, sourceIds: missing },
        missing.map((sourceId) => ({
          action: 'restore_or_rewrite',
          claimId,
          sourceIds: [sourceId],
          files: filesFromSourceIds([sourceId]),
          message: `Source "${sourceId}" no longer resolves. Re-read the current code; if the fact changed, record a new memory. If the fact is obsolete, retire this claim with memory_reconcile mode="archive" or "delete".`,
        })),
      );
    }

    const freshRefs: HistoricalSourceRef[] = tracked.map((source) => ({
      sourceId: source!.sourceId,
      sourceVersion: source!.sourceVersion,
      sourceDigest: source!.sourceDigest,
    }));
    const bundle = claimBundleForSources(freshRefs);
    // Claim.sourceVersion may legitimately carry a deterministic statement/variant
    // suffix after a statement-only edit; source freshness is determined by the
    // historical refs array (id/version/digest) and the claim-level digest.
    const refsChanged = JSON.stringify(freshRefs) !== JSON.stringify(claim.sources)
      || claim.sourceDigest !== bundle.sourceDigest;
    // A claim marked invalidatedAt by `reconcile apply` whose source was later
    // rolled back to the original version still needs an edit: it is the edit
    // command that clears invalidatedAt before confirm can pass the live gate.
    const needsEdit = refsChanged || statementChanged || claim.invalidatedAt != null;
    const baseCommandId = typeof input.commandId === 'string' && input.commandId.trim()
      ? input.commandId.trim()
      : this.newId('cmd');

    let refreshed = false;
    let confirmed = false;
    let currentNow = now;

    if (needsEdit) {
      if (claim.status === 'confirmed' || claim.status === 'needs_review' || claim.status === 'candidate') {
        const editVersion = bundle.sourceVersion === claim.sourceVersion
          ? `${bundle.sourceVersion}+refresh-${sha256Hex(JSON.stringify({ refs: freshRefs, statement: updatedStatement })).slice(0, 8)}`
          : bundle.sourceVersion;
        try {
          await this.adapter.execute({
            kind: 'edit',
            scopeId: this.scopeId,
            now: currentNow,
            // Deterministic derived ids make caller-supplied commandId retries safe:
            // after a successful edit, a retry sees fresh refs/statement and skips to confirm.
            commandId: `${baseCommandId}:edit`,
            claimId,
            statement: updatedStatement,
            sourceVersion: editVersion,
            sourceDigest: bundle.sourceDigest,
            sources: freshRefs,
          });
        } catch (error) {
          throw wrapCommandError(error, 'memory_reconcile refresh edit failed');
        }
        refreshed = true;
        currentNow = this.laterThan(currentNow);
      }
    }

    if (refreshed || claim.status === 'candidate' || claim.status === 'needs_review') {
      try {
        await this.adapter.execute({
          kind: 'confirm',
          scopeId: this.scopeId,
          now: currentNow,
          commandId: `${baseCommandId}:confirm`,
          claimId,
        });
      } catch (error) {
        const wrapped = wrapCommandError(error, 'memory_reconcile refresh confirm failed');
        throw new KairosWorkspaceError(wrapped.code, wrapped.message, {
          ...wrapped.details,
          claimId,
          stage: 'confirm',
          note: 'Source refs may have been refreshed into needs_review, but live eligibility still blocks confirmation.',
        }, actionsForBlockers(claimId, 'needs_review', [{ code: 'claim-not-confirmed' }]));
      }
      confirmed = true;
    }

    const afterSnapshot = this.store.readLocalSnapshot(this.scopeId, [claimId]);
    const updated = afterSnapshot.claims.find((row) => row.id === claimId);
    const decision = explainMemoryEligibility(afterSnapshot, {
      scopeId: this.scopeId,
      now: this.laterThan(currentNow),
      claimId,
    });
    const nextActions = decision.eligible
      ? [{ action: 'recall', message: 'Claim is confirmed and live-eligible again. Use memory_recall to retrieve it.' }]
      : actionsForBlockers(claimId, updated?.status ?? null, decision.blockers);
    return {
      ok: true,
      mode: 'refresh',
      reviewBound: false,
      claimId,
      refreshed,
      confirmed,
      status: updated?.status ?? claim.status,
      statement: updated?.statement ?? updatedStatement,
      eligible: decision.eligible,
      blockers: decision.blockers,
      sources: freshRefs,
      nextActions: this.guidance(nextActions),
    };
  }

  /** Explain the stored projection without disclosing payloads or asserting a workspace read. */
  explain(claimIdInput: string): ExplainResult {
    this.assertWorkspace();
    const claimId = requireText(claimIdInput, 'claimId');
    const now = this.now();
    const snapshot = this.store.readLocalSnapshot(this.scopeId, [claimId]);
    const claim = snapshot.claims.find((row) => row.id === claimId);
    const decision = explainMemoryEligibility(snapshot, { scopeId: this.scopeId, now, claimId });
    return {
      ok: true,
      observation: this.observation(now),
      claimId,
      status: claim?.status ?? null,
      eligible: decision.eligible,
      blockers: decision.blockers,
      nextActions: decision.eligible
        ? [syncBeforeUse()]
        : this.guidance(actionsForBlockers(claimId, claim?.status ?? null, decision.blockers)),
    };
  }

  /** Health overview for the active scope. */
  status(): StatusResult {
    this.assertWorkspace();
    const now = this.now();
    const snapshot = this.store.readLocalSnapshot(this.scopeId);
    const counts: StatusCounts = {
      total: 0,
      confirmed: 0,
      candidate: 0,
      needs_review: 0,
      drifted: 0,
      superseded: 0,
      archived: 0,
    };
    const driftCandidates = snapshot.claims.filter((claim) =>
      claim.status === 'candidate' || claim.status === 'confirmed' || claim.status === 'needs_review');
    const driftDecisions = explainMemoryEligibilityBatch(snapshot, {
      scopeId: this.scopeId,
      now,
      claimIds: driftCandidates.map((claim) => claim.id),
    });
    for (const claim of snapshot.claims) {
      counts.total += 1;
      if (claim.status === 'confirmed') counts.confirmed += 1;
      else if (claim.status === 'candidate') counts.candidate += 1;
      else if (claim.status === 'needs_review') counts.needs_review += 1;
      else if (claim.status === 'superseded') counts.superseded += 1;
      else if (claim.status === 'archived') counts.archived += 1;
    }
    for (const claim of driftCandidates) {
      const decision = driftDecisions.get(claim.id);
      if (decision && !decision.eligible && decision.blockers.some(isDriftBlocker)) counts.drifted += 1;
    }
    const lastSyncAt = this.store.getMeta(this.scopeId, 'last_sync_at')?.value ?? null;
    let lastSync: (SyncSummary & { at?: string }) | null = null;
    const rawSummary = this.store.getMeta(this.scopeId, 'last_sync_summary')?.value;
    if (rawSummary) {
      try {
        const parsed: unknown = JSON.parse(rawSummary);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          const historical = parsed as SyncSummary & { at?: string };
          const visible = new Set(snapshot.claims.map(claim => claim.id));
          lastSync = {
            ...historical,
            driftedClaimIds: Array.isArray(historical.driftedClaimIds)
              ? historical.driftedClaimIds.filter(id => visible.has(id)) : [],
          };
        }
      } catch {
        lastSync = null;
      }
    }
    const nextActions: AgentNextAction[] = [];
    if (counts.drifted > 0) {
      nextActions.push({
        action: 'refresh_drifted',
        tool: 'memory_reconcile',
        arguments: { mode: 'preview' },
        message: 'Drifted claims exist. Re-read their sources, then use memory_reconcile (preview/apply/refresh).',
      });
    }
    if (counts.candidate + counts.needs_review > 0) {
      nextActions.push({
        action: 'review_pending',
        tool: 'memory_reconcile',
        arguments: { mode: 'preview' },
        message: 'Inspect pending claims and use review before confirming a verified statement.',
      });
    }
    return {
      ok: true,
      observation: this.observation(now),
      requireReview: this.requireReview,
      scopeId: this.scopeId,
      repoRoot: this.repoRoot,
      dbPath: this.dbPath,
      policy: this.defaultPolicy,
      counts,
      lastSyncAt,
      lastSync,
      nextActions: this.guidance(nextActions),
    };
  }

  /** Doctor: list every currently unavailable active claim with non-leaking blockers. */
  doctor(options: { sync?: boolean } = {}): DoctorReport {
    let syncSummary: SyncSummary | null = null;
    if (options.sync !== false) syncSummary = this.sync();
    else this.assertWorkspace();
    const now = this.now();
    const snapshot = this.store.readLocalSnapshot(this.scopeId);
    const issues: DoctorIssue[] = [];
    let driftedCount = 0;
    let pendingCount = 0;
    const relevant = snapshot.claims.filter((claim) =>
      claim.status === 'candidate' || claim.status === 'confirmed' || claim.status === 'needs_review');
    const decisions = explainMemoryEligibilityBatch(snapshot, {
      scopeId: this.scopeId,
      now,
      claimIds: relevant.map((claim) => claim.id),
    });
    for (const claim of relevant) {
      const decision = decisions.get(claim.id);
      if (!decision || decision.eligible) continue;
      const drifted = decision.blockers.some(isDriftBlocker);
      const pending = claim.status === 'candidate' || (claim.status === 'needs_review' && !drifted);
      if (drifted) driftedCount += 1;
      if (pending) pendingCount += 1;
      issues.push({
        claimId: claim.id,
        status: claim.status,
        kind: drifted ? 'drifted' : pending ? 'pending' : 'blocked',
        blockers: decision.blockers,
        nextActions: this.guidance(actionsForBlockers(claim.id, claim.status, decision.blockers)),
      });
    }
    this.emit({
      type: 'doctor',
      scopeId: this.scopeId,
      issueCount: issues.length,
      driftedCount,
      pendingCount,
    });
    return {
      ok: issues.length === 0,
      observation: this.observation(now, !!syncSummary),
      scopeId: this.scopeId,
      checkedAt: now,
      syncSummary,
      issues,
      driftedCount,
      pendingCount,
    };
  }

  /** Full local inspection (CLI only); revision history is explicitly opt-in. */
  inspect(claimIdInput: string, options: { history?: boolean } = {}): InspectResult {
    this.assertWorkspace();
    const claimId = requireText(claimIdInput, 'claimId');
    const now = this.now();
    const snapshot = this.store.readLocalSnapshot(this.scopeId, [claimId]);
    const claim = snapshot.claims.find((row) => row.id === claimId);
    if (!claim) {
      return {
        found: false,
        observation: this.observation(now),
        scopeId: this.scopeId,
        claimId,
        nextActions: actionsForBlockers(claimId, null, [{ code: 'claim-unavailable' }]),
      };
    }
    const eligibility = explainMemoryEligibility(snapshot, { scopeId: this.scopeId, now, claimId });
    return {
      found: true,
      observation: this.observation(now),
      ...(options.history ? { reviews: this.store.readClaimReviews(this.scopeId, claimId) } : {}),
      scopeId: this.scopeId,
      claimId,
      claim: {
        ...claim,
        sources: claim.sources.map((ref) => ({ ...ref })),
        transitions: (claim.transitions ?? []).map((transition) => ({ ...transition })),
      },
      eligibility,
      nextActions: eligibility.eligible
        ? [syncBeforeUse()]
        : this.guidance(actionsForBlockers(claimId, claim.status, eligibility.blockers)),
    };
  }
}

/** Convenience factory mirroring createWorkspaceMemory with sync metadata + tracing. */
export function createWorkspaceMemoryService(options: WorkspaceMemoryServiceOptions): WorkspaceMemoryService {
  return new WorkspaceMemoryService(options);
}

import { DatabaseSync } from 'node:sqlite';
import { evaluateCandidateClaims } from '../core/memoryCore.js';
import { MemoryPersistenceError } from '../core/persistenceAdapter.js';
import { canonicalTables } from '../core/lifecycle.js';
import { isNonEmptyText as text, validDigest } from '../core/provenance.js';
import { ftsQueryExpression, ftsTokensForText } from './tokenizer.js';
import type {
  ClaimStatus,
  ClaimTransition,
  GateMode,
  HistoricalSourceRef,
  MemoryClaim,
  MemoryCommandReceipt,
  MemorySearchHit,
  MemorySearchResult,
  MemorySnapshotLike,
  MemorySource,
  PersistMemoryCommandRequest,
  ProtocolFlags,
  RawClaimRow,
  RawLifecycleReceipt,
  RawScopeProjection,
  RawScopeRow,
  RawSourceRow,
  ReceiptTarget,
  RetrievalCandidate,
  SourceDigest,
  TraceSink,
  TrashMemoryRequest,
} from '../core/types.js';

export interface SqliteMemoryStoreOptions {
  path?: string;
}

export interface ReceiptTargetPresence {
  scopes: string[];
  claims: string[];
  sources: string[];
}

export interface CandidateLoadResult {
  scopeId: string;
  scope: RawScopeRow | null;
  claims: RawClaimRow[];
  sources: RawSourceRow[];
  receipts: RawLifecycleReceipt[];
  /**
   * Existence proof for sibling targets referenced by loaded receipts but not
   * loaded as candidate claims/sources. Used only to validate multi-target
   * receipts without expanding the candidate projection.
   */
  receiptTargets?: ReceiptTargetPresence;
}

export interface LocalGateRequest {
  now: string;
  query: string;
  limit?: number;
  gateMode?: GateMode;
  onTrace?: TraceSink;
}

export interface SqliteSearchRequest extends LocalGateRequest {
  scopeId: string;
  flags?: ProtocolFlags;
}

export interface SourceSyncEntry {
  id: string;
  content: string;
  sourceVersion: string;
  sourceDigest: SourceDigest;
  validFrom?: string | null;
  validUntil?: string | null;
  invalidatedAt?: string | null;
}

export interface SourceSyncResult {
  upserted: number;
  invalidated: number;
}

export interface WorkspaceMetaEntry {
  key: string;
  value: string;
  updatedAt: string;
}

interface ReceiptRow {
  id: string;
  status: string;
  targets: ReceiptTarget[] | null;
}

interface ClaimFtsSourceRow {
  row_id: number;
  id: string;
  statement: string;
  source_refs_json: unknown;
}

const MIGRATIONS: ReadonlyArray<{ version: number; name: string; up: string }> = [
  {
    version: 1,
    name: 'v2_canonical_tables_and_fts5',
    up: `
      CREATE TABLE scopes (
        id TEXT PRIMARY KEY,
        state TEXT NOT NULL
      );

      CREATE TABLE sources (
        scope_id TEXT NOT NULL,
        id TEXT NOT NULL,
        content TEXT NOT NULL,
        source_version TEXT NOT NULL,
        source_digest TEXT,
        valid_from TEXT,
        valid_until TEXT,
        invalidated_at TEXT,
        PRIMARY KEY (scope_id, id),
        FOREIGN KEY (scope_id) REFERENCES scopes(id) ON DELETE CASCADE
      );

      CREATE TABLE claims (
        row_id INTEGER PRIMARY KEY AUTOINCREMENT,
        scope_id TEXT NOT NULL,
        id TEXT NOT NULL,
        statement TEXT NOT NULL,
        status TEXT NOT NULL,
        source_version TEXT NOT NULL,
        source_digest TEXT,
        source_refs_json TEXT NOT NULL,
        valid_from TEXT,
        valid_until TEXT,
        invalidated_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE (scope_id, id),
        FOREIGN KEY (scope_id) REFERENCES scopes(id) ON DELETE CASCADE
      );

      CREATE INDEX idx_claims_scope_status ON claims (scope_id, status);

      CREATE TABLE commands (
        scope_id TEXT NOT NULL,
        id TEXT NOT NULL,
        result TEXT NOT NULL,
        PRIMARY KEY (scope_id, id)
      );

      CREATE TABLE receipts (
        scope_id TEXT NOT NULL,
        id TEXT NOT NULL,
        status TEXT NOT NULL,
        targets_json TEXT NOT NULL,
        PRIMARY KEY (scope_id, id)
      );

      CREATE VIRTUAL TABLE claims_fts USING fts5(
        scope_id UNINDEXED,
        claim_id UNINDEXED,
        tokens,
        tokenize = 'unicode61'
      );
    `,
  },
  {
    version: 2,
    name: 'canonical_revision_triggers_for_derived_fts',
    up: `
      CREATE TABLE search_index_state (
        scope_id TEXT PRIMARY KEY,
        canonical_rev INTEGER NOT NULL DEFAULT 0,
        indexed_rev INTEGER NOT NULL DEFAULT 0,
        FOREIGN KEY (scope_id) REFERENCES scopes(id) ON DELETE CASCADE
      );

      INSERT INTO search_index_state (scope_id, canonical_rev, indexed_rev)
        SELECT id, 0, 0 FROM scopes;

      CREATE TRIGGER scopes_ai AFTER INSERT ON scopes BEGIN
        INSERT OR IGNORE INTO search_index_state (scope_id, canonical_rev, indexed_rev)
          VALUES (NEW.id, 0, 0);
      END;
      CREATE TRIGGER scopes_ad AFTER DELETE ON scopes BEGIN
        DELETE FROM search_index_state WHERE scope_id = OLD.id;
      END;

      CREATE TRIGGER claims_ai AFTER INSERT ON claims BEGIN
        UPDATE search_index_state SET canonical_rev = canonical_rev + 1 WHERE scope_id = NEW.scope_id;
      END;
      CREATE TRIGGER claims_au AFTER UPDATE ON claims BEGIN
        UPDATE search_index_state SET canonical_rev = canonical_rev + 1
          WHERE scope_id IN (OLD.scope_id, NEW.scope_id);
      END;
      CREATE TRIGGER claims_ad AFTER DELETE ON claims BEGIN
        UPDATE search_index_state SET canonical_rev = canonical_rev + 1 WHERE scope_id = OLD.scope_id;
      END;

      CREATE TRIGGER sources_ai AFTER INSERT ON sources BEGIN
        UPDATE search_index_state SET canonical_rev = canonical_rev + 1 WHERE scope_id = NEW.scope_id;
      END;
      CREATE TRIGGER sources_au AFTER UPDATE ON sources BEGIN
        UPDATE search_index_state SET canonical_rev = canonical_rev + 1
          WHERE scope_id IN (OLD.scope_id, NEW.scope_id);
      END;
      CREATE TRIGGER sources_ad AFTER DELETE ON sources BEGIN
        UPDATE search_index_state SET canonical_rev = canonical_rev + 1 WHERE scope_id = OLD.scope_id;
      END;
    `,
  },
  {
    version: 3,
    name: 'claim_transitions_and_workspace_meta',
    up: `
      ALTER TABLE claims ADD COLUMN transitions_json TEXT NOT NULL DEFAULT '[]';

      CREATE TABLE workspace_meta (
        scope_id TEXT NOT NULL,
        key TEXT NOT NULL,
        value TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (scope_id, key),
        FOREIGN KEY (scope_id) REFERENCES scopes(id) ON DELETE CASCADE
      );
    `,
  },
];

function parseTransitions(value: unknown): ClaimTransition[] {
  if (typeof value !== 'string' || !value) return [];
  try {
    const parsed: unknown = JSON.parse(value);
    if (!Array.isArray(parsed)) return [];
    const transitions: ClaimTransition[] = [];
    for (const item of parsed) {
      if (item === null || typeof item !== 'object' || Array.isArray(item)) continue;
      const from = (item as { from?: unknown }).from;
      const to = (item as { to?: unknown }).to;
      const at = (item as { at?: unknown }).at;
      if (typeof from === 'string' && typeof to === 'string' && typeof at === 'string') {
        transitions.push({ from: from as ClaimStatus, to: to as ClaimStatus, at });
      }
    }
    return transitions;
  } catch {
    return [];
  }
}

const liveReceiptStatus = (status: string): boolean => status === 'deleting' || status === 'trashed';

function parseTargets(value: unknown): ReceiptTarget[] | null {
  if (typeof value !== 'string') return null;
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? parsed as ReceiptTarget[] : null;
  } catch {
    return null;
  }
}

function parseRefsLoose(value: unknown): unknown[] {
  if (typeof value !== 'string') return [];
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function referencedSourceIds(value: unknown): string[] {
  const ids = new Set<string>();
  for (const ref of parseRefsLoose(value)) {
    if (ref !== null && typeof ref === 'object' && !Array.isArray(ref)) {
      const sourceId = (ref as { sourceId?: unknown }).sourceId;
      if (text(sourceId)) ids.add(sourceId);
    }
  }
  return [...ids];
}

function toHistoricalRefs(value: unknown): HistoricalSourceRef[] {
  const refs = parseRefsLoose(value);
  return refs as HistoricalSourceRef[];
}

function invalidProjection(): never {
  throw new MemoryPersistenceError('CANONICAL_PROJECTION_INVALID');
}

function chunked<T>(values: readonly T[], size = 400): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < values.length; i += size) chunks.push(values.slice(i, i + size));
  return chunks;
}

/**
 * Production-grade local storage engine built on Node's built-in SQLite
 * (`DatabaseSync`) and built-in FTS5. It implements the M1 `StoragePort`
 * contract and adds candidate-local batch loading/gating plus BM25 FTS search.
 */
export class SqliteMemoryStore {
  readonly db: DatabaseSync;
  readonly path: string;

  constructor(source: string | SqliteMemoryStoreOptions = ':memory:') {
    this.path = typeof source === 'string' ? source : (source.path ?? ':memory:');
    this.db = new DatabaseSync(this.path);
    this.db.exec('PRAGMA journal_mode = WAL');
    this.db.exec('PRAGMA foreign_keys = ON');
    this.db.exec('PRAGMA busy_timeout = 5000');
    this.db.exec('PRAGMA cache_size = -32000');
    this.applyMigrations();
  }

  close(): void {
    this.db.close();
  }

  getSchemaVersion(): number {
    const row = this.db.prepare('SELECT MAX(version) AS version FROM schema_migrations').get() as
      | { version?: unknown }
      | undefined;
    return typeof row?.version === 'number' ? row.version : 0;
  }

  private applyMigrations(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        applied_at TEXT NOT NULL
      )
    `);
    // Re-check each version inside the write transaction: two processes opening
    // the same new database concurrently must not both apply the same migration.
    for (const migration of MIGRATIONS) {
      this.withTransaction(() => {
        const applied = this.db.prepare('SELECT 1 AS present FROM schema_migrations WHERE version = ?')
          .get(migration.version) as { present?: unknown } | undefined;
        if (applied) return;
        this.db.exec(migration.up);
        this.db.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)')
          .run(migration.version, migration.name, new Date().toISOString());
      });
    }
  }

  private withTransaction<T>(operation: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = operation();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // The original failure is more useful than a rollback failure.
      }
      throw error;
    }
  }

  /* -------------------------------------------------------------------------
   * StoragePort implementation
   * ----------------------------------------------------------------------- */

  readMemoryScope({ scopeId }: { scopeId: string }): RawScopeProjection {
    const scopeRow = this.db.prepare('SELECT id, state FROM scopes WHERE id = ?').get(scopeId) as
      | RawScopeRow
      | undefined;
    const sources = this.db.prepare(`
      SELECT id, scope_id, content, source_version, source_digest,
             valid_from, valid_until, invalidated_at
      FROM sources WHERE scope_id = ? ORDER BY id
    `).all(scopeId) as unknown as RawSourceRow[];
    const claims = this.db.prepare(`
      SELECT id, scope_id, statement, status, source_version, source_digest,
             source_refs_json, valid_from, valid_until, invalidated_at,
             created_at, updated_at, transitions_json
      FROM claims WHERE scope_id = ? ORDER BY id
    `).all(scopeId) as unknown as RawClaimRow[];
    const receipts: RawLifecycleReceipt[] = this.receiptRows(scopeId).map((row) => ({
      id: row.id,
      scopeId,
      status: row.status,
      targets: row.targets ?? [],
    }));
    return { scope: scopeRow ?? null, sources, claims, receipts };
  }

  lookupMemoryCommand({ scopeId, commandId }: { scopeId: string; commandId: string }): MemoryCommandReceipt | undefined {
    const row = this.db.prepare('SELECT result FROM commands WHERE scope_id = ? AND id = ?').get(scopeId, commandId) as
      | { result?: unknown }
      | undefined;
    if (!row || typeof row.result !== 'string') return undefined;
    return JSON.parse(row.result) as MemoryCommandReceipt;
  }

  // A hidden row is absent from the adapter's pre-write snapshot. Do not let an
  // upsert replace it, recreate a purged target or add a second active deletion.
  // Check again inside the write transaction, after the command-id retry check.
  private assertWritableTargets(scopeId: string, claimIds: string[], sourceIds: string[]): void {
    const receipts = this.receiptRows(scopeId);
    if (!receipts.length) return;
    const claims = new Set(claimIds);
    const sources = new Set(sourceIds);
    for (const receipt of receipts) {
      if (receipt.status === 'restored') continue;
      if (!liveReceiptStatus(receipt.status) && receipt.status !== 'purged') invalidProjection();
      if (!receipt.targets?.length) invalidProjection();
      for (const target of receipt.targets) {
        if (!target || !canonicalTables.includes(target.table) || !text(target.id)) invalidProjection();
        if (target.table === 'scopes') {
          if (target.id !== scopeId) invalidProjection();
          throw new MemoryPersistenceError('SCOPE_HIDDEN');
        }
        if ((target.table === 'claims' ? claims : sources).has(target.id)) {
          throw new MemoryPersistenceError('COMMAND_NOT_APPLIED');
        }
      }
    }
  }

  persistMemoryCommand(request: PersistMemoryCommandRequest): MemoryCommandReceipt {
    const { commandId, scopeId, command, desiredClaims, desiredSources } = request;
    return this.withTransaction(() => {
      const existing = this.lookupMemoryCommand({ scopeId, commandId });
      if (existing !== undefined) return existing;
      this.assertWritableTargets(scopeId, desiredClaims.map(row => row.id), desiredSources.map(row => row.id));
      if (command.kind === 'propose_claim'
        && this.db.prepare('SELECT 1 FROM claims WHERE scope_id = ? AND id = ?').get(scopeId, command.claimId)) {
        throw new MemoryPersistenceError('COMMAND_NOT_APPLIED');
      }

      // If the derived index was already dirty before this write (for example
      // from an external SQLite mutation), incremental updates for this command
      // must not mark the whole scope fresh. Leave indexed_rev behind so the
      // next read triggers a full scope rebuild.
      const indexState = this.db.prepare(
        'SELECT canonical_rev, indexed_rev FROM search_index_state WHERE scope_id = ?',
      ).get(scopeId) as { canonical_rev?: unknown; indexed_rev?: unknown } | undefined;
      const wasFresh = indexState !== undefined
        && Number(indexState.canonical_rev) === Number(indexState.indexed_rev);

      const upsertSource = this.db.prepare(`
        INSERT INTO sources
          (scope_id, id, content, source_version, source_digest, valid_from, valid_until, invalidated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(scope_id, id) DO UPDATE SET
          content = excluded.content,
          source_version = excluded.source_version,
          source_digest = excluded.source_digest,
          valid_from = excluded.valid_from,
          valid_until = excluded.valid_until,
          invalidated_at = excluded.invalidated_at
      `);
      const changedSourceIds = new Set<string>();
      for (const source of desiredSources) {
        upsertSource.run(
          scopeId,
          source.id,
          source.content,
          source.sourceVersion,
          source.sourceDigest ?? null,
          source.validFrom ?? null,
          source.validUntil ?? null,
          source.invalidatedAt ?? null,
        );
        changedSourceIds.add(source.id);
      }

      const upsertClaim = this.db.prepare(`
        INSERT INTO claims
          (scope_id, id, statement, status, source_version, source_digest, source_refs_json,
           valid_from, valid_until, invalidated_at, transitions_json, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(scope_id, id) DO UPDATE SET
          statement = excluded.statement,
          status = excluded.status,
          source_version = excluded.source_version,
          source_digest = excluded.source_digest,
          source_refs_json = excluded.source_refs_json,
          valid_from = excluded.valid_from,
          valid_until = excluded.valid_until,
          invalidated_at = excluded.invalidated_at,
          transitions_json = excluded.transitions_json,
          updated_at = excluded.updated_at
      `);
      const selectClaimRowId = this.db.prepare('SELECT row_id FROM claims WHERE scope_id = ? AND id = ?');
      const updatedClaimIds = new Set<string>();
      for (const claim of desiredClaims) {
        upsertClaim.run(
          scopeId,
          claim.id,
          claim.statement,
          claim.status,
          claim.sourceVersion,
          claim.sourceDigest ?? null,
          JSON.stringify(claim.sources ?? []),
          claim.validFrom ?? null,
          claim.validUntil ?? null,
          claim.invalidatedAt ?? null,
          JSON.stringify(claim.transitions ?? []),
          claim.createdAt,
          claim.updatedAt,
        );
        const row = selectClaimRowId.get(scopeId, claim.id) as { row_id?: unknown } | undefined;
        if (typeof row?.row_id !== 'number') {
          throw new MemoryPersistenceError('CANONICAL_PROJECTION_INVALID');
        }
        const tokens = this.tokensForClaim(scopeId, claim.statement, claim.sources);
        this.replaceFtsRow(row.row_id, scopeId, claim.id, tokens);
        updatedClaimIds.add(claim.id);
      }

      // Source updates can change the searchable text of claims that reference
      // them, so refresh those derived FTS documents in the same transaction.
      if (changedSourceIds.size) {
        this.reindexClaimsReferencingSources(scopeId, changedSourceIds, updatedClaimIds);
      }

      const result: MemoryCommandReceipt = { command, status: 'persisted' };
      this.db.prepare('INSERT INTO commands (scope_id, id, result) VALUES (?, ?, ?)')
        .run(scopeId, commandId, JSON.stringify(result));
      if (wasFresh) {
        this.db.prepare('UPDATE search_index_state SET indexed_rev = canonical_rev WHERE scope_id = ?')
          .run(scopeId);
      }
      return result;
    });
  }

  trash(request: TrashMemoryRequest): MemoryCommandReceipt {
    const { commandId, scopeId, command, receiptId, claimId } = request;
    return this.withTransaction(() => {
      const existing = this.lookupMemoryCommand({ scopeId, commandId });
      if (existing !== undefined) return existing;
      this.assertWritableTargets(scopeId, [claimId], []);
      const targets: ReceiptTarget[] = [{ table: 'claims', id: claimId }];
      this.db.prepare('INSERT INTO receipts (scope_id, id, status, targets_json) VALUES (?, ?, ?, ?)')
        .run(scopeId, receiptId, 'trashed', JSON.stringify(targets));
      const result: MemoryCommandReceipt = { command, status: 'trashed' };
      this.db.prepare('INSERT INTO commands (scope_id, id, result) VALUES (?, ?, ?)')
        .run(scopeId, commandId, JSON.stringify(result));
      return result;
    });
  }


  /* -------------------------------------------------------------------------
   * Current-source sync support (code provenance / Git workspace syncer)
   * ----------------------------------------------------------------------- */

  ensureScope(scopeId: string, state = 'active'): void {
    this.assertWritableTargets(scopeId, [], []);
    this.insertScope(scopeId, state);
  }

  private insertScope(scopeId: string, state: string): void {
    this.db.prepare('INSERT OR IGNORE INTO scopes (id, state) VALUES (?, ?)').run(scopeId, state);
  }

  /** Persist a small per-scope metadata value (sync timestamps, etc.). */
  setMeta(scopeId: string, key: string, value: string, updatedAt: string): void {
    this.ensureScope(scopeId);
    this.db.prepare(`
      INSERT INTO workspace_meta (scope_id, key, value, updated_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(scope_id, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
    `).run(scopeId, key, value, updatedAt);
  }

  getMeta(scopeId: string, key: string): WorkspaceMetaEntry | null {
    const row = this.db.prepare(
      'SELECT key, value, updated_at FROM workspace_meta WHERE scope_id = ? AND key = ?',
    ).get(scopeId, key) as { key?: unknown; value?: unknown; updated_at?: unknown } | undefined;
    if (!row || typeof row.value !== 'string') return null;
    return {
      key: typeof row.key === 'string' ? row.key : key,
      value: row.value,
      updatedAt: typeof row.updated_at === 'string' ? row.updated_at : '',
    };
  }

  listMeta(scopeId: string): WorkspaceMetaEntry[] {
    const rows = this.db.prepare(
      'SELECT key, value, updated_at FROM workspace_meta WHERE scope_id = ? ORDER BY key',
    ).all(scopeId) as Array<{ key?: unknown; value?: unknown; updated_at?: unknown }>;
    return rows.map((row) => ({
      key: String(row.key ?? ''),
      value: String(row.value ?? ''),
      updatedAt: String(row.updated_at ?? ''),
    }));
  }

  /**
   * Apply current-source state updates atomically. Only `sources` rows change;
   * claims' historical source refs are never touched. Canonical revision
   * triggers mark the derived FTS index stale so the next query refreshes it.
   */
  applySourceSync(
    scopeId: string,
    upserts: readonly SourceSyncEntry[],
    invalidateIds: readonly string[],
    now: string,
  ): SourceSyncResult {
    // Refuse to poison the canonical `sources` table with empty content: the
    // persistence adapter rejects such rows on read, which would make every
    // write path for this scope fail with CANONICAL_PROJECTION_INVALID.
    for (const entry of upserts) {
      if (
        !text(entry.id)
        || !text(entry.content)
        || !text(entry.sourceVersion)
        || !Object.hasOwn(entry, 'sourceDigest')
        || !validDigest(entry.sourceDigest)
      ) {
        throw new Error('Invalid source sync entry: id, content, sourceVersion and sourceDigest must be valid and content must be non-empty');
      }
    }
    return this.withTransaction(() => {
      this.assertWritableTargets(scopeId, [], [...upserts.map(row => row.id), ...invalidateIds]);
      this.insertScope(scopeId, 'active');
      const indexState = this.db.prepare(
        'SELECT canonical_rev, indexed_rev FROM search_index_state WHERE scope_id = ?',
      ).get(scopeId) as { canonical_rev?: unknown; indexed_rev?: unknown } | undefined;
      const wasFresh = indexState !== undefined
        && Number(indexState.canonical_rev) === Number(indexState.indexed_rev);
      const upsert = this.db.prepare(`
        INSERT INTO sources (scope_id, id, content, source_version, source_digest, valid_from, valid_until, invalidated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(scope_id, id) DO UPDATE SET
          content = excluded.content,
          source_version = excluded.source_version,
          source_digest = excluded.source_digest,
          valid_from = excluded.valid_from,
          valid_until = excluded.valid_until,
          invalidated_at = excluded.invalidated_at
      `);
      const changedSourceIds = new Set<string>();
      let upserted = 0;
      for (const entry of upserts) {
        upsert.run(
          scopeId,
          entry.id,
          entry.content,
          entry.sourceVersion,
          entry.sourceDigest ?? null,
          entry.validFrom ?? null,
          entry.validUntil ?? null,
          entry.invalidatedAt ?? null,
        );
        upserted += 1;
        changedSourceIds.add(entry.id);
      }
      const invalidate = this.db.prepare(`
        UPDATE sources SET invalidated_at = ?
        WHERE scope_id = ? AND id = ? AND invalidated_at IS NULL
      `);
      let invalidated = 0;
      for (const id of new Set(invalidateIds)) {
        const result = invalidate.run(now, scopeId, id);
        if (Number(result.changes) > 0) invalidated += 1;
        changedSourceIds.add(id);
      }
      // Keep the derived FTS documents in sync incrementally instead of
      // rebuilding the whole scope at the next query. `persistMemoryCommand`
      // already uses the same helper.
      if (changedSourceIds.size) {
        this.reindexClaimsReferencingSources(scopeId, changedSourceIds, new Set());
      }
      if (wasFresh) {
        this.db.prepare('UPDATE search_index_state SET indexed_rev = canonical_rev WHERE scope_id = ?')
          .run(scopeId);
      }
      return { upserted, invalidated };
    });
  }

  /* -------------------------------------------------------------------------
   * Derived FTS5 index maintenance (non-authoritative)
   * ----------------------------------------------------------------------- */

  rebuildSearchIndex(scopeId?: string): void {
    this.withTransaction(() => {
      const deleteAll = this.db.prepare('DELETE FROM claims_fts WHERE scope_id = ?');
      const insertFts = this.db.prepare(
        'INSERT INTO claims_fts (rowid, scope_id, claim_id, tokens) VALUES (?, ?, ?, ?)',
      );
      const scopeIds = scopeId !== undefined
        ? [scopeId]
        : (this.db.prepare('SELECT id FROM scopes ORDER BY id').all() as Array<{ id: unknown }>)
          .map((row) => String(row.id));

      const selectSources = this.db.prepare('SELECT id, content FROM sources WHERE scope_id = ?');
      const selectClaims = this.db.prepare(
        'SELECT row_id, id, statement, source_refs_json FROM claims WHERE scope_id = ? ORDER BY row_id',
      );

      for (const currentScope of scopeIds) {
        deleteAll.run(currentScope);
        const sourceContents = new Map<string, string>();
        for (const row of selectSources.all(currentScope) as Array<{ id: unknown; content: unknown }>) {
          if (typeof row.id === 'string' && typeof row.content === 'string') {
            sourceContents.set(row.id, row.content);
          }
        }
        for (const row of selectClaims.all(currentScope) as unknown as Array<ClaimFtsSourceRow>) {
          const tokens = this.tokensForClaim(
            currentScope,
            typeof row.statement === 'string' ? row.statement : '',
            toHistoricalRefs(row.source_refs_json),
            sourceContents,
          );
          insertFts.run(row.row_id, currentScope, row.id, tokens);
        }
        this.db.prepare(`
          UPDATE search_index_state SET indexed_rev = canonical_rev WHERE scope_id = ?
        `).run(currentScope);
      }
    });
  }

  private ensureIndexFresh(scopeId: string): void {
    const state = this.db.prepare(
      'SELECT canonical_rev, indexed_rev FROM search_index_state WHERE scope_id = ?',
    ).get(scopeId) as { canonical_rev?: unknown; indexed_rev?: unknown } | undefined;
    if (!state) return;
    if (Number(state.canonical_rev) !== Number(state.indexed_rev)) {
      this.rebuildSearchIndex(scopeId);
    }
  }

  private replaceFtsRow(rowId: number, scopeId: string, claimId: string, tokens: string): void {
    this.db.prepare('DELETE FROM claims_fts WHERE rowid = ?').run(rowId);
    this.db.prepare('INSERT INTO claims_fts (rowid, scope_id, claim_id, tokens) VALUES (?, ?, ?, ?)')
      .run(rowId, scopeId, claimId, tokens);
  }

  private tokensForClaim(
    scopeId: string,
    statement: unknown,
    refs: unknown,
    sourceCache?: Map<string, string>,
  ): string {
    const parts: string[] = [];
    if (typeof statement === 'string' && statement.trim()) parts.push(statement);
    if (Array.isArray(refs)) {
      const selectSource = sourceCache ? undefined : this.db.prepare('SELECT content FROM sources WHERE scope_id = ? AND id = ?');
      for (const ref of refs) {
        if (ref === null || typeof ref !== 'object' || Array.isArray(ref)) continue;
        const sourceId = (ref as { sourceId?: unknown }).sourceId;
        if (!text(sourceId)) continue;
        if (sourceCache) {
          const content = sourceCache.get(sourceId);
          if (content) parts.push(content);
        } else {
          const row = selectSource!.get(scopeId, sourceId) as { content?: unknown } | undefined;
          if (typeof row?.content === 'string') parts.push(row.content);
        }
      }
    }
    return ftsTokensForText(parts.join('\n'));
  }

  private reindexClaimsReferencingSources(
    scopeId: string,
    changedSourceIds: ReadonlySet<string>,
    skipClaimIds: ReadonlySet<string>,
  ): void {
    const rows = this.db.prepare(
      'SELECT row_id, id, statement, source_refs_json FROM claims WHERE scope_id = ?',
    ).all(scopeId) as unknown as Array<{ row_id: number; id: string; statement: unknown; source_refs_json: unknown }>;
    for (const row of rows) {
      if (skipClaimIds.has(row.id)) continue;
      const refs = parseRefsLoose(row.source_refs_json);
      const affected = refs.some((ref) => {
        if (ref === null || typeof ref !== 'object' || Array.isArray(ref)) return false;
        const sourceId = (ref as { sourceId?: unknown }).sourceId;
        return typeof sourceId === 'string' && changedSourceIds.has(sourceId);
      });
      if (!affected) continue;
      const tokens = this.tokensForClaim(scopeId, row.statement, refs);
      this.replaceFtsRow(row.row_id, scopeId, row.id, tokens);
    }
  }

  /**
   * BM25-ranked FTS5 candidate retrieval. Non-authoritative: callers must pass
   * candidates through the live gate before returning them.
   */
  searchFtsCandidates(scopeId: string, query: string, limit = 10): RetrievalCandidate[] {
    const expression = ftsQueryExpression(query);
    if (!expression) return [];
    this.ensureIndexFresh(scopeId);
    const effectiveLimit = Number.isInteger(limit) && limit > 0 ? limit : 10;
    const rows = this.db.prepare(`
      SELECT claim_id, bm25(claims_fts) AS rank
      FROM claims_fts
      WHERE claims_fts MATCH ? AND scope_id = ?
      ORDER BY rank ASC, claim_id ASC
      LIMIT ?
    `).all(expression, scopeId, effectiveLimit) as Array<{ claim_id?: unknown; rank?: unknown }>;
    const candidates: RetrievalCandidate[] = [];
    for (const row of rows) {
      if (typeof row.claim_id !== 'string') continue;
      const rank = typeof row.rank === 'number' ? row.rank : Number(row.rank);
      candidates.push({
        claimId: row.claim_id,
        score: Number.isFinite(rank) ? -rank : 0,
        method: 'fts5',
      });
    }
    return candidates;
  }

  /* -------------------------------------------------------------------------
   * Candidate-local batch loading and live gate evaluation
   * ----------------------------------------------------------------------- */

  private receiptRows(scopeId: string): ReceiptRow[] {
    const rows = this.db.prepare(
      'SELECT id, status, targets_json FROM receipts WHERE scope_id = ? ORDER BY id',
    ).all(scopeId) as Array<{ id?: unknown; status?: unknown; targets_json?: unknown }>;
    return rows.map((row) => ({
      id: String(row.id ?? ''),
      status: String(row.status ?? ''),
      targets: parseTargets(row.targets_json),
    }));
  }

  private selectClaimsByIds(scopeId: string, claimIds: readonly string[]): RawClaimRow[] {
    const rows: RawClaimRow[] = [];
    const statement = (placeholders: string): string => `
      SELECT id, scope_id, statement, status, source_version, source_digest,
             source_refs_json, valid_from, valid_until, invalidated_at,
             created_at, updated_at, transitions_json
      FROM claims WHERE scope_id = ? AND id IN (${placeholders})
    `;
    for (const ids of chunked(claimIds)) {
      const result = this.db.prepare(statement(ids.map(() => '?').join(', ')))
        .all(scopeId, ...ids) as unknown as RawClaimRow[];
      rows.push(...result);
    }
    return rows;
  }

  private selectSourcesByIds(scopeId: string, sourceIds: readonly string[]): RawSourceRow[] {
    const rows: RawSourceRow[] = [];
    const statement = (placeholders: string): string => `
      SELECT id, scope_id, content, source_version, source_digest,
             valid_from, valid_until, invalidated_at
      FROM sources WHERE scope_id = ? AND id IN (${placeholders})
    `;
    for (const ids of chunked(sourceIds)) {
      const result = this.db.prepare(statement(ids.map(() => '?').join(', ')))
        .all(scopeId, ...ids) as unknown as RawSourceRow[];
      rows.push(...result);
    }
    return rows;
  }

  private selectExistingClaimIds(scopeId: string, ids: readonly string[]): string[] {
    const existing: string[] = [];
    for (const chunk of chunked(ids)) {
      const rows = this.db.prepare(
        `SELECT id FROM claims WHERE scope_id = ? AND id IN (${chunk.map(() => '?').join(', ')})`,
      ).all(scopeId, ...chunk) as Array<{ id?: unknown }>;
      for (const row of rows) if (typeof row.id === 'string') existing.push(row.id);
    }
    return existing;
  }

  private selectExistingSourceIds(scopeId: string, ids: readonly string[]): string[] {
    const existing: string[] = [];
    for (const chunk of chunked(ids)) {
      const rows = this.db.prepare(
        `SELECT id FROM sources WHERE scope_id = ? AND id IN (${chunk.map(() => '?').join(', ')})`,
      ).all(scopeId, ...chunk) as Array<{ id?: unknown }>;
      for (const row of rows) if (typeof row.id === 'string') existing.push(row.id);
    }
    return existing;
  }

  /**
   * Batch-load only the candidate claim rows, the sources they reference, the
   * receipts associated with those ids/scope, and scope metadata.
   */
  loadCandidateProjection(scopeId: string, claimIds: readonly string[]): CandidateLoadResult {
    const scopeRow = this.db.prepare('SELECT id, state FROM scopes WHERE id = ?').get(scopeId) as
      | RawScopeRow
      | undefined;
    const uniqueClaimIds = [...new Set(claimIds.filter((id): id is string => typeof id === 'string' && id.length > 0))];
    const claimRows = uniqueClaimIds.length ? this.selectClaimsByIds(scopeId, uniqueClaimIds) : [];
    const claimIdSet = new Set(claimRows.map((row) => row.id));
    const sourceIdSet = new Set<string>();
    for (const row of claimRows) {
      for (const sourceId of referencedSourceIds(row.source_refs_json)) sourceIdSet.add(sourceId);
    }
    const sourceIds = [...sourceIdSet];
    const sourceRows = sourceIds.length ? this.selectSourcesByIds(scopeId, sourceIds) : [];

    const receipts: RawLifecycleReceipt[] = [];
    for (const receipt of this.receiptRows(scopeId)) {
      if (receipt.targets === null) invalidProjection();
      const associated = receipt.targets.some((target) => {
        if (target === null || typeof target !== 'object') return false;
        if (target.table === 'scopes') return target.id === scopeId;
        if (target.table === 'claims') return claimIdSet.has(target.id);
        if (target.table === 'sources') return sourceIdSet.has(target.id);
        return false;
      });
      if (!associated) continue;
      receipts.push({
        id: receipt.id,
        scopeId,
        status: receipt.status,
        targets: receipt.targets,
      });
    }

    // Receipts may legally target several rows (for example one source and two
    // claims). Sibling targets that were not loaded as candidates still need an
    // existence check during local projection validation; query only their ids
    // rather than loading or evaluating them.
    const siblingClaimIds = new Set<string>();
    const siblingSourceIds = new Set<string>();
    const scopeTargets = new Set<string>();
    for (const receipt of receipts) {
      for (const target of receipt.targets) {
        if (target === null || typeof target !== 'object') continue;
        if (target.table === 'scopes') scopeTargets.add(target.id);
        else if (target.table === 'claims' && !claimIdSet.has(target.id)) siblingClaimIds.add(target.id);
        else if (target.table === 'sources' && !sourceIdSet.has(target.id)) siblingSourceIds.add(target.id);
      }
    }
    const receiptTargets: ReceiptTargetPresence = {
      scopes: scopeTargets.has(scopeId) ? [scopeId] : [],
      claims: siblingClaimIds.size
        ? this.selectExistingClaimIds(scopeId, [...siblingClaimIds])
        : [],
      sources: siblingSourceIds.size
        ? this.selectExistingSourceIds(scopeId, [...siblingSourceIds])
        : [],
    };

    return {
      scopeId,
      scope: scopeRow ?? null,
      claims: claimRows,
      sources: sourceRows,
      receipts,
      receiptTargets,
    };
  }

  /** Alias for `loadCandidateProjection`. */
  loadCandidates(scopeId: string, claimIds: readonly string[]): CandidateLoadResult {
    return this.loadCandidateProjection(scopeId, claimIds);
  }

  private localSnapshotFromProjection(loaded: CandidateLoadResult): MemorySnapshotLike {
    const { scopeId, scope, claims: claimRows, sources: sourceRows, receipts, receiptTargets } = loaded;
    if (!scope || scope.id !== scopeId) invalidProjection();

    const ids = new Set<string>();
    const activeTargets = new Set<string>();
    const hiddenClaims = new Set<string>();
    const hiddenSources = new Set<string>();
    let scopeHidden = false;

    const rowsByTable: Record<string, Array<{ id?: unknown }>> = {
      scopes: [scope],
      sources: sourceRows,
      claims: claimRows,
    };
    const extraPresence: Record<string, ReadonlySet<string>> = {
      scopes: new Set(receiptTargets?.scopes ?? []),
      sources: new Set(receiptTargets?.sources ?? []),
      claims: new Set(receiptTargets?.claims ?? []),
    };

    for (const receipt of receipts) {
      if (
        !text(receipt.id)
        || receipt.scopeId !== scopeId
        || !Array.isArray(receipt.targets)
        || !receipt.targets.length
        || !['deleting', 'trashed', 'restored', 'purged'].includes(receipt.status)
      ) {
        invalidProjection();
      }
      if (ids.has(receipt.id)) invalidProjection();
      ids.add(receipt.id);
      if (
        receipt.targets.some((target) => target === null || typeof target !== 'object'
          || !text(target.table) || !text(target.id))
      ) {
        invalidProjection();
      }
      const localTargets = new Set<string>();
      const live = liveReceiptStatus(receipt.status);
      for (const target of receipt.targets) {
        if (!canonicalTables.includes(target.table) || (target.table === 'scopes' && target.id !== scopeId)) {
          invalidProjection();
        }
        const key = JSON.stringify([target.table, target.id]);
        if (localTargets.has(key) || (live && activeTargets.has(key))) invalidProjection();
        localTargets.add(key);
        if (live) activeTargets.add(key);
        const rows = rowsByTable[target.table];
        const retained = (rows ? rows.some((row) => row.id === target.id) : false)
          || (extraPresence[target.table]?.has(target.id) ?? false);
        if ((receipt.status === 'purged' && retained) || (live && !retained)) invalidProjection();
        if (live && target.table === 'claims') hiddenClaims.add(target.id);
        if (live && target.table === 'sources') hiddenSources.add(target.id);
        if (live && target.table === 'scopes') scopeHidden = true;
      }
    }

    if (scope.state !== 'active' || scopeHidden) {
      throw new MemoryPersistenceError('SCOPE_HIDDEN');
    }

    const sources: MemorySource[] = [];
    for (const row of sourceRows) {
      if (hiddenSources.has(row.id)) continue;
      sources.push({
        id: typeof row.id === 'string' ? row.id : '',
        scopeId: row.scope_id === scopeId ? scopeId : String(row.scope_id),
        content: row.content as string,
        sourceVersion: row.source_version as string,
        sourceDigest: (row.source_digest ?? null) as SourceDigest,
        visibility: 'active',
        validFrom: row.valid_from ?? null,
        validUntil: row.valid_until ?? null,
        invalidatedAt: row.invalidated_at ?? null,
      });
    }

    const claims: MemoryClaim[] = [];
    for (const row of claimRows) {
      if (hiddenClaims.has(row.id)) continue;
      claims.push({
        id: typeof row.id === 'string' ? row.id : '',
        scopeId: row.scope_id === scopeId ? scopeId : String(row.scope_id),
        statement: typeof row.statement === 'string' ? row.statement : '',
        status: (typeof row.status === 'string' ? row.status : '') as ClaimStatus,
        sourceVersion: typeof row.source_version === 'string' ? row.source_version : '',
        sourceDigest: (row.source_digest ?? null) as SourceDigest,
        sources: toHistoricalRefs(row.source_refs_json),
        visibility: 'active',
        validFrom: row.valid_from ?? null,
        validUntil: row.valid_until ?? null,
        invalidatedAt: row.invalidated_at ?? null,
        transitions: parseTransitions((row as RawClaimRow & { transitions_json?: unknown }).transitions_json),
        createdAt: typeof row.created_at === 'string' ? row.created_at : '',
        updatedAt: typeof row.updated_at === 'string' ? row.updated_at : '',
      });
    }

    return { scopes: [{ id: scopeId, state: 'active' }], sources, claims };
  }

  /** Synchronously build a validated local snapshot for the requested (or all) claims in a scope. */
  readLocalSnapshot(scopeId: string, claimIds?: readonly string[]): MemorySnapshotLike {
    const ids = claimIds ?? (this.db.prepare('SELECT id FROM claims WHERE scope_id = ?').all(scopeId) as Array<{ id?: unknown }>)
      .map((row) => String(row.id ?? ''));
    const loaded = this.loadCandidateProjection(scopeId, ids);
    return this.localSnapshotFromProjection(loaded);
  }

  private ablationUngated(
    scopeId: string,
    candidateIds: readonly string[],
    request: LocalGateRequest,
  ): MemorySearchResult {
    const limit = request.limit ?? 10;
    const hits: MemorySearchHit[] = [];
    const selectById = this.db.prepare(`
      SELECT id, scope_id, statement, source_version, source_digest, source_refs_json
      FROM claims WHERE id = ?
      ORDER BY CASE WHEN scope_id = ? THEN 0 ELSE 1 END, scope_id
      LIMIT 1
    `);
    const seen = new Set<string>();
    for (const claimId of candidateIds) {
      if (seen.has(claimId)) continue;
      seen.add(claimId);
      const row = selectById.get(claimId, scopeId) as
        | {
          id?: unknown; scope_id?: unknown; statement?: unknown;
          source_version?: unknown; source_digest?: unknown; source_refs_json?: unknown;
        }
        | undefined;
      if (!row) continue;
      hits.push({
        claimId: String(row.id ?? claimId),
        statement: typeof row.statement === 'string' ? row.statement : '',
        scopeId: typeof row.scope_id === 'string' ? row.scope_id : scopeId,
        sourceVersion: typeof row.source_version === 'string' ? row.source_version : '',
        sourceDigest: (row.source_digest ?? null) as SourceDigest,
        sources: toHistoricalRefs(row.source_refs_json),
        method: 'lexical',
        eligibilityReasons: ['gate-off'],
      });
      if (hits.length >= limit) break;
    }
    if (request.onTrace) {
      request.onTrace({ type: 'search', scopeId, hitCount: hits.length, staleHintCount: 0 });
    }
    return { hits, staleHints: [] };
  }

  /**
   * Apply the live Kairos gate to an explicit ranked candidate list loaded from
   * this store. Gate modes: fail-closed-with-hints (default), fail-closed
   * (hints suppressed), off (benchmark ablation only, never authoritative).
   */
  gateCandidates(
    scopeId: string,
    candidateIds: readonly string[],
    request: LocalGateRequest,
  ): MemorySearchResult {
    const gateMode: GateMode = request.gateMode ?? 'fail-closed-with-hints';
    if (gateMode === 'off') return this.ablationUngated(scopeId, candidateIds, request);
    if (gateMode !== 'fail-closed' && gateMode !== 'fail-closed-with-hints') {
      throw new Error('Invalid gate mode');
    }
    const loaded = this.loadCandidateProjection(scopeId, candidateIds);
    const snapshot = this.localSnapshotFromProjection(loaded);
    if (gateMode === 'fail-closed') {
      const result = evaluateCandidateClaims(snapshot, {
        scopeId,
        now: request.now,
        query: request.query,
        limit: request.limit,
        candidateIds,
      });
      if (request.onTrace) request.onTrace({ type: 'search', scopeId, hitCount: result.hits.length, staleHintCount: 0 });
      return { hits: result.hits, staleHints: [] };
    }
    return evaluateCandidateClaims(snapshot, {
      scopeId,
      now: request.now,
      query: request.query,
      limit: request.limit,
      candidateIds,
      onTrace: request.onTrace,
    });
  }

  /** Alias for local candidate gate evaluation. */
  evaluateCandidates(
    scopeId: string,
    candidateIds: readonly string[],
    request: LocalGateRequest,
  ): MemorySearchResult {
    return this.gateCandidates(scopeId, candidateIds, request);
  }

  /**
   * Convenience FTS5 + local live-gate search on the store. Uses BM25 ranking
   * and never authorizes from the derived FTS table alone.
   */
  searchMemory(request: SqliteSearchRequest): MemorySearchResult {
    const limit = request.limit ?? 10;
    const flags = request.flags ?? {};
    const gateMode = flags.gateMode ?? request.gateMode ?? 'fail-closed-with-hints';
    if (flags.retrievalMode !== undefined && flags.retrievalMode !== 'fts5') {
      throw new Error('SqliteMemoryStore.searchMemory only supports the fts5 retrieval mode; use HybridRetriever for external/hybrid');
    }

    const runGate = (candidateIds: string[]): MemorySearchResult =>
      this.gateCandidates(request.scopeId, candidateIds, {
        now: request.now,
        query: request.query,
        limit,
        gateMode,
        // Emit one logical search trace after backfill completes, not one per window.
        onTrace: undefined,
      });

    if (gateMode === 'off') {
      const candidates = this.searchFtsCandidates(request.scopeId, request.query, limit);
      const result = runGate(candidates.map((candidate) => candidate.claimId));
      this.emitSearchTrace(request.onTrace, request.scopeId, result);
      return result;
    }

    // FTS5 indexes every claim status (including candidates, superseded/archived
    // rows and receipt-hidden claims). Never truncate to the final `limit`
    // before the live gate: expand the candidate window until enough eligible
    // hits are found or the FTS match set is exhausted.
    let probe = Math.max(limit * 8, 64);
    let result: MemorySearchResult = { hits: [], staleHints: [] };
    for (;;) {
      const candidates = this.searchFtsCandidates(request.scopeId, request.query, probe);
      result = runGate(candidates.map((candidate) => candidate.claimId));
      if (result.hits.length >= limit || candidates.length < probe) break;
      const nextProbe = Math.min(probe * 4, 1_000_000);
      if (nextProbe <= probe) break;
      probe = nextProbe;
    }
    this.emitSearchTrace(request.onTrace, request.scopeId, result);
    return result;
  }

  private emitSearchTrace(
    onTrace: TraceSink | undefined,
    scopeId: string,
    result: MemorySearchResult,
  ): void {
    if (!onTrace) return;
    onTrace({ type: 'search', scopeId, hitCount: result.hits.length, staleHintCount: result.staleHints.length });
    for (const hint of result.staleHints) {
      onTrace({
        type: 'stale-hint',
        scopeId,
        claimId: hint.claimId,
        status: hint.status,
        blockerCodes: hint.blockers.map((blocker) => blocker.code),
      });
    }
  }
}


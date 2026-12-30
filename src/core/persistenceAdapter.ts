import {
  applyMemoryCommand,
  buildMemoryIndex,
  explainMemoryEligibility,
  filterEligibleClaimIds,
  pendingClaims,
  previewMemoryReconciliation,
  searchEvidence,
  searchMemory,
  selectEvidence,
} from './memoryCore.js';
import { assertIsoUtcTimestamp, canonicalTables } from './lifecycle.js';
import { isNonEmptyText as text, refCopy, validDigest, validRefs } from './provenance.js';
import type {
  ClaimStatus,
  ClaimTransition,
  ExplainMemoryRequest,
  MemoryClaim,
  MemoryCommand,
  MemoryCommandReceipt,
  MemoryIndex,
  MemoryPersistenceAdapter,
  MemoryPersistenceAdapterOptions,
  MemorySnapshot,
  MemorySource,
  MemoryStoragePort,
  PersistMemoryCommandRequest,
  ProposeClaimCommand,
  RawLifecycleReceipt,
  RawScopeProjection,
  ReadScopedMemoryRequest,
  ReconcileRequest,
  SearchEvidenceRequest,
  SearchMemoryRequest,
  SelectEvidenceRequest,
  UpsertSourceCommand,
} from './types.js';

export class MemoryPersistenceError extends Error {
  readonly code: string;

  constructor(code: string) {
    super(code);
    this.name = 'MemoryPersistenceError';
    this.code = code;
  }
}

type LooseRecord = Record<string, unknown>;

const isObject = (value: unknown): value is LooseRecord =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const own = (value: object, key: string): boolean => Object.prototype.hasOwnProperty.call(value, key);
function unavailable(): never { throw new MemoryPersistenceError('PERSISTENCE_UNAVAILABLE'); }
function invalid(): never { throw new MemoryPersistenceError('CANONICAL_PROJECTION_INVALID'); }
const liveReceipt = (receipt: { status: string }): boolean =>
  receipt.status === 'deleting' || receipt.status === 'trashed';

function validateUniqueIds(rows: unknown[]): void {
  const ids = new Set<string>();
  for (const row of rows) {
    if (!isObject(row) || !text(row.id) || ids.has(row.id)) invalid();
    ids.add(row.id);
  }
}

function historicalRefs(row: LooseRecord): MemoryClaim['sources'] {
  if (!own(row, 'source_refs_json') || typeof row.source_refs_json !== 'string') invalid();
  let refs: unknown;
  try {
    refs = JSON.parse(row.source_refs_json);
  } catch {
    invalid();
  }
  if (!validRefs(refs)) invalid();
  return refs.map(refCopy);
}

function validateReceipts(raw: LooseRecord, scopeId: string): void {
  const receipts = raw.receipts;
  if (!Array.isArray(receipts)) invalid();
  const rows: Record<string, unknown[]> = {
    scopes: isObject(raw.scope) ? [raw.scope] : [],
    sources: Array.isArray(raw.sources) ? raw.sources : [],
    claims: Array.isArray(raw.claims) ? raw.claims : [],
  };
  const ids = new Set<string>();
  const activeTargets = new Set<string>();
  for (const receipt of receipts) {
    if (
      !isObject(receipt)
      || !text(receipt.id)
      || receipt.scopeId !== scopeId
      || !Array.isArray(receipt.targets)
      || !receipt.targets.length
      || receipt.targets.some((target) => !isObject(target) || !text(target.table) || !text(target.id))
      || !['deleting', 'trashed', 'restored', 'purged'].includes(receipt.status as string)
    ) {
      invalid();
    }
    if (ids.has(receipt.id as string)) invalid();
    ids.add(receipt.id as string);
    const targets = new Set<string>();
    for (const target of receipt.targets as LooseRecord[]) {
      const table = target.table as string;
      const id = target.id as string;
      if (!canonicalTables.includes(table) || (table === 'scopes' && id !== scopeId)) invalid();
      const key = JSON.stringify([table, id]);
      if (targets.has(key) || (liveReceipt(receipt as { status: string }) && activeTargets.has(key))) invalid();
      targets.add(key);
      if (liveReceipt(receipt as { status: string })) activeTargets.add(key);
      // The scoped port contains exactly these canonical tables. The storage layer
      // validates any other canonical targets; never request a full maintenance snapshot.
      if (own(rows, table)) {
        const retained = rows[table]!.some((row) => isObject(row) && row.id === id);
        if ((receipt.status === 'purged' && retained) || (liveReceipt(receipt as { status: string }) && !retained)) {
          invalid();
        }
      }
    }
  }
}

const receiptHides = (receipts: RawLifecycleReceipt[], table: string, id: string): boolean =>
  receipts.some((receipt) => liveReceipt(receipt)
    && receipt.targets.some((target) => target.table === table && target.id === id));

function sourceFrom(row: unknown, scopeId: string): MemorySource {
  if (!isObject(row)) invalid();
  const {
    id, scope_id: rowScopeId, content, source_version: sourceVersion, source_digest: sourceDigest,
  } = row;
  if (rowScopeId !== scopeId || !text(id) || !text(content) || !text(sourceVersion)
    || !own(row, 'source_digest') || !validDigest(sourceDigest)) {
    invalid();
  }
  return {
    id,
    scopeId,
    content,
    sourceVersion,
    sourceDigest,
    visibility: 'active',
    validFrom: (row.valid_from ?? null) as string | null,
    validUntil: (row.valid_until ?? null) as string | null,
    invalidatedAt: (row.invalidated_at ?? null) as string | null,
  };
}

function transitionsFrom(value: unknown): ClaimTransition[] {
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

function claimFrom(row: unknown, scopeId: string): MemoryClaim {
  if (!isObject(row)) invalid();
  const {
    id, scope_id: rowScopeId, statement, status, source_version: sourceVersion,
    source_digest: sourceDigest, created_at: createdAt, updated_at: updatedAt,
  } = row;
  if (
    rowScopeId !== scopeId
    || !text(id)
    || !text(statement)
    || !text(status)
    || !text(sourceVersion)
    || !own(row, 'source_digest')
    || !validDigest(sourceDigest)
    || !text(createdAt)
    || !text(updatedAt)
  ) {
    invalid();
  }
  return {
    id,
    scopeId,
    statement,
    status: status as ClaimStatus,
    sourceVersion,
    sourceDigest,
    sources: historicalRefs(row),
    visibility: 'active',
    validFrom: (row.valid_from ?? null) as string | null,
    validUntil: (row.valid_until ?? null) as string | null,
    invalidatedAt: (row.invalidated_at ?? null) as string | null,
    createdAt,
    updatedAt,
    transitions: transitionsFrom(row.transitions_json),
    ...(text(row.superseded_by) ? { supersededBy: row.superseded_by } : {}),
  };
}

function project(raw: unknown, scopeId: string, now: string): MemorySnapshot {
  assertIsoUtcTimestamp(now);
  if (
    !isObject(raw)
    || !isObject(raw.scope)
    || raw.scope.id !== scopeId
    || !Array.isArray(raw.sources)
    || !Array.isArray(raw.claims)
    || !Array.isArray(raw.receipts)
  ) {
    invalid();
  }
  if (raw.sources.some((row) => !isObject(row) || row.scope_id !== scopeId)
    || raw.claims.some((row) => !isObject(row) || row.scope_id !== scopeId)) {
    invalid();
  }
  validateUniqueIds(raw.sources);
  validateUniqueIds(raw.claims);
  validateReceipts(raw, scopeId);
  const receipts = raw.receipts as RawLifecycleReceipt[];
  if (raw.scope.state !== 'active' || receiptHides(receipts, 'scopes', scopeId)) {
    throw new MemoryPersistenceError('SCOPE_HIDDEN');
  }
  const sources = (raw.sources as unknown[])
    .map((row) => sourceFrom(row, scopeId))
    .filter((source) => !receiptHides(receipts, 'sources', source.id));
  const claims = (raw.claims as unknown[])
    .map((row) => claimFrom(row, scopeId))
    .filter((claim) => !receiptHides(receipts, 'claims', claim.id));
  return { scopes: [{ id: scopeId, state: 'active' }], sources, claims };
}

const COMMAND_KINDS = [
  'confirm', 'edit', 'archive', 'supersede', 'delete', 'upsert_source', 'propose_claim', 'reconcile',
] as const;

function commandCopy(command: unknown): MemoryCommand {
  function bad(): never { throw new MemoryPersistenceError('COMMAND_INVALID'); }
  if (!isObject(command)) bad();
  const kind = command.kind;
  if (
    typeof kind !== 'string'
    || !(COMMAND_KINDS as readonly string[]).includes(kind)
    || !text(command.commandId)
    || !text(command.scopeId)
  ) {
    bad();
  }
  try {
    assertIsoUtcTimestamp(command.now);
  } catch {
    bad();
  }
  const needsClaimId = kind !== 'upsert_source' && kind !== 'reconcile';
  if (needsClaimId && !text(command.claimId)) bad();

  const copy: LooseRecord = {
    commandId: command.commandId,
    scopeId: command.scopeId,
    kind,
    now: command.now,
  };
  if (needsClaimId) copy.claimId = command.claimId;

  if (kind === 'delete') {
    if (!text(command.receiptId)) bad();
    copy.receiptId = command.receiptId;
  }
  if (kind === 'supersede') {
    if (!text(command.replacementClaimId)) bad();
    copy.replacementClaimId = command.replacementClaimId;
  }
  if (kind === 'edit') {
    if (!text(command.statement) || !text(command.sourceVersion)
      || (own(command, 'sourceDigest') && !validDigest(command.sourceDigest))) bad();
    copy.statement = command.statement;
    copy.sourceVersion = command.sourceVersion;
    if (own(command, 'sourceDigest')) copy.sourceDigest = command.sourceDigest ?? null;
    if (own(command, 'sources')) {
      if (!validRefs(command.sources)) bad();
      copy.sources = command.sources.map(refCopy);
    }
  }
  if (kind === 'upsert_source') {
    const source = command.source;
    if (!isObject(source)) bad();
    const allowed = new Set(['id', 'content', 'sourceVersion', 'sourceDigest', 'validFrom', 'validUntil', 'invalidatedAt']);
    if (Object.keys(source).some((key) => !allowed.has(key))) bad();
    if (
      !text(source.id)
      || !text(source.content)
      || !text(source.sourceVersion)
      || !own(source, 'sourceDigest')
      || !validDigest(source.sourceDigest)
    ) {
      bad();
    }
    const sourceCopy: LooseRecord = {
      id: source.id,
      content: source.content,
      sourceVersion: source.sourceVersion,
      sourceDigest: source.sourceDigest,
    };
    for (const field of ['validFrom', 'validUntil', 'invalidatedAt'] as const) {
      if (own(source, field)) {
        const value = source[field];
        if (value !== null) {
          try {
            assertIsoUtcTimestamp(value);
          } catch {
            bad();
          }
        }
        sourceCopy[field] = value;
      }
    }
    if (
      typeof sourceCopy.validFrom === 'string'
      && typeof sourceCopy.validUntil === 'string'
      && sourceCopy.validFrom >= sourceCopy.validUntil
    ) {
      bad();
    }
    copy.source = sourceCopy;
  }
  if (kind === 'propose_claim') {
    if (
      !text(command.statement)
      || !text(command.sourceVersion)
      || !own(command, 'sourceDigest')
      || !validDigest(command.sourceDigest)
      || !validRefs(command.sources)
    ) {
      bad();
    }
    copy.statement = command.statement;
    copy.sourceVersion = command.sourceVersion;
    copy.sourceDigest = command.sourceDigest;
    copy.sources = command.sources.map(refCopy);
    if (own(command, 'confirmationPolicy')) {
      const policy = command.confirmationPolicy;
      if (policy !== 'strict' && policy !== 'grounded') bad();
      copy.confirmationPolicy = policy;
    }
    for (const field of ['validFrom', 'validUntil'] as const) {
      if (own(command, field)) {
        const value = command[field];
        if (value !== null) {
          try {
            assertIsoUtcTimestamp(value);
          } catch {
            bad();
          }
        }
        copy[field] = value;
      }
    }
    if (
      typeof copy.validFrom === 'string'
      && typeof copy.validUntil === 'string'
      && copy.validFrom >= copy.validUntil
    ) {
      bad();
    }
  }
  if (Object.keys(command).some((key) => !own(copy, key))) bad();
  return copy as unknown as MemoryCommand;
}

function verifiedReceipt(result: unknown, command: MemoryCommand): MemoryCommandReceipt {
  function bad(): never { throw new MemoryPersistenceError('COMMAND_RECEIPT_INVALID'); }
  if (!isObject(result) || result.status !== (command.kind === 'delete' ? 'trashed' : 'persisted')) bad();
  let returned: MemoryCommand;
  try {
    returned = commandCopy(result.command);
  } catch {
    bad();
  }
  if (JSON.stringify(returned) !== JSON.stringify(command)) bad();
  return { command: commandCopy(command), status: result.status as MemoryCommandReceipt['status'] };
}

const comparableClaim = (claim: MemoryClaim): string => JSON.stringify([
  claim.id, claim.scopeId, claim.statement, claim.status, claim.sourceVersion, claim.sourceDigest,
  claim.sources, claim.visibility, claim.validFrom ?? null, claim.validUntil ?? null, claim.invalidatedAt ?? null,
  claim.createdAt, claim.updatedAt,
]);

const comparableSource = (source: MemorySource): string => JSON.stringify([
  source.id, source.scopeId, source.content, source.sourceVersion, source.sourceDigest, source.visibility,
  source.validFrom ?? null, source.validUntil ?? null, source.invalidatedAt ?? null,
]);

function changedRows<T extends { id: string }>(
  before: T[],
  after: T[],
  comparable: (row: T) => string,
): T[] {
  const beforeById = new Map(before.map((row) => [row.id, row]));
  return after.filter((row) => {
    const previous = beforeById.get(row.id);
    return !previous || comparable(previous) !== comparable(row);
  });
}

function sameRows<T extends { id: string }>(
  actual: T[],
  expected: T[],
  comparable: (row: T) => string,
): boolean {
  if (actual.length !== expected.length) return false;
  const actualById = new Map(actual.map((row) => [row.id, row]));
  return expected.every((row) => {
    const found = actualById.get(row.id);
    return found !== undefined && comparable(found) === comparable(row);
  });
}

function desiredSourceFromCommand(command: UpsertSourceCommand, scopeId: string): MemorySource {
  const source = command.source;
  return {
    id: source.id,
    scopeId,
    content: source.content,
    sourceVersion: source.sourceVersion,
    sourceDigest: source.sourceDigest,
    visibility: 'active',
    validFrom: source.validFrom ?? null,
    validUntil: source.validUntil ?? null,
    invalidatedAt: source.invalidatedAt ?? null,
  };
}

interface LoadedScope {
  raw: unknown;
  snapshot: MemorySnapshot;
}

function verifyApplied(loaded: LoadedScope, command: MemoryCommand, desiredSnapshot?: MemorySnapshot): void {
  function bad(): never { throw new MemoryPersistenceError('COMMAND_NOT_APPLIED'); }
  const { raw, snapshot } = loaded;
  const { scopeId, now } = command;

  if (command.kind === 'delete') {
    const current = snapshot.claims.find((claim) => claim.id === command.claimId);
    const receipts = isObject(raw) && Array.isArray(raw.receipts) ? raw.receipts : [];
    const receipt = receipts.find((item) => isObject(item) && item.id === command.receiptId);
    if (
      current
      || !isObject(receipt)
      || receipt.status !== 'trashed'
      || !Array.isArray(receipt.targets)
      || !receipt.targets.some((target) => isObject(target) && target.table === 'claims' && target.id === command.claimId)
    ) {
      bad();
    }
    return;
  }

  if (desiredSnapshot) {
    if (!sameRows(snapshot.claims, desiredSnapshot.claims, comparableClaim)) bad();
    if (!sameRows(snapshot.sources, desiredSnapshot.sources, comparableSource)) bad();
  }

  const currentClaim = (id: string): MemoryClaim | undefined =>
    snapshot.claims.find((claim) => claim.id === id);
  const isEligible = (id: string): boolean =>
    filterEligibleClaimIds(snapshot, { scopeId, now, ids: [id] }).includes(id);

  if (command.kind === 'confirm') {
    const claim = currentClaim(command.claimId);
    if (!claim || claim.status !== 'confirmed' || claim.updatedAt !== now || !isEligible(command.claimId)) bad();
  } else if (command.kind === 'edit') {
    const claim = currentClaim(command.claimId);
    if (!claim || claim.status !== 'needs_review' || claim.updatedAt !== now) bad();
    if (
      claim.statement !== command.statement.trim()
      || claim.sourceVersion !== command.sourceVersion
      || claim.sourceDigest !== (command.sourceDigest ?? null)
      || (command.sources && JSON.stringify(claim.sources) !== JSON.stringify(command.sources))
    ) {
      bad();
    }
  } else if (command.kind === 'archive') {
    const claim = currentClaim(command.claimId);
    if (!claim || claim.status !== 'archived' || claim.updatedAt !== now) bad();
  } else if (command.kind === 'supersede') {
    const claim = currentClaim(command.claimId);
    const rows = isObject(raw) && Array.isArray(raw.claims) ? raw.claims : [];
    const stored = rows.find((row: unknown) => isObject(row) && row.id === command.claimId);
    if (
      !claim
      || claim.status !== 'superseded'
      || (isObject(stored) && own(stored, 'superseded_by') && claim.supersededBy !== command.replacementClaimId)
      || claim.updatedAt !== now
      || !isEligible(command.replacementClaimId)
    ) {
      bad();
    }
  } else if (command.kind === 'propose_claim') {
    const propose = command as ProposeClaimCommand;
    const claim = currentClaim(propose.claimId);
    const expectedStatus: ClaimStatus = (propose.confirmationPolicy ?? 'strict') === 'grounded'
      ? 'confirmed'
      : 'candidate';
    if (
      !claim
      || claim.status !== expectedStatus
      || claim.createdAt !== now
      || claim.updatedAt !== now
      || claim.statement !== propose.statement.trim()
      || claim.sourceVersion !== propose.sourceVersion
      || claim.sourceDigest !== propose.sourceDigest
      || JSON.stringify(claim.sources) !== JSON.stringify(propose.sources)
      || (claim.validFrom ?? null) !== (propose.validFrom ?? null)
      || (claim.validUntil ?? null) !== (propose.validUntil ?? null)
    ) {
      bad();
    }
    if (expectedStatus === 'confirmed' && !isEligible(propose.claimId)) bad();
  } else if (command.kind === 'upsert_source') {
    const expected = desiredSourceFromCommand(command, scopeId);
    const source = snapshot.sources.find((row) => row.id === expected.id);
    if (!source || comparableSource(source) !== comparableSource(expected)) bad();
  } else if (command.kind === 'reconcile') {
    const changes = previewMemoryReconciliation(snapshot, { scopeId, now });
    if (changes.length) bad();
  } else {
    bad();
  }
}

/**
 * SQLite groups review or registration steps under one synchronous transaction.
 * Reuse the adapter's strict projection, command and post-write checks.
 * Callers enforce the exact command sequence and fresh command IDs.
 * @internal
 */
export function executeVerifiedStep(
  input: MemoryCommand,
  read: () => RawScopeProjection,
  write: (request: PersistMemoryCommandRequest) => MemoryCommandReceipt,
): void {
  const command = commandCopy(input);
  if (!['edit','confirm','upsert_source','propose_claim'].includes(command.kind)) {
    throw new MemoryPersistenceError('COMMAND_INVALID');
  }
  const { scopeId, now, commandId } = command;
  const before = project(read(), scopeId, now);
  const desired = applyMemoryCommand(before, command);
  const result = write({
    scopeId,
    commandId,
    command: commandCopy(command),
    desiredClaims: structuredClone(changedRows(before.claims, desired.claims, comparableClaim)),
    desiredSources: structuredClone(changedRows(before.sources, desired.sources, comparableSource)),
  });
  verifiedReceipt(result, command);
  const raw = read();
  verifyApplied({ raw, snapshot: project(raw, scopeId, now) }, command, desired);
}

/**
 * Memory feature boundary. The caller-supplied storage port owns persistence and
 * lifecycle receipts; callers receive only a scope-scoped feature projection.
 */
export function createMemoryPersistenceAdapter(
  nativePort?: Partial<MemoryStoragePort>,
  options: MemoryPersistenceAdapterOptions = {},
): MemoryPersistenceAdapter {
  const indexes = new Map<string, MemoryIndex>();
  const adapterTrace = options.onTrace;

  const load = async ({ scopeId, now }: ReadScopedMemoryRequest): Promise<LoadedScope> => {
    if (!nativePort || typeof nativePort.readMemoryScope !== 'function') unavailable();
    if (!text(scopeId)) throw new MemoryPersistenceError('SCOPE_REQUIRED');
    const raw = await nativePort.readMemoryScope({ scopeId });
    return { raw, snapshot: project(raw, scopeId, now) };
  };
  const read = async (scope: ReadScopedMemoryRequest): Promise<MemorySnapshot> => (await load(scope)).snapshot;
  const rebuild = async (scope: ReadScopedMemoryRequest): Promise<void> => {
    const { scopeId, now } = scope;
    const snapshot = await read({ scopeId, now });
    indexes.set(scopeId, buildMemoryIndex(snapshot));
  };
  const commandPort = (kind: unknown): void => {
    if (
      !nativePort
      || typeof nativePort.lookupMemoryCommand !== 'function'
      || (kind === 'delete'
        ? typeof nativePort.trash !== 'function'
        : typeof nativePort.persistMemoryCommand !== 'function')
    ) {
      unavailable();
    }
  };
  return Object.freeze({
    readScopedMemory: read,
    rebuildLexicalIndex: rebuild,
    invalidateLexicalIndex(scopeId: string) { indexes.delete(scopeId); },
    async searchMemory(request: SearchMemoryRequest) {
      const snapshot = await read({ scopeId: request.scopeId, now: request.now });
      let index = indexes.get(request.scopeId);
      if (!index) {
        index = buildMemoryIndex(snapshot);
        indexes.set(request.scopeId, index);
      }
      const sink = request.onTrace ?? adapterTrace;
      return searchMemory(index, snapshot, sink ? { ...request, onTrace: sink } : request);
    },
    async searchEvidence(request: SearchEvidenceRequest) {
      return searchEvidence(await read({ scopeId: request.scopeId, now: request.now }), request);
    },
    async selectEvidence(request: SelectEvidenceRequest) {
      return selectEvidence(await read({ scopeId: request.scopeId, now: request.now }), request);
    },
    async pendingClaims(request: ReadScopedMemoryRequest) {
      return pendingClaims(await read({ scopeId: request.scopeId, now: request.now }), request);
    },
    async explainMemoryEligibility(request: ExplainMemoryRequest) {
      return explainMemoryEligibility(await read({ scopeId: request.scopeId, now: request.now }), request);
    },
    async previewMemoryReconciliation(request: ReconcileRequest) {
      return previewMemoryReconciliation(await read({ scopeId: request.scopeId, now: request.now }), request);
    },
    async execute(input: MemoryCommand): Promise<MemoryCommandReceipt> {
      const rawCommand = input as unknown as LooseRecord | undefined;
      if (!text(rawCommand?.commandId)) throw new MemoryPersistenceError('COMMAND_ID_REQUIRED');
      commandPort(rawCommand?.kind);
      if (rawCommand?.kind === 'delete' && !text(rawCommand.receiptId)) {
        throw new MemoryPersistenceError('RECEIPT_ID_REQUIRED');
      }
      const command = commandCopy(input);
      const existing = await nativePort!.lookupMemoryCommand!({
        commandId: command.commandId,
        scopeId: command.scopeId,
      });
      if (existing !== undefined) {
        const receipt = verifiedReceipt(existing, command);
        const post = await load({ scopeId: command.scopeId, now: command.now });
        verifyApplied(post, command);
        indexes.set(command.scopeId, buildMemoryIndex(post.snapshot));
        if (adapterTrace) {
          adapterTrace({
            type: 'command-retry',
            scopeId: command.scopeId,
            commandId: command.commandId,
            commandKind: command.kind,
            status: receipt.status,
          });
        }
        return receipt;
      }
      const pre = await load({ scopeId: command.scopeId, now: command.now });
      const desiredSnapshot = applyMemoryCommand(pre.snapshot, command);
      const desiredClaims = changedRows(pre.snapshot.claims, desiredSnapshot.claims, comparableClaim);
      const desiredSources = changedRows(pre.snapshot.sources, desiredSnapshot.sources, comparableSource);
      indexes.delete(command.scopeId);
      // A port may mutate its arguments. Keep verification inputs private.
      const write = {
        commandId: command.commandId,
        scopeId: command.scopeId,
        command: commandCopy(command),
      };
      let result: unknown;
      if (command.kind === 'delete') {
        result = await nativePort!.trash!({
          ...write,
          receiptId: command.receiptId,
          claimId: command.claimId,
        });
      } else {
        result = await nativePort!.persistMemoryCommand!({
          ...write,
          desiredClaims: structuredClone(desiredClaims),
          desiredSources: structuredClone(desiredSources),
        });
      }
      const receipt = verifiedReceipt(result, command);
      const post = await load({ scopeId: command.scopeId, now: command.now });
      verifyApplied(post, command, command.kind === 'delete' ? undefined : desiredSnapshot);
      indexes.set(command.scopeId, buildMemoryIndex(post.snapshot));
      if (adapterTrace) {
        adapterTrace({
          type: 'command-applied',
          scopeId: command.scopeId,
          commandId: command.commandId,
          commandKind: command.kind,
          status: receipt.status,
        });
      }
      return receipt;
    },
  });
}

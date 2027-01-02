import assert from 'node:assert/strict';
import { createMemoryPersistenceAdapter } from '../core/persistenceAdapter.js';
import type { MemoryCommand, MemoryStoragePort, RawScopeProjection } from '../core/types.js';

export interface StorageConformanceOptions {
  /** Two distinct, empty, active test scopes. The suite leaves synthetic rows in both. */
  scopeIds?: readonly [string, string];
}

export interface StorageConformanceReport {
  suite: 'kairos-storage-v2';
  checks: readonly string[];
  committedCommands: number;
  idempotentRetries: number;
}

/** Only expose the failing check, never a payload, command, scope or backend error. */
export class StorageConformanceError extends Error {
  constructor(readonly check: string) {
    super(`Storage conformance failed: ${check}`);
    this.name = 'StorageConformanceError';
  }
}

const ids = [
  'source', 'dependency', 'proposal', 'confirm', 'drift', 'blocked', 'reconcile', 'edit',
  'reconfirm', 'replacement', 'supersede', 'archive', 'delete', 'reuse',
] as const;
const commandId = (id: typeof ids[number]): string => 'conformance-' + id;
const time = (second: number): string => new Date(Date.UTC(2026, 0, 1, 0, 0, second)).toISOString();

function ordered(raw: RawScopeProjection): RawScopeProjection {
  const order = (a: { id: string }, b: { id: string }): number => a.id.localeCompare(b.id, 'en');
  return {
    scope: raw.scope,
    sources: [...raw.sources].sort(order),
    claims: [...raw.claims].sort(order),
    receipts: [...raw.receipts].sort(order),
  };
}

/**
 * Exercising this suite WRITES to a caller-provided disposable store. It checks
 * MemoryStoragePort through the public adapter. No FTS, Git, network, migration
 * or process-recovery guarantees follow from passing these cases.
 */
export async function runStorageConformance(
  port: MemoryStoragePort,
  options: StorageConformanceOptions = {},
): Promise<StorageConformanceReport> {
  if (!options || typeof options !== 'object' || Array.isArray(options)
    || (options.scopeIds !== undefined && !Array.isArray(options.scopeIds))) {
    throw new StorageConformanceError('empty-scopes');
  }
  const scopes = [...(options.scopeIds ?? ['kairos-conformance-a', 'kairos-conformance-b'])];
  const checks: string[] = [];
  let committedCommands = 0;
  let idempotentRetries = 0;
  let writes = 0;
  const observed: MemoryStoragePort = {
    readMemoryScope: request => port.readMemoryScope(request),
    lookupMemoryCommand: request => port.lookupMemoryCommand(request),
    persistMemoryCommand(request) {
      writes++;
      return port.persistMemoryCommand(request);
    },
    trash(request) {
      writes++;
      return port.trash(request);
    },
  };
  const connect = () => createMemoryPersistenceAdapter(observed);
  const adapter = connect();
  async function check(name: string, exercise: () => Promise<void>): Promise<void> {
    try {
      await exercise();
    } catch {
      throw new StorageConformanceError(name);
    }
    checks.push(name);
  }
  async function commit(command: MemoryCommand): Promise<void> {
    const before = writes;
    const receipt = await adapter.execute(command);
    assert.equal(writes, before + 1);
    assert.equal(receipt.status, command.kind === 'delete' ? 'trashed' : 'persisted');
    assert.deepEqual(receipt.command, command);
    committedCommands++;
    // A fresh adapter cannot satisfy an idempotent retry from process-local state.
    assert.deepEqual(await connect().execute(command), receipt);
    assert.equal(writes, before + 1);
    idempotentRetries++;
  }

  await check('empty-scopes', async () => {
    assert.equal(scopes.length, 2);
    assert.notEqual(scopes[0], scopes[1]);
    for (const scopeId of scopes) {
      assert.ok(typeof scopeId === 'string' && scopeId.trim());
      const raw = await port.readMemoryScope({ scopeId });
      assert.equal(raw.scope?.id, scopeId);
      assert.equal(raw.scope.state, 'active');
      for (const rows of [raw.claims, raw.sources, raw.receipts]) {
        assert.ok(Array.isArray(rows) && rows.length === 0);
      }
      for (const id of ids) {
        assert.equal(await port.lookupMemoryCommand({ scopeId, commandId: commandId(id) }), undefined);
      }
    }
  });

  const [scopeId, other] = scopes;
  const base = { scopeId, now: time(0) };
  const ref = { sourceId: 'primary', sourceVersion: 'p1', sourceDigest: null };
  const dep = { sourceId: 'dependency', sourceVersion: 'd1', sourceDigest: 'old' };
  const changed = { ...dep, sourceVersion: 'd2', sourceDigest: 'new' };
  const proposal: MemoryCommand = {
    ...base, kind: 'propose_claim', claimId: 'fact', commandId: commandId('proposal'),
    statement: 'subject original', sourceVersion: 'c1', sourceDigest: null, sources: [ref, dep],
  };
  const search = { ...base, query: 'subject' };

  await check('strict-and-grounded', async () => {
    for (const id of scopes) {
      await commit({
        ...base, scopeId: id, kind: 'upsert_source', commandId: commandId('source'),
        source: { id: ref.sourceId, content: id === scopeId ? 'primary' : 'foreign', sourceVersion: 'p1', sourceDigest: null },
      });
    }
    await commit({
      ...base, kind: 'upsert_source', commandId: commandId('dependency'),
      source: { id: dep.sourceId, content: 'dependency', sourceVersion: dep.sourceVersion, sourceDigest: dep.sourceDigest },
    });
    await commit(proposal);
    await commit({
      ...proposal, scopeId: other, statement: 'subject foreign', sources: [ref], confirmationPolicy: 'grounded',
    });
    assert.deepEqual(await adapter.searchMemory(search), { hits: [], staleHints: [] });
    assert.equal((await adapter.pendingClaims(base))[0]?.status, 'candidate');
    const sibling = await adapter.searchMemory({ ...search, scopeId: other });
    assert.deepEqual(sibling.hits.map(hit => hit.statement), ['subject foreign']);
  });

  const confirm: MemoryCommand = {
    ...base, kind: 'confirm', now: time(1), claimId: 'fact', commandId: commandId('confirm'),
  };
  await check('scope-and-receipt-isolation', async () => {
    await commit(confirm);
    const hits = (await adapter.searchMemory({ ...search, now: time(1) })).hits;
    assert.deepEqual(hits.map(hit => hit.statement), ['subject original']);
    assert.deepEqual(hits[0]!.sources, [ref, dep]);
    const before = writes;
    await assert.rejects(connect().execute({ ...confirm, now: time(2) }), { code: 'COMMAND_RECEIPT_INVALID' });
    assert.equal(writes, before);
  });

  await check('historical-refs-and-redacted-drift', async () => {
    await commit({
      ...base, now: time(2), kind: 'upsert_source', commandId: commandId('drift'),
      source: { id: changed.sourceId, content: 'updated', sourceVersion: changed.sourceVersion, sourceDigest: changed.sourceDigest },
    });
    const current = { ...base, now: time(2) };
    assert.deepEqual((await adapter.readScopedMemory(current)).claims[0]!.sources, [ref, dep]);
    const blockers = [
      { code: 'source-version-mismatch', sourceId: dep.sourceId },
      { code: 'source-digest-mismatch', sourceId: dep.sourceId },
    ];
    assert.deepEqual(await adapter.searchMemory({ ...search, ...current }), {
      hits: [], staleHints: [{ claimId: 'fact', status: 'confirmed', blockers }],
    });
    assert.deepEqual(await adapter.explainMemoryEligibility({ ...current, claimId: 'fact' }), {
      eligible: false, claimId: 'fact', blockers,
    });
    assert.deepEqual(await adapter.previewMemoryReconciliation(current), [
      { claimId: 'fact', from: 'confirmed', to: 'needs_review', blockers },
    ]);
    const before = writes;
    await assert.rejects(connect().execute(confirm), { code: 'COMMAND_NOT_APPLIED' });
    const blocked: MemoryCommand = {
      ...proposal, ...current, claimId: 'blocked', commandId: commandId('blocked'), confirmationPolicy: 'grounded',
    };
    await assert.rejects(adapter.execute(blocked), /Grounded proposal rejected/);
    assert.equal(await port.lookupMemoryCommand({ scopeId, commandId: blocked.commandId }), undefined);
    assert.equal(writes, before);
  });

  await check('reconcile-edit-and-confirm', async () => {
    await commit({ ...base, now: time(3), kind: 'reconcile', commandId: commandId('reconcile') });
    const pending = (await adapter.pendingClaims({ ...base, now: time(3) }))[0]!;
    assert.equal(pending.status, 'needs_review');
    assert.equal(pending.invalidatedAt, time(3));
    assert.deepEqual(pending.sources, [ref, dep]);
    await commit({
      ...base, now: time(4), kind: 'edit', claimId: 'fact', commandId: commandId('edit'),
      statement: 'subject revised', sourceVersion: 'c2', sourceDigest: null, sources: [ref, changed],
    });
    assert.deepEqual(await adapter.searchMemory({ ...search, now: time(4) }), { hits: [], staleHints: [] });
    await commit({ ...confirm, now: time(5), commandId: commandId('reconfirm') });
    const hits = (await connect().searchMemory({ ...search, now: time(5) })).hits;
    assert.deepEqual(hits.map(hit => hit.statement), ['subject revised']);
    assert.deepEqual(hits[0]!.sources, [ref, changed]);
  });

  const replacement: MemoryCommand = {
    ...proposal, now: time(6), claimId: 'next', statement: 'subject replacement', sources: [ref, changed],
    commandId: commandId('replacement'), confirmationPolicy: 'grounded',
  };
  await check('supersede-and-archive', async () => {
    await commit(replacement);
    await commit({
      ...base, now: time(7), kind: 'supersede', claimId: 'fact', replacementClaimId: 'next', commandId: commandId('supersede'),
    });
    assert.deepEqual((await adapter.searchMemory({ ...search, now: time(7) })).hits.map(hit => hit.claimId), ['next']);
    await commit({ ...base, now: time(8), kind: 'archive', claimId: 'fact', commandId: commandId('archive') });
  });

  await check('delete-rebuild-and-retry', async () => {
    await commit({
      ...base, now: time(9), kind: 'delete', commandId: commandId('delete'), claimId: 'next', receiptId: 'retire',
    });
    const current = { ...base, now: time(9) };
    await adapter.rebuildLexicalIndex(current);
    assert.deepEqual(await adapter.searchMemory({ ...search, ...current }), { hits: [], staleHints: [] });
    assert.deepEqual(await connect().explainMemoryEligibility({ ...current, claimId: 'next' }), {
      claimId: 'next', eligible: false, blockers: [{ code: 'claim-unavailable' }],
    });
    const sibling = await connect().searchMemory({ ...search, ...current, scopeId: other });
    assert.deepEqual(sibling.hits.map(hit => hit.statement), ['subject foreign']);
  });

  await check('deleted-id-reservation', async () => {
    const before = structuredClone(ordered(await port.readMemoryScope({ scopeId })));
    const reuse = { ...replacement, now: time(10), statement: 'subject forbidden', commandId: commandId('reuse') };
    await assert.rejects(connect().execute(reuse));
    assert.equal(await port.lookupMemoryCommand({ scopeId, commandId: reuse.commandId }), undefined);
    assert.deepEqual(structuredClone(ordered(await port.readMemoryScope({ scopeId }))), before);
  });

  return { suite: 'kairos-storage-v2', checks, committedCommands, idempotentRetries };
}

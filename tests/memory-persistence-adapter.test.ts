import test from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryPersistenceAdapter } from '../src/core/persistenceAdapter.js';
import { reconcileMemorySources } from '../src/core/memoryCore.js';
import type { MemoryCommand, TraceEvent } from '../src/core/types.js';

/* eslint-disable @typescript-eslint/no-explicit-any */
type AnyRecord = Record<string, any>;

const now = '2026-09-12T00:00:00.000Z';
const clone = (value: any): any => value === undefined ? undefined : JSON.parse(JSON.stringify(value));

function fixture() {
  const state: AnyRecord = {
    scopes: [
      { id: 'r1', state: 'active' },
      { id: 'r2', state: 'active' },
    ],
    sources: [
      { id: 'e1', scope_id: 'r1', content: '晚饭后散步', source_version: 'v1', source_digest: 'digest-e1', valid_from: now, valid_until: null, invalidated_at: null },
      { id: 'e2', scope_id: 'r2', content: 'foreign canary', source_version: 'v1', source_digest: 'digest-e2', valid_from: now, valid_until: null, invalidated_at: null },
    ],
    claims: [
      { id: 'candidate', scope_id: 'r1', statement: '她喜欢散步', status: 'candidate', source_version: 'v1', source_digest: 'digest-candidate', source_refs_json: JSON.stringify([{ sourceId: 'e1', sourceVersion: 'v1', sourceDigest: 'digest-e1' }]), valid_from: now, valid_until: null, invalidated_at: null, created_at: now, updated_at: now },
      { id: 'confirmed', scope_id: 'r1', statement: '她喜欢散步', status: 'confirmed', source_version: 'v1', source_digest: 'digest-confirmed', source_refs_json: JSON.stringify([{ sourceId: 'e1', sourceVersion: 'v1', sourceDigest: 'digest-e1' }]), valid_from: now, valid_until: null, invalidated_at: null, created_at: now, updated_at: now },
      { id: 'foreign', scope_id: 'r2', statement: 'foreign canary', status: 'confirmed', source_version: 'v1', source_digest: 'digest-foreign', source_refs_json: JSON.stringify([{ sourceId: 'e2', sourceVersion: 'v1', sourceDigest: 'digest-e2' }]), valid_from: now, valid_until: null, invalidated_at: null, created_at: now, updated_at: now },
    ],
    receipts: [],
  };
  const commands = new Map<string, AnyRecord>();
  let writes = 0;
  const port: AnyRecord = {
    async readMemoryScope({ scopeId }: AnyRecord) {
      return clone({
        scope: state.scopes.find((row: AnyRecord) => row.id === scopeId) ?? null,
        sources: state.sources.filter((row: AnyRecord) => row.scope_id === scopeId),
        claims: state.claims.filter((row: AnyRecord) => row.scope_id === scopeId),
        receipts: state.receipts.filter((row: AnyRecord) => row.scopeId === scopeId),
      });
    },
    async lookupMemoryCommand({ commandId }: AnyRecord) { return clone(commands.get(commandId)); },
    async persistMemoryCommand({ commandId, scopeId, command, desiredClaims = [], desiredSources = [] }: AnyRecord) {
      if (commands.has(commandId)) return clone(commands.get(commandId));
      writes++;
      for (const desiredSource of desiredSources) {
        const row: AnyRecord = {
          id: desiredSource.id,
          scope_id: scopeId,
          content: desiredSource.content,
          source_version: desiredSource.sourceVersion,
          source_digest: desiredSource.sourceDigest,
          valid_from: desiredSource.validFrom ?? null,
          valid_until: desiredSource.validUntil ?? null,
          invalidated_at: desiredSource.invalidatedAt ?? null,
        };
        const existing = state.sources.find((item: AnyRecord) => item.id === desiredSource.id && item.scope_id === scopeId);
        if (existing) Object.assign(existing, row);
        else state.sources.push(row);
      }
      for (const desiredClaim of desiredClaims) {
        const row: AnyRecord = {
          id: desiredClaim.id,
          scope_id: scopeId,
          statement: desiredClaim.statement,
          status: desiredClaim.status,
          source_version: desiredClaim.sourceVersion,
          source_digest: desiredClaim.sourceDigest,
          source_refs_json: JSON.stringify(desiredClaim.sources),
          valid_from: desiredClaim.validFrom ?? null,
          valid_until: desiredClaim.validUntil ?? null,
          invalidated_at: desiredClaim.invalidatedAt ?? null,
          created_at: desiredClaim.createdAt,
          updated_at: desiredClaim.updatedAt,
        };
        const existing = state.claims.find((item: AnyRecord) => item.id === desiredClaim.id && item.scope_id === scopeId);
        if (existing) Object.assign(existing, row);
        else state.claims.push(row);
      }
      const receipt = { command: clone(command), status: 'persisted' };
      commands.set(commandId, receipt);
      return clone(receipt);
    },
    async trash({ commandId, receiptId, scopeId, claimId, command }: AnyRecord) {
      if (commands.has(commandId)) return clone(commands.get(commandId));
      writes++;
      state.receipts.push({ id: receiptId, scopeId, status: 'trashed', targets: [{ table: 'claims', id: claimId }] });
      const receipt = { command: clone(command), status: 'trashed' };
      commands.set(commandId, receipt);
      return clone(receipt);
    },
  };
  return { state, port, writes: () => writes, commands };
}

const request = (overrides: AnyRecord = {}): MemoryCommand => ({
  scopeId: 'r1', claimId: 'candidate', kind: 'confirm', now, commandId: 'cmd-1', ...overrides,
}) as MemoryCommand;

test('projects only current scoped canonical sources and claims with explicit provenance', async () => {
  const f = fixture();
  const adapter = createMemoryPersistenceAdapter(f.port);
  const snapshot = await adapter.readScopedMemory({ scopeId: 'r1', now });
  assert.deepEqual(snapshot.scopes, [{ id: 'r1', state: 'active' }]);
  assert.deepEqual(snapshot.sources.map((source) => [source.id, source.sourceVersion, source.sourceDigest]), [['e1', 'v1', 'digest-e1']]);
  assert.deepEqual(snapshot.claims.map((claim) => [claim.id, claim.sources[0]!.sourceId, claim.sources[0]!.sourceVersion, claim.sources[0]!.sourceDigest]), [['candidate', 'e1', 'v1', 'digest-e1'], ['confirmed', 'e1', 'v1', 'digest-e1']]);
  assert.equal('database' in adapter, false);
  assert.equal('store' in adapter, false);
  assert.equal('readMemoryScope' in adapter, false);
});

test('rejects a canonical scope that leaks another scope', async () => {
  const f = fixture();
  const original = f.port.readMemoryScope;
  f.port.readMemoryScope = async (scope: AnyRecord) => {
    const result = await original(scope);
    result.sources.push(clone(f.state.sources[1]));
    return result;
  };
  await assert.rejects(createMemoryPersistenceAdapter(f.port).readScopedMemory({ scopeId: 'r1', now }), { code: 'CANONICAL_PROJECTION_INVALID' });
});

test('fails closed when canonical sources omit a provenance field', async () => {
  const f = fixture();
  delete f.state.sources[0].source_digest;
  await assert.rejects(createMemoryPersistenceAdapter(f.port).readScopedMemory({ scopeId: 'r1', now }), { code: 'CANONICAL_PROJECTION_INVALID' });
});

test('fails closed on malformed scoped lifecycle receipts instead of treating them as visible', async () => {
  const f = fixture();
  f.state.receipts.push({ id: 'bad', scopeId: 'r1', status: 'trashed', targets: [] });
  await assert.rejects(createMemoryPersistenceAdapter(f.port).readScopedMemory({ scopeId: 'r1', now }), { code: 'CANONICAL_PROJECTION_INVALID' });
});

test('persists a validated confirm once and returns the native idempotency receipt on retry', async () => {
  const f = fixture();
  const adapter = createMemoryPersistenceAdapter(f.port);
  assert.deepEqual(await adapter.execute(request()), { command: request(), status: 'persisted' });
  assert.equal(f.state.claims.find((row: AnyRecord) => row.id === 'candidate').status, 'confirmed');
  assert.deepEqual(await adapter.execute(request()), { command: request(), status: 'persisted' });
  assert.equal(f.writes(), 1);
});

test('persists typed edit, archive and supersede commands only after core transition validation', async () => {
  const f = fixture();
  const adapter = createMemoryPersistenceAdapter(f.port);
  Object.assign(f.state.sources[0], { source_version: 'v2', source_digest: 'digest-e1-v2' });
  await adapter.execute(request({ kind: 'edit', commandId: 'cmd-edit', statement: '她现在喜欢散步', sourceVersion: 'v2', sourceDigest: 'digest-candidate-v2', sources: [{ sourceId: 'e1', sourceVersion: 'v2', sourceDigest: 'digest-e1-v2' }] }));
  assert.equal(f.state.claims.find((row: AnyRecord) => row.id === 'candidate').status, 'needs_review');
  await adapter.execute(request({ kind: 'archive', commandId: 'cmd-archive' }));
  assert.equal(f.state.claims.find((row: AnyRecord) => row.id === 'candidate').status, 'archived');

  const second = fixture();
  const secondAdapter = createMemoryPersistenceAdapter(second.port);
  await secondAdapter.execute(request({ commandId: 'cmd-confirm-replacement' }));
  await secondAdapter.execute(request({ claimId: 'confirmed', kind: 'supersede', replacementClaimId: 'candidate', commandId: 'cmd-supersede' }));
  assert.equal(second.state.claims.find((row: AnyRecord) => row.id === 'confirmed').status, 'superseded');
});

test('routes delete through a receipt and keeps that claim out of scoped reads', async () => {
  const f = fixture();
  const adapter = createMemoryPersistenceAdapter(f.port);
  const result = await adapter.execute(request({ claimId: 'confirmed', kind: 'delete', commandId: 'cmd-delete', receiptId: 'receipt-delete' }));
  assert.equal(result.status, 'trashed');
  const snapshot = await adapter.readScopedMemory({ scopeId: 'r1', now });
  assert.deepEqual(snapshot.claims.map((claim) => claim.id), ['candidate']);
  const search = await adapter.searchMemory({ scopeId: 'r1', now, query: '散步' });
  assert.deepEqual(search.hits, []);
});

test('rejects a delete without a lifecycle receipt before native mutation', async () => {
  const f = fixture();
  await assert.rejects(createMemoryPersistenceAdapter(f.port).execute(request({ claimId: 'confirmed', kind: 'delete', commandId: 'cmd-no-receipt' })), { code: 'RECEIPT_ID_REQUIRED' });
  assert.equal(f.writes(), 0);
});

test('rejects duplicate or sparse edit refs before any port call, leaving the projection readable', async () => {
  const ref = { sourceId: 'e1', sourceVersion: 'v1', sourceDigest: 'digest-e1' };
  for (const sources of [[ref, { ...ref }], [ref, { ...ref, sourceVersion: 'v2' }], Array(1), [ref, , ref]]) {
    const f = fixture();
    const initial = clone(f.state);
    let lookups = 0;
    f.port.lookupMemoryCommand = async () => { lookups++; };
    const adapter = createMemoryPersistenceAdapter(f.port);
    const edit = request({ kind: 'edit', statement: 'Updated', sourceVersion: 'v2', sources });
    await assert.rejects(adapter.execute(edit), { code: 'COMMAND_INVALID' });
    assert.equal(lookups, 0);
    assert.equal(f.writes(), 0);
    assert.deepEqual(f.state, initial);
    assert.equal((await adapter.readScopedMemory({ scopeId: 'r1', now })).claims.length, 2);
  }
});

test('rejects duplicate historical refs inside a single persisted claim', async () => {
  const f = fixture();
  const row = f.state.claims[1];
  const [ref] = JSON.parse(row.source_refs_json);
  row.source_refs_json = JSON.stringify([ref, ref]);
  await assert.rejects(createMemoryPersistenceAdapter(f.port).readScopedMemory({ scopeId: 'r1', now }), { code: 'CANONICAL_PROJECTION_INVALID' });
});

test('external source writer explicitly rebuilds the disposable lexical index after a source edit', async () => {
  const f = fixture();
  const adapter = createMemoryPersistenceAdapter(f.port);
  assert.deepEqual((await adapter.searchMemory({ scopeId: 'r1', now, query: '散步' })).hits.map((row) => row.claimId), ['confirmed']);
  Object.assign(f.state.sources[0], { content: '晚饭后喝茶', source_version: 'v2', source_digest: 'digest-e1-v2' });
  Object.assign(f.state.claims[1], {
    statement: '她喜欢喝茶', source_version: 'v2', source_digest: 'digest-confirmed-v2',
    source_refs_json: JSON.stringify([{ sourceId: 'e1', sourceVersion: 'v2', sourceDigest: 'digest-e1-v2' }]),
  });
  await adapter.rebuildLexicalIndex({ scopeId: 'r1', now });
  assert.deepEqual((await adapter.searchMemory({ scopeId: 'r1', now, query: '散步' })).hits, []);
  assert.deepEqual((await adapter.searchMemory({ scopeId: 'r1', now, query: '喝茶' })).hits.map((row) => row.claimId), ['confirmed']);
});

for (const [table, id] of [['sources', 'e1'], ['claims', 'confirmed'], ['scopes', 'r1']]) {
  test(`rejects purged receipt with retained ${table} target before projecting active data`, async () => {
    const f = fixture();
    f.state.receipts.push({ id: 'purged', scopeId: 'r1', status: 'purged', targets: [{ table, id }] });
    const adapter = createMemoryPersistenceAdapter(f.port);
    await assert.rejects(adapter.readScopedMemory({ scopeId: 'r1', now }), { code: 'CANONICAL_PROJECTION_INVALID' });
    await assert.rejects(adapter.searchMemory({ scopeId: 'r1', now, query: '散步' }), { code: 'CANONICAL_PROJECTION_INVALID' });
  });
}

for (const targets of [
  [{ table: 'unknown', id: 'e1' }],
  [{ table: 'scopes', id: 'r2' }],
  [{ table: 'sources', id: 'e1' }, { table: 'sources', id: 'e1' }],
]) {
  test(`rejects semantically invalid receipt targets ${JSON.stringify(targets)}`, async () => {
    const f = fixture();
    f.state.receipts.push({ id: 'invalid-targets', scopeId: 'r1', status: 'restored', targets });
    await assert.rejects(createMemoryPersistenceAdapter(f.port).readScopedMemory({ scopeId: 'r1', now }), { code: 'CANONICAL_PROJECTION_INVALID' });
  });
}

test('validates every receipt even after an earlier receipt hides the scope', async () => {
  const f = fixture();
  f.state.receipts.push(
    { id: 'hidden', scopeId: 'r1', status: 'trashed', targets: [{ table: 'scopes', id: 'r1' }] },
    { id: 'invalid', scopeId: 'r1', status: 'success', targets: [{ table: 'claims', id: 'confirmed' }] },
  );
  await assert.rejects(createMemoryPersistenceAdapter(f.port).readScopedMemory({ scopeId: 'r1', now }), { code: 'CANONICAL_PROJECTION_INVALID' });
});

test('allows historical purged targets only when physically absent', async () => {
  const f = fixture();
  f.state.receipts.push({ id: 'purged', scopeId: 'r1', status: 'purged', targets: [{ table: 'claims', id: 'old-removed' }] });
  assert.equal((await createMemoryPersistenceAdapter(f.port).searchMemory({ scopeId: 'r1', now, query: '散步' })).hits.length, 1);
});

for (const stage of ['lookupMemoryCommand', 'persistMemoryCommand', 'trash']) {
  for (const mutation of ['malformed', 'scope', 'claim', 'commandId', 'kind', 'now', 'status', 'payload']) {
    test(`${stage} rejects ${mutation} success receipt`, async () => {
      const f = fixture();
      const command = request(stage === 'trash' ? { kind: 'delete', receiptId: 'delete-1' } : { kind: 'edit', statement: '喝茶', sourceVersion: 'v2' });
      const wrong: AnyRecord = clone(command);
      if (mutation === 'scope') wrong.scopeId = 'r2';
      if (mutation === 'claim') wrong.claimId = 'foreign';
      if (mutation === 'commandId') wrong.commandId = 'unrelated';
      if (mutation === 'kind') wrong.kind = 'archive';
      if (mutation === 'now') wrong.now = '2026-09-11T00:00:00.000Z';
      if (mutation === 'payload') {
        if (stage === 'trash') wrong.receiptId = 'other';
        else wrong.statement = 'other';
      }
      f.port[stage] = async () => mutation === 'malformed' ? {} : { command: wrong, status: mutation === 'status' ? 'deleting' : stage === 'trash' ? 'trashed' : 'persisted' };
      await assert.rejects(createMemoryPersistenceAdapter(f.port).execute(command), { code: 'COMMAND_RECEIPT_INVALID' });
      assert.equal(f.writes(), 0);
    });
  }
}

for (const kind of ['confirm', 'edit', 'archive', 'supersede']) {
  test(`rejects ${kind} success without the requested canonical transition`, async () => {
    const f = fixture();
    const command = request({
      kind,
      ...(kind === 'edit' ? { statement: '喝茶', sourceVersion: 'v2' } : {}),
      ...(kind === 'archive' || kind === 'supersede' ? { claimId: 'confirmed' } : {}),
      ...(kind === 'supersede' ? { replacementClaimId: 'candidate' } : {}),
    });
    if (kind === 'supersede') f.state.claims[0].status = 'confirmed';
    f.port.persistMemoryCommand = async ({ command: sent }: AnyRecord) => ({ command: sent, status: 'persisted' });
    await assert.rejects(createMemoryPersistenceAdapter(f.port).execute(command), { code: 'COMMAND_NOT_APPLIED' });
  });
}

test('rejects a writer that changes status but omits the requested edited text/provenance', async () => {
  const f = fixture();
  const persist = f.port.persistMemoryCommand;
  f.port.persistMemoryCommand = async (input: AnyRecord) => {
    const result = await persist(input);
    f.state.claims[0].statement = 'old text';
    return result;
  };
  await assert.rejects(createMemoryPersistenceAdapter(f.port).execute(request({ kind: 'edit', statement: '喝茶', sourceVersion: 'v2' })), { code: 'COMMAND_NOT_APPLIED' });
});

test('a writer cannot replace historical refs in place and validate against its own replacement', async () => {
  const f = fixture();
  f.state.sources.push({ ...clone(f.state.sources[0]), id: 'other' });
  const persist = f.port.persistMemoryCommand;
  f.port.persistMemoryCommand = async (input: AnyRecord) => {
    // The other source is itself eligible. Only comparing to the original intent catches this.
    input.desiredClaims[0].sources[0].sourceId = 'other';
    return persist(input);
  };
  await assert.rejects(createMemoryPersistenceAdapter(f.port).execute(request()), { code: 'COMMAND_NOT_APPLIED' });
  assert.equal(f.writes(), 1);
});

test('mutating writer arguments cannot redefine the expected command or delete receipt', async () => {
  for (const stage of ['persistMemoryCommand', 'trash']) {
    const f = fixture();
    const command = request(stage === 'trash' ? { kind: 'delete', receiptId: 'delete-1' } : {});
    const original = clone(command);
    const write = f.port[stage];
    f.port[stage] = async (input: AnyRecord) => {
      input.command.commandId = 'rewritten';
      return write(input);
    };
    await assert.rejects(createMemoryPersistenceAdapter(f.port).execute(command), { code: 'COMMAND_RECEIPT_INVALID' });
    assert.deepEqual(command, original);
  }
});

for (const lifecycle of ['absent', 'wrong-id', 'wrong-target', 'deleting', 'restored']) {
  test(`rejects delete success with ${lifecycle} canonical lifecycle receipt`, async () => {
    const f = fixture();
    const command = request({ kind: 'delete', receiptId: 'delete-1' });
    f.port.trash = async () => {
      if (lifecycle !== 'absent') {
        f.state.receipts.push({
          id: lifecycle === 'wrong-id' ? 'other' : 'delete-1',
          scopeId: 'r1',
          status: ['deleting', 'restored'].includes(lifecycle) ? lifecycle : 'trashed',
          targets: [{ table: 'claims', id: lifecycle === 'wrong-target' ? 'confirmed' : 'candidate' }],
        });
      }
      return { command, status: 'trashed' };
    };
    await assert.rejects(createMemoryPersistenceAdapter(f.port).execute(command), { code: 'COMMAND_NOT_APPLIED' });
  });
}

test('retry fails closed when a stored receipt has no matching current claim transition', async () => {
  const f = fixture();
  f.port.lookupMemoryCommand = async () => ({ command: request(), status: 'persisted' });
  await assert.rejects(createMemoryPersistenceAdapter(f.port).execute(request()), { code: 'COMMAND_NOT_APPLIED' });
  assert.equal(f.writes(), 0);
});

test('delete retry verifies receipt and stays idempotent', async () => {
  const f = fixture();
  const adapter = createMemoryPersistenceAdapter(f.port);
  const command = request({ kind: 'delete', receiptId: 'delete-1' });
  assert.deepEqual(await adapter.execute(command), { command, status: 'trashed' });
  assert.deepEqual(await adapter.execute(command), { command, status: 'trashed' });
  assert.equal(f.writes(), 1);
});

test('external source deletion and explicit rebuild remove indexed claims', async () => {
  const f = fixture();
  const adapter = createMemoryPersistenceAdapter(f.port);
  await adapter.searchMemory({ scopeId: 'r1', now, query: '散步' });
  f.state.receipts.push({ id: 'source-delete', scopeId: 'r1', status: 'trashed', targets: [
    { table: 'sources', id: 'e1' }, { table: 'claims', id: 'candidate' }, { table: 'claims', id: 'confirmed' },
  ] });
  await adapter.rebuildLexicalIndex({ scopeId: 'r1', now });
  assert.deepEqual((await adapter.searchMemory({ scopeId: 'r1', now, query: '散步' })).hits, []);
});

test('fails closed before reads or writes when the native canonical port is unavailable', async () => {
  const adapter = createMemoryPersistenceAdapter();
  await assert.rejects(adapter.readScopedMemory({ scopeId: 'r1', now }), { code: 'PERSISTENCE_UNAVAILABLE' });
  await assert.rejects(adapter.execute(request()), { code: 'PERSISTENCE_UNAVAILABLE' });
});

test('retains persisted historical provenance when the current source mutates', async () => {
  const f = fixture();
  const adapter = createMemoryPersistenceAdapter(f.port);
  Object.assign(f.state.sources[0], { content: '晚饭后喝茶', source_version: 'v2', source_digest: 'digest-e1-v2' });
  const snapshot = await adapter.readScopedMemory({ scopeId: 'r1', now });
  assert.deepEqual(snapshot.claims.find((claim) => claim.id === 'confirmed')!.sources, [{ sourceId: 'e1', sourceVersion: 'v1', sourceDigest: 'digest-e1' }]);
});

test('source drift makes the confirmed historical claim ineligible after reload and exposes a non-leaking hint', async () => {
  const f = fixture();
  const adapter = createMemoryPersistenceAdapter(f.port);
  Object.assign(f.state.sources[0], { content: '晚饭后喝茶', source_version: 'v2', source_digest: 'digest-e1-v2' });
  const result = await adapter.searchMemory({ scopeId: 'r1', now, query: '散步' });
  assert.deepEqual(result.hits, []);
  assert.deepEqual(result.staleHints, [{
    claimId: 'confirmed',
    status: 'confirmed',
    blockers: [
      { code: 'source-version-mismatch', sourceId: 'e1' },
      { code: 'source-digest-mismatch', sourceId: 'e1' },
    ],
  }]);
});

test('read-only diagnostics re-read live sources and respect lifecycle receipts without a writer', async () => {
  const f = fixture();
  const adapter = createMemoryPersistenceAdapter({ readMemoryScope: f.port.readMemoryScope });
  const scoped = { scopeId: 'r1', now };
  const input = { ...scoped, claimId: 'confirmed' };
  await adapter.rebuildLexicalIndex(scoped);
  assert.deepEqual(await adapter.explainMemoryEligibility(input), { claimId: 'confirmed', eligible: true, blockers: [] });
  assert.deepEqual(await adapter.previewMemoryReconciliation(scoped), []);
  const pending = await adapter.pendingClaims(scoped);
  assert.deepEqual(pending.map((row) => row.id), ['candidate']);
  const manual = { ...scoped, selection: pending[0]!.sources };
  assert.equal((await adapter.selectEvidence(manual))[0]!.sourceId, 'e1');
  f.state.sources[0].source_digest = 'changed';
  const before = clone(f.state);
  const blockers = [{ code: 'source-digest-mismatch', sourceId: 'e1' }];
  await assert.rejects(adapter.selectEvidence(manual), /Invalid selected source/);
  assert.equal((await adapter.searchEvidence({ ...scoped, query: '散步' }))[0]!.sourceDigest, 'changed');
  assert.deepEqual(await adapter.explainMemoryEligibility(input), { claimId: 'confirmed', eligible: false, blockers });
  assert.deepEqual(await adapter.previewMemoryReconciliation(scoped), [
    { claimId: 'candidate', from: 'candidate', to: 'needs_review', blockers },
    { claimId: 'confirmed', from: 'confirmed', to: 'needs_review', blockers },
  ]);
  assert.deepEqual(f.state, before);
  const hide = (table: string, id: string) => f.state.receipts.push({ id: `hide-${id}`, scopeId: 'r1', status: 'trashed', targets: [{ table, id }] });
  hide('sources', 'e1');
  assert.deepEqual(await adapter.searchEvidence({ ...scoped, query: '散步' }), []);
  assert.deepEqual((await adapter.explainMemoryEligibility(input)).blockers, [{ code: 'source-unavailable', sourceId: 'e1' }]);
  hide('claims', 'confirmed');
  assert.deepEqual((await adapter.explainMemoryEligibility(input)).blockers, [{ code: 'claim-unavailable' }]);
  assert.deepEqual((await adapter.previewMemoryReconciliation(scoped)).map((item) => item.claimId), ['candidate']);
  hide('scopes', 'r1');
  await assert.rejects(adapter.explainMemoryEligibility(input), { code: 'SCOPE_HIDDEN' });
  await assert.rejects(adapter.previewMemoryReconciliation(scoped), { code: 'SCOPE_HIDDEN' });
});

test('diagnostics do not mask broken historical refs as a missing source', async () => {
  const f = fixture();
  const adapter = createMemoryPersistenceAdapter(f.port);
  delete f.state.claims[1].source_refs_json;
  const input = { scopeId: 'r1', now, claimId: 'confirmed' };
  await assert.rejects(adapter.explainMemoryEligibility(input), { code: 'CANONICAL_PROJECTION_INVALID' });
  await assert.rejects(adapter.previewMemoryReconciliation(input), { code: 'CANONICAL_PROJECTION_INVALID' });
  assert.equal(f.writes(), 0);
});

test('pure reconciliation after source drift moves the stale claims to review and invalidates them', async () => {
  const f = fixture();
  const adapter = createMemoryPersistenceAdapter(f.port);
  Object.assign(f.state.sources[0], { source_version: 'v2', source_digest: 'digest-e1-v2' });
  const snapshot = await adapter.readScopedMemory({ scopeId: 'r1', now });
  const reconciled = reconcileMemorySources(snapshot, { scopeId: 'r1', now });
  const claim = reconciled.claims.find((item) => item.id === 'confirmed')!;
  assert.equal(claim.status, 'needs_review');
  assert.equal(claim.invalidatedAt, now);
});

test('rejects duplicate source IDs before projection', async () => {
  const f = fixture();
  f.state.sources.push({ ...clone(f.state.sources[0]), content: 'duplicate source row' });
  await assert.rejects(createMemoryPersistenceAdapter(f.port).readScopedMemory({ scopeId: 'r1', now }), { code: 'CANONICAL_PROJECTION_INVALID' });
});

test('rejects duplicate claim IDs before projection', async () => {
  const f = fixture();
  f.state.claims.push({ ...clone(f.state.claims[0]), statement: 'duplicate claim row' });
  await assert.rejects(createMemoryPersistenceAdapter(f.port).readScopedMemory({ scopeId: 'r1', now }), { code: 'CANONICAL_PROJECTION_INVALID' });
});

test('rejects every non-opaque digest value', async () => {
  const locations = [
    (f: AnyRecord, value: unknown) => value === undefined ? delete f.state.sources[0].source_digest : f.state.sources[0].source_digest = value,
    (f: AnyRecord, value: unknown) => value === undefined ? delete f.state.claims[0].source_digest : f.state.claims[0].source_digest = value,
    (f: AnyRecord, value: unknown) => {
      const ref = { sourceId: 'e1', sourceVersion: 'v1', sourceDigest: value };
      f.state.claims[0].source_refs_json = JSON.stringify([ref]);
    },
  ];
  for (const mutate of locations) {
    for (const invalidDigest of ['', 42, {}, [], undefined]) {
      const f = fixture();
      mutate(f, invalidDigest);
      await assert.rejects(createMemoryPersistenceAdapter(f.port).readScopedMemory({ scopeId: 'r1', now }), { code: 'CANONICAL_PROJECTION_INVALID' });
    }
  }
});

test('rejects missing or malformed persisted historical source refs', async () => {
  for (const persistedRefs of [
    undefined,
    JSON.stringify([{ sourceId: 'e1', sourceVersion: 'v1' }]),
    JSON.stringify([{ sourceId: 'e1', sourceVersion: 'v1', sourceDigest: 42 }]),
    'not-json',
  ]) {
    const f = fixture();
    if (persistedRefs === undefined) delete f.state.claims[0].source_refs_json;
    else f.state.claims[0].source_refs_json = persistedRefs;
    await assert.rejects(createMemoryPersistenceAdapter(f.port).readScopedMemory({ scopeId: 'r1', now }), { code: 'CANONICAL_PROJECTION_INVALID' });
  }
});

test('rejects malformed historical refs even when a lifecycle receipt hides the claim', async () => {
  const f = fixture();
  delete f.state.claims[0].source_refs_json;
  f.state.receipts.push({ id: 'hide-claim', scopeId: 'r1', status: 'trashed', targets: [{ table: 'claims', id: 'candidate' }] });
  await assert.rejects(createMemoryPersistenceAdapter(f.port).readScopedMemory({ scopeId: 'r1', now }), { code: 'CANONICAL_PROJECTION_INVALID' });
});

/* ---------------------------------------------------------------------------
 * V2 M1: upsert_source / propose_claim / reconcile / trace
 * ------------------------------------------------------------------------- */

test('upsert_source updates and inserts sources idempotently without rewriting historical claim refs', async () => {
  const f = fixture();
  const adapter = createMemoryPersistenceAdapter(f.port);
  const historicalRefs = JSON.parse(f.state.claims[0].source_refs_json);
  const command = request({
    kind: 'upsert_source',
    commandId: 'cmd-upsert-1',
    source: { id: 'e1', content: '晚饭后喝茶', sourceVersion: 'v2', sourceDigest: 'digest-e1-v2' },
  }) as MemoryCommand;
  delete (command as AnyRecord).claimId;
  const receipt = await adapter.execute(command);
  assert.equal(receipt.status, 'persisted');
  assert.equal(f.state.sources[0].content, '晚饭后喝茶');
  assert.equal(f.state.sources[0].source_version, 'v2');
  assert.equal(f.state.sources[0].source_digest, 'digest-e1-v2');
  assert.deepEqual(JSON.parse(f.state.claims[0].source_refs_json), historicalRefs);
  assert.deepEqual(JSON.parse(f.state.claims[1].source_refs_json), historicalRefs);
  assert.deepEqual(await adapter.execute(command), receipt);
  assert.equal(f.writes(), 1);

  const insert = request({
    kind: 'upsert_source',
    commandId: 'cmd-upsert-2',
    source: { id: 'e3', content: '新观察', sourceVersion: 'v1', sourceDigest: null, validFrom: now },
  }) as MemoryCommand;
  delete (insert as AnyRecord).claimId;
  await adapter.execute(insert);
  const added = f.state.sources.find((row: AnyRecord) => row.id === 'e3');
  assert.equal(added.content, '新观察');
  assert.equal(added.source_digest, null);
  assert.equal(added.valid_from, now);
  assert.deepEqual(await adapter.execute(insert), await adapter.execute(insert));
  assert.equal(f.writes(), 2);

  // A writer that rewrites historical refs during a source update fails post-write verification.
  const g = fixture();
  const persist = g.port.persistMemoryCommand;
  g.port.persistMemoryCommand = async (input: AnyRecord) => {
    const result = await persist(input);
    g.state.claims[0].source_refs_json = JSON.stringify([{ sourceId: 'e1', sourceVersion: 'v1', sourceDigest: 'other-digest' }]);
    return result;
  };
  const tamper = request({
    kind: 'upsert_source',
    commandId: 'cmd-upsert-tamper',
    source: { id: 'e1', content: 'x', sourceVersion: 'v2', sourceDigest: 'd2' },
  }) as MemoryCommand;
  delete (tamper as AnyRecord).claimId;
  await assert.rejects(createMemoryPersistenceAdapter(g.port).execute(tamper), { code: 'COMMAND_NOT_APPLIED' });

  // A writer that acknowledges without updating the source fails post-write verification.
  const h = fixture();
  const hPersist = h.port.persistMemoryCommand;
  h.port.persistMemoryCommand = async (input: AnyRecord) => {
    const result = await hPersist(input);
    h.state.sources[0].content = 'stale instead';
    return result;
  };
  await assert.rejects(createMemoryPersistenceAdapter(h.port).execute(command), { code: 'COMMAND_NOT_APPLIED' });
});

test('upsert_source validates command shape before touching the port', async () => {
  for (const bad of [
    { kind: 'upsert_source', commandId: 'u1', scopeId: 'r1', now, source: { id: 'e1', content: 'x', sourceVersion: 'v1' } },
    { kind: 'upsert_source', commandId: 'u2', scopeId: 'r1', now, source: { id: 'e1', content: 'x', sourceVersion: 'v1', sourceDigest: '' } },
    { kind: 'upsert_source', commandId: 'u3', scopeId: 'r1', now, source: { id: 'e1', content: 'x', sourceVersion: 'v1', sourceDigest: null, validFrom: 'bad' } },
    { kind: 'upsert_source', commandId: 'u4', scopeId: 'r1', now, claimId: 'candidate', source: { id: 'e1', content: 'x', sourceVersion: 'v1', sourceDigest: null } },
    { kind: 'upsert_source', commandId: 'u5', scopeId: 'r1', now, source: { id: 'e1', content: 'x', sourceVersion: 'v1', sourceDigest: null, scopeId: 'r1' } },
  ]) {
    const f = fixture();
    let lookups = 0;
    f.port.lookupMemoryCommand = async () => { lookups++; };
    await assert.rejects(createMemoryPersistenceAdapter(f.port).execute(bad as unknown as MemoryCommand), { code: 'COMMAND_INVALID' });
    assert.equal(lookups, 0);
    assert.equal(f.writes(), 0);
  }
});

test('propose_claim persists strict candidates and grounded confirmed claims idempotently', async () => {
  const f = fixture();
  const adapter = createMemoryPersistenceAdapter(f.port);
  const base = {
    scopeId: 'r1',
    now,
    kind: 'propose_claim',
    statement: ' 她喜欢晚饭后散步 ',
    sourceVersion: 'v1',
    sourceDigest: 'new-claim-digest',
    sources: [{ sourceId: 'e1', sourceVersion: 'v1', sourceDigest: 'digest-e1' }],
  };
  const strict = { ...base, claimId: 'p-strict', commandId: 'cmd-propose-strict' } as MemoryCommand;
  const strictReceipt = await adapter.execute(strict);
  assert.equal(strictReceipt.status, 'persisted');
  const strictRow = f.state.claims.find((row: AnyRecord) => row.id === 'p-strict');
  assert.equal(strictRow.status, 'candidate');
  assert.equal(strictRow.statement, '她喜欢晚饭后散步');
  assert.equal(strictRow.created_at, now);
  assert.equal(strictRow.updated_at, now);
  assert.deepEqual(await adapter.execute(strict), strictReceipt);
  assert.equal(f.writes(), 1);
  assert.deepEqual((await adapter.searchMemory({ scopeId: 'r1', now, query: '散步' })).hits.map((row) => row.claimId), ['confirmed']);

  const grounded = { ...base, claimId: 'p-grounded', commandId: 'cmd-propose-grounded', confirmationPolicy: 'grounded' } as MemoryCommand;
  const groundedReceipt = await adapter.execute(grounded);
  assert.equal(groundedReceipt.status, 'persisted');
  assert.equal(f.state.claims.find((row: AnyRecord) => row.id === 'p-grounded').status, 'confirmed');
  assert.deepEqual(await adapter.execute(grounded), groundedReceipt);
  assert.equal(f.writes(), 2);
  assert.deepEqual(
    (await adapter.searchMemory({ scopeId: 'r1', now, query: '散步' })).hits.map((row) => row.claimId),
    ['confirmed', 'p-grounded'],
  );

  // Grounded is fail-closed when the live gate rejects the claim.
  Object.assign(f.state.sources[0], { source_version: 'v2', source_digest: 'digest-e1-v2' });
  const blocked = { ...base, claimId: 'p-blocked', commandId: 'cmd-propose-blocked', confirmationPolicy: 'grounded' } as MemoryCommand;
  await assert.rejects(adapter.execute(blocked), /Grounded/);
  assert.equal(f.writes(), 2);
  assert.equal(f.state.claims.some((row: AnyRecord) => row.id === 'p-blocked'), false);

  // Strict remains allowed while the source is drifted, but stays a candidate and never leaks as a hint.
  const strictDrifted = { ...base, claimId: 'p-strict-drifted', commandId: 'cmd-propose-strict-drifted' } as MemoryCommand;
  await adapter.execute(strictDrifted);
  assert.equal(f.state.claims.find((row: AnyRecord) => row.id === 'p-strict-drifted').status, 'candidate');
  const driftedResult = await adapter.searchMemory({ scopeId: 'r1', now, query: '散步' });
  assert.deepEqual(driftedResult.hits, []);
  assert.ok(driftedResult.staleHints.every((hint) => hint.claimId !== 'p-strict-drifted'));
});

test('propose_claim tampering, validation and retry failure are fail-closed', async () => {
  const base = {
    scopeId: 'r1',
    now,
    kind: 'propose_claim',
    claimId: 'p1',
    statement: '新的记忆',
    sourceVersion: 'v1',
    sourceDigest: 'p1-digest',
    sources: [{ sourceId: 'e1', sourceVersion: 'v1', sourceDigest: 'digest-e1' }],
  };
  for (const bad of [
    { ...base, commandId: 'bad-1', sourceDigest: undefined },
    { ...base, commandId: 'bad-2', sources: [] },
    { ...base, commandId: 'bad-3', sources: [{ sourceId: 'e1', sourceVersion: 'v1', sourceDigest: 'digest-e1' }, { sourceId: 'e1', sourceVersion: 'v1', sourceDigest: 'digest-e1' }] },
    { ...base, commandId: 'bad-4', confirmationPolicy: 'yolo' },
    { ...base, commandId: 'bad-5', claimId: ' ' },
  ]) {
    const f = fixture();
    let lookups = 0;
    f.port.lookupMemoryCommand = async () => { lookups++; };
    await assert.rejects(createMemoryPersistenceAdapter(f.port).execute(bad as unknown as MemoryCommand), { code: 'COMMAND_INVALID' });
    assert.equal(lookups, 0);
    assert.equal(f.writes(), 0);
  }

  // A writer cannot turn a strict proposal into confirmed memory.
  const f = fixture();
  const persist = f.port.persistMemoryCommand;
  f.port.persistMemoryCommand = async (input: AnyRecord) => {
    input.desiredClaims[0].status = 'confirmed';
    return persist(input);
  };
  await assert.rejects(
    createMemoryPersistenceAdapter(f.port).execute({ ...base, commandId: 'cmd-propose-strict-tamper' } as MemoryCommand),
    { code: 'COMMAND_NOT_APPLIED' },
  );

  // A retry receipt without the proposed claim fails closed.
  const g = fixture();
  const command = { ...base, commandId: 'cmd-propose-retry-missing' } as MemoryCommand;
  g.port.lookupMemoryCommand = async () => ({ command, status: 'persisted' });
  await assert.rejects(createMemoryPersistenceAdapter(g.port).execute(command), { code: 'COMMAND_NOT_APPLIED' });
  assert.equal(g.writes(), 0);
});

test('reconcile command persists every source-driven transition idempotently and verifies post-state', async () => {
  const f = fixture();
  const adapter = createMemoryPersistenceAdapter(f.port);
  Object.assign(f.state.sources[0], { content: '晚饭后喝茶', source_version: 'v2', source_digest: 'digest-e1-v2' });
  const command = { kind: 'reconcile', scopeId: 'r1', now, commandId: 'cmd-reconcile' } as MemoryCommand;
  const receipt = await adapter.execute(command);
  assert.equal(receipt.status, 'persisted');
  for (const id of ['candidate', 'confirmed']) {
    const row = f.state.claims.find((item: AnyRecord) => item.id === id);
    assert.equal(row.status, 'needs_review');
    assert.equal(row.invalidated_at, now);
    assert.deepEqual(JSON.parse(row.source_refs_json), [{ sourceId: 'e1', sourceVersion: 'v1', sourceDigest: 'digest-e1' }]);
  }
  assert.deepEqual(await adapter.execute(command), receipt);
  assert.equal(f.writes(), 1);

  const result = await adapter.searchMemory({ scopeId: 'r1', now, query: '散步' });
  assert.deepEqual(result.hits, []);
  assert.deepEqual(result.staleHints.map((hint) => [hint.claimId, hint.status]), [
    ['candidate', 'needs_review'],
    ['confirmed', 'needs_review'],
  ]);

  // A reconcile with no drift persists a receipt without mutating rows.
  const clean = fixture();
  const cleanAdapter = createMemoryPersistenceAdapter(clean.port);
  const noop = { kind: 'reconcile', scopeId: 'r1', now, commandId: 'cmd-reconcile-noop' } as MemoryCommand;
  const before = clone(clean.state);
  const noopReceipt = await cleanAdapter.execute(noop);
  assert.equal(noopReceipt.status, 'persisted');
  assert.deepEqual(await cleanAdapter.execute(noop), noopReceipt);
  assert.equal(clean.writes(), 1);
  assert.deepEqual(clean.state, before);

  // A writer that applies only part of the reconciliation is rejected.
  const partial = fixture();
  Object.assign(partial.state.sources[0], { source_version: 'v2', source_digest: 'digest-e1-v2' });
  const partialPersist = partial.port.persistMemoryCommand;
  partial.port.persistMemoryCommand = async (input: AnyRecord) => {
    const result = await partialPersist({ ...input, desiredClaims: input.desiredClaims.slice(0, 1) });
    partial.commands.set(input.commandId, { command: clone(input.command), status: 'persisted' });
    return result;
  };
  await assert.rejects(
    createMemoryPersistenceAdapter(partial.port).execute({ ...command, commandId: 'cmd-reconcile-partial' } as MemoryCommand),
    { code: 'COMMAND_NOT_APPLIED' },
  );

  // A stored reconcile receipt with unresolved drift fails closed on retry.
  const staleRetry = fixture();
  Object.assign(staleRetry.state.sources[0], { source_version: 'v2', source_digest: 'digest-e1-v2' });
  const retryCommand = { ...command, commandId: 'cmd-reconcile-retry' } as MemoryCommand;
  staleRetry.port.lookupMemoryCommand = async () => ({ command: retryCommand, status: 'persisted' });
  await assert.rejects(createMemoryPersistenceAdapter(staleRetry.port).execute(retryCommand), { code: 'COMMAND_NOT_APPLIED' });
});

test('reconcile command rejects extra payload before touching the port', async () => {
  const f = fixture();
  let lookups = 0;
  f.port.lookupMemoryCommand = async () => { lookups++; };
  await assert.rejects(
    createMemoryPersistenceAdapter(f.port).execute({ kind: 'reconcile', scopeId: 'r1', now, commandId: 'bad-reconcile', claimId: 'x' } as unknown as MemoryCommand),
    { code: 'COMMAND_INVALID' },
  );
  assert.equal(lookups, 0);
});

test('adapter onTrace emits non-leaking command and search events only when configured', async () => {
  const f = fixture();
  const events: TraceEvent[] = [];
  const adapter = createMemoryPersistenceAdapter(f.port, { onTrace: (event) => events.push(event) });
  const command = request({ commandId: 'cmd-trace-confirm' });
  await adapter.execute(command);
  await adapter.execute(command);
  await adapter.searchMemory({ scopeId: 'r1', now, query: '散步' });
  assert.deepEqual(events.map((event) => event.type), ['command-applied', 'command-retry', 'search']);
  assert.equal(events[0]!.commandKind, 'confirm');
  assert.equal(events[2]!.hitCount, 2);
  assert.ok(!JSON.stringify(events).includes('她喜欢散步'));

  const quiet = fixture();
  const silentAdapter = createMemoryPersistenceAdapter(quiet.port);
  assert.deepEqual(await silentAdapter.execute(command), await createMemoryPersistenceAdapter(quiet.port).execute(command));
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyMemoryCommand,
  archiveUnconfirmed,
  buildMemoryIndex,
  explainMemoryEligibility,
  filterEligibleClaimIds,
  pendingClaims,
  previewMemoryReconciliation,
  reconcileMemorySources,
  searchEvidence,
  searchMemory,
  selectEvidence,
} from '../src/core/memoryCore.js';
import { isClaimRetrievable } from '../src/core/lifecycle.js';
import type {
  HistoricalSourceRef,
  MemoryClaim,
  MemoryCoreCommand,
  MemorySnapshot,
  MemorySource,
  TraceEvent,
} from '../src/core/types.js';

const now = '2026-09-09T00:00:00.000Z';
const createdAt = '2026-06-11T00:00:00.000Z';
const source = (id = 's1', patch: Record<string, unknown> = {}): MemorySource => ({
  id, scopeId: 'a', content: '周末一起散步', sourceVersion: 'v1', sourceDigest: 'digest-1', visibility: 'active', ...patch,
}) as MemorySource;
const claim = (id = 'c1', patch: Record<string, unknown> = {}): MemoryClaim => ({
  id,
  scopeId: 'a',
  statement: '周末一起散步',
  status: 'confirmed',
  sourceVersion: 'v1',
  sourceDigest: 'claim-digest',
  sources: [{ sourceId: 's1', sourceVersion: 'v1', sourceDigest: 'digest-1' }],
  visibility: 'active',
  createdAt,
  updatedAt: createdAt,
  validFrom: createdAt,
  ...patch,
}) as MemoryClaim;
const snapshot = (claims: MemoryClaim[] = [claim()], sources: MemorySource[] = [source()]): MemorySnapshot => ({
  scopes: [{ id: 'a', state: 'active' }, { id: 'b', state: 'active' }],
  claims,
  sources,
});
const search = (s: MemorySnapshot, query = '散步', index = buildMemoryIndex(s)) =>
  searchMemory(index, s, { scopeId: 'a', query, now });
const command = (kind: string, extra: Record<string, unknown> = {}) =>
  ({ kind, scopeId: 'a', claimId: 'c1', now, ...extra }) as unknown as MemoryCoreCommand;

test('only active confirmed claims enter retrieval; pending states remain reviewable', () => {
  const statuses = ['candidate', 'confirmed', 'needs_review', 'superseded', 'archived', 'trashed', 'purged'];
  const s = snapshot(statuses.map((status) => claim(status, { status })));
  assert.deepEqual(search(s).hits.map((r) => r.claimId), ['confirmed']);
  assert.deepEqual(pendingClaims(s, { scopeId: 'a', now }).map((r) => r.id), ['candidate', 'needs_review']);
  for (const patch of [{ invalidatedAt: now }, { validFrom: '2099-01-01T00:00:00.000Z' }, { validUntil: now }, { visibility: 'deleting' }, { visibility: 'trashed' }]) {
    assert.deepEqual(search(snapshot([claim('blocked', patch)])).hits, []);
  }
});

test('typed user commands confirm, edit pending review, supersede and delete without mutating input', () => {
  const s = snapshot([claim('c1', { status: 'candidate' }), claim('c2')]);
  const confirmed = applyMemoryCommand(s, command('confirm'));
  assert.equal(confirmed.claims[0]!.status, 'confirmed');
  assert.equal(s.claims[0]!.status, 'candidate');
  const edited = applyMemoryCommand(confirmed, command('edit', { statement: '周末不散步', sourceVersion: 'v2', sourceDigest: 'new-digest' }));
  assert.equal(edited.claims[0]!.status, 'needs_review');
  assert.equal(edited.claims[0]!.statement, '周末不散步');
  assert.deepEqual(search(edited).hits.map((r) => r.claimId), ['c2']);
  const superseded = applyMemoryCommand(confirmed, command('supersede', { replacementClaimId: 'c2' }));
  assert.equal(superseded.claims[0]!.status, 'superseded');
  assert.equal(superseded.claims[0]!.supersededBy, 'c2');
  const trashed = applyMemoryCommand(confirmed, command('delete'));
  assert.equal(trashed.claims[0]!.status, 'trashed');
  assert.throws(() => applyMemoryCommand(trashed, command('confirm')), /Illegal/);
  assert.throws(() => applyMemoryCommand(s, command('confirm', { scopeId: 'b' })), /scope/);
  assert.throws(() => applyMemoryCommand(confirmed, command('edit', { statement: ' ', sourceVersion: 'v2' })), /Invalid/);
});

test('unconfirmed hypotheses archive at exactly 90 days without changing confirmed or another scope', () => {
  const s = snapshot([
    claim('old', { status: 'candidate' }),
    claim('review', { status: 'needs_review' }),
    claim('recent', { status: 'candidate', createdAt: '2026-06-11T00:00:00.001Z' }),
    claim('confirmed'),
    claim('other', { status: 'candidate', scopeId: 'b' }),
  ]);
  const result = archiveUnconfirmed(s, { scopeId: 'a', now });
  assert.deepEqual(result.claims.map((c) => c.status), ['archived', 'archived', 'candidate', 'confirmed', 'candidate']);
  assert.deepEqual(result.claims[0]!.transitions!.map((t) => t.to), ['needs_review', 'archived']);
  assert.equal(s.claims[0]!.status, 'candidate');
});

test('source edits, digest changes, deletion and expired sources invalidate stale index and confirmation', () => {
  const original = snapshot();
  const index = buildMemoryIndex(original);
  for (const sources of [
    [],
    [source('s1', { sourceVersion: 'v2' })],
    [source('s1', { sourceDigest: 'changed' })],
    [source('s1', { visibility: 'trashed' })],
    [source('s1', { validUntil: now })],
    [source('s1', { scopeId: 'b' })],
  ]) {
    const changed = snapshot([claim()], sources);
    assert.deepEqual(search(changed, '散步', index).hits, []);
    assert.throws(
      () => applyMemoryCommand({ ...changed, claims: [claim('c1', { status: 'candidate' })] }, { kind: 'confirm', scopeId: 'a', claimId: 'c1', now }),
      /source/,
    );
  }
});

test('manual evidence selection is explicit, atomic, scoped and rechecks the selected version', () => {
  const s = snapshot();
  const selection: HistoricalSourceRef[] = [{ sourceId: 's1', sourceVersion: 'v1', sourceDigest: 'digest-1' }];
  const req = { scopeId: 'a', now, selection };
  const selected = selectEvidence(s, req);
  assert.equal(selected[0]!.content, '周末一起散步');
  assert.equal(selected[0]!.scopeId, 'a');
  assert.equal(selected[0]!.method, 'manual');
  assert.deepEqual(selectEvidence(s, { ...req, selection: [] }), []);
  assert.throws(() => selectEvidence(s, { ...req, scopeId: 'b' }), /source/);
  assert.throws(
    () => selectEvidence(s, { ...req, selection: [...req.selection, { sourceId: 'missing', sourceVersion: 'v1', sourceDigest: null }] }),
    /source/,
  );
  s.scopes[0]!.state = 'archived';
  assert.throws(() => selectEvidence(s, req), /scope/);
});

test('Chinese lexical matching preserves two-character, scripts, emoji and quotes without synonym inference', () => {
  const texts = ['散步', '周末 Zoom 会议', '今天🙂', '她说“别催我”', '小林喜欢咖啡', '周末不散步'];
  for (const [query, expected] of [
    ['散步', ['c0', 'c5']], ['Zoom', ['c1']], ['🙂', ['c2']], ['别催我', ['c3']],
    ['阿林', []], ['散布', []], ['漫步', []], ['火星', []], ['', []],
  ] as Array<[string, string[]]>) {
    const s = snapshot(
      texts.map((statement, i) => claim(`c${i}`, { statement })),
      [source('s1', { content: '原始证据' })],
    );
    assert.deepEqual(search(s, query).hits.map((r) => r.claimId).sort(), expected);
  }
  const result = search(snapshot()).hits[0]!;
  assert.deepEqual(result.sources, [{ sourceId: 's1', sourceVersion: 'v1', sourceDigest: 'digest-1' }]);
  assert.equal(result.sourceVersion, 'v1');
  assert.equal(result.scopeId, 'a');
  assert.ok(result.eligibilityReasons.includes('confirmed'));
  assert.equal(result.method, 'lexical');
});

test('crashed/discarded indexes rebuild from canonical state without resurrecting deleted claims', () => {
  const original = snapshot();
  const old = buildMemoryIndex(original);
  const changed = snapshot([claim('c1', { status: 'trashed' }), claim('new')]);
  assert.deepEqual(search(changed, '散步', old).hits, []);
  const rebuilt = buildMemoryIndex(changed);
  assert.deepEqual(search(changed, '散步', rebuilt).hits.map((r) => r.claimId), ['new']);
});

test('source reconciliation moves stale confirmed claims to pending and explicit refreshed edit permits reconfirmation', () => {
  const s = snapshot([claim()], [source('s1', { sourceVersion: 'v2', sourceDigest: 'd2' })]);
  const reconciled = reconcileMemorySources(s, { scopeId: 'a', now });
  assert.equal(reconciled.claims[0]!.status, 'needs_review');
  assert.equal(reconciled.claims[0]!.invalidatedAt, now);
  const edited = applyMemoryCommand(reconciled, {
    kind: 'edit',
    scopeId: 'a',
    claimId: 'c1',
    now,
    statement: '更正的记忆',
    sourceVersion: 'v2',
    sources: [{ sourceId: 's1', sourceVersion: 'v2', sourceDigest: 'd2' }],
  });
  assert.equal(edited.claims[0]!.invalidatedAt, null);
  assert.deepEqual(edited.claims[0]!.sources, [{ sourceId: 's1', sourceVersion: 'v2', sourceDigest: 'd2' }]);
  const confirmed = applyMemoryCommand(edited, { kind: 'confirm', scopeId: 'a', claimId: 'c1', now });
  assert.equal(search(confirmed, '更正').hits[0]!.claimId, 'c1');
});

test('raw evidence search returns current scoped provenance even without a confirmed claim', () => {
  const s = snapshot([], [source(), source('s2', { scopeId: 'b' }), source('s3', { visibility: 'deleting' })]);
  const results = searchEvidence(s, { scopeId: 'a', now, query: '散步' });
  assert.deepEqual(results.map((r) => r.sourceId), ['s1']);
  assert.equal(results[0]!.sourceDigest, 'digest-1');
  assert.equal(results[0]!.method, 'lexical');
  assert.equal(results[0]!.kind, 'evidence');
  assert.equal(results[0]!.scopeId, 'a');
});

test('malformed validity and missing claim provenance cannot become eligible or be confirmed', () => {
  const s = snapshot([claim('bad', { validUntil: 'not-a-date' }), claim('provenance', { sourceVersion: '' })]);
  assert.equal(isClaimRetrievable(s.claims[0]!, now), false);
  assert.equal(isClaimRetrievable(claim('start', { validFrom: now }), now), true);
  assert.equal(isClaimRetrievable(claim('end', { validUntil: now }), now), false);
  assert.equal(isClaimRetrievable(claim('marker', { invalidatedAt: '' }), now), false);
  assert.deepEqual(search(s).hits, []);
  assert.throws(
    () => selectEvidence(snapshot([], [source('s1', { validUntil: 'zzz' })]), {
      scopeId: 'a', now, selection: [{ sourceId: 's1', sourceVersion: 'v1', sourceDigest: 'digest-1' }],
    }),
    /source/,
  );
});

test('raw snapshots distinguish an explicit null digest from absent, invalid or duplicate refs', () => {
  const request = { scopeId: 'a', claimId: 'c1', now };
  const ref: HistoricalSourceRef = { sourceId: 's1', sourceVersion: 'v1', sourceDigest: null };
  const sources = [source('s1', { sourceDigest: null })];
  const good = snapshot([claim('c1', { sources: [ref] })], sources);
  assert.equal(search(good).hits.length, 1);
  const index = buildMemoryIndex(good);
  const missing = { sourceId: 's1', sourceVersion: 'v1' };
  for (const badRefs of [[], [missing], [ref, ref], [null], Array(1), [ref, ,], '[]', undefined, [{ ...ref, sourceDigest: ' ' }]]) {
    const bad = snapshot([claim('c1', { sources: badRefs })], sources);
    assert.deepEqual(search(bad, '散步', index).hits, []);
    assert.deepEqual(search(bad).hits, []);
    assert.deepEqual(filterEligibleClaimIds(bad, { ...request, ids: ['c1'] }), []);
    assert.equal(reconcileMemorySources(bad, request).claims[0]!.status, 'needs_review');
    bad.claims[0]!.status = 'candidate';
    assert.throws(() => applyMemoryCommand(bad, { ...request, kind: 'confirm' }), /source/);
    if (badRefs !== undefined) {
      assert.throws(
        () => applyMemoryCommand(good, { ...request, kind: 'edit', statement: '更新', sourceVersion: 'v2', sources: badRefs } as unknown as MemoryCoreCommand),
        /source/,
      );
    }
  }
  assert.throws(() => selectEvidence(good, { ...request, selection: [missing] as unknown as HistoricalSourceRef[] }), /source/);
  assert.equal(selectEvidence(good, { ...request, selection: [ref, ref] }).length, 1);
});

test('invalid digests and falsy invalidation markers never authorize memory or evidence', () => {
  const request = { scopeId: 'a', now, query: '散步' };
  for (const patch of [{ sourceDigest: undefined }, { sourceDigest: '' }, { sourceDigest: 7 }, { invalidatedAt: false }, { invalidatedAt: '' }]) {
    const current = source('s1', patch);
    const ref = { ...claim().sources[0]!, sourceDigest: current.sourceDigest };
    const s = snapshot([claim('c1', { sources: [ref] })], [current]);
    assert.deepEqual(search(s).hits, []);
    assert.deepEqual(searchEvidence(s, request), []);
    assert.throws(() => selectEvidence(s, { ...request, selection: [ref] }), /source/);
    assert.deepEqual(search(snapshot([claim('c1', patch)])).hits, []);
  }
});

test('ambiguous snapshot IDs fail closed even with a previously valid index', () => {
  const request = { scopeId: 'a', claimId: 'c1', now };
  const index = buildMemoryIndex(snapshot());
  for (const s of [snapshot([claim(), claim()]), snapshot([claim()], [source(), source()])]) {
    assert.throws(() => buildMemoryIndex(s), /duplicate/i);
    assert.throws(() => search(s, '散步', index), /duplicate/i);
    assert.throws(() => filterEligibleClaimIds(s, { ...request, ids: ['c1'] }), /duplicate/i);
    assert.throws(() => applyMemoryCommand(s, { ...request, kind: 'delete', receiptId: 'receipt' }), /duplicate/i);
  }
});

test('claim-only review and archival do not require a current source projection', () => {
  const request = { scopeId: 'a', now };
  const candidate = claim('c1', { status: 'candidate' });
  const partial = { scopes: snapshot().scopes, claims: [candidate] } as unknown as MemorySnapshot;
  assert.deepEqual(pendingClaims(partial, request), [candidate]);
  assert.equal(archiveUnconfirmed(partial, request).claims[0]!.status, 'archived');
  const duplicate = { ...partial, claims: [candidate, candidate] };
  assert.throws(() => pendingClaims(duplicate, request), /duplicate/i);
  assert.throws(() => archiveUnconfirmed(duplicate, request), /duplicate/i);
  assert.throws(() => pendingClaims({ ...partial, claims: [{ ...candidate, sources: [] }] }, request), /source/);
  assert.throws(() => previewMemoryReconciliation(partial, request), /source/);
});

test('a disposable index cannot copy foreign source text into a local entry', () => {
  const s = snapshot([claim()], [source('s1', { scopeId: 'b', content: 'foreign canary' })]);
  const entry = buildMemoryIndex(s).get('c1');
  assert.ok(!entry?.text.includes('foreign canary'));
  const result = search(s);
  assert.deepEqual(result.hits, []);
  assert.ok(!JSON.stringify(result.staleHints).includes('foreign canary'));
});

test('limits apply after eligibility, ordering and live text checks, even for broad matches', () => {
  const request = { scopeId: 'a', now, query: 'tea ZOOM', limit: 1 };
  const s = snapshot([
    claim('z', { sources: [{ ...claim().sources[0]!, sourceId: 's2' }] }),
    claim('a'),
    claim('0', { status: 'candidate' }),
  ], [
    source('s0', { content: 'tea zoom', validUntil: now }),
    source('s2', { content: 'TEA and Zoom' }),
    source('s1', { content: 'ＴＥＡ meeting zoom' }),
  ]);
  const index = buildMemoryIndex(s);
  const hits = searchMemory(index, s, request).hits;
  assert.deepEqual(hits.map((row) => row.claimId), ['a']);
  assert.deepEqual(searchEvidence(s, request).map((row) => row.sourceId), ['s2']);
  hits[0]!.sources[0]!.sourceVersion = 'changed-by-caller';
  assert.equal(s.claims[1]!.sources[0]!.sourceVersion, 'v1');
  s.sources[2]!.content = 'tea only'; // Simulate an external writer that failed to advance the version.
  assert.deepEqual(searchMemory(index, s, request).hits.map((row) => row.claimId), ['z']);
  s.sources.push(source('s2'));
  assert.throws(() => searchEvidence(s, request), /duplicate/i);
});

test('eligibility explanations agree with both live gates regardless of index age', () => {
  const request = { scopeId: 'a', claimId: 'c1', now };
  const index = buildMemoryIndex(snapshot());
  const cases: Array<[Record<string, unknown>, Record<string, unknown>, string | null]> = [
    [{ validFrom: now }, { validFrom: now }, null],
    [{ status: 'candidate' }, {}, 'claim-not-confirmed'],
    [{ status: 'superseded' }, {}, 'claim-not-confirmed'],
    [{ status: 'archived' }, {}, 'claim-not-confirmed'],
    [{ invalidatedAt: now }, {}, 'claim-invalidated'],
    [{ validUntil: now }, {}, 'claim-expired'],
    [{ validFrom: '2099-01-01T00:00:00.000Z' }, {}, 'claim-not-yet-valid'],
    [{ validUntil: 'bad' }, {}, 'claim-invalid-window'],
    [{ sourceDigest: 42 }, {}, 'claim-malformed'],
    [{ sources: [] }, {}, 'source-refs-invalid'],
    [{}, { validFrom: '2099-01-01T00:00:00.000Z' }, 'source-not-yet-valid'],
    [{}, { validUntil: now }, 'source-expired'],
    [{}, { validFrom: now, validUntil: now }, 'source-invalid-window'],
    [{}, { invalidatedAt: now }, 'source-invalidated'],
    [{}, { sourceDigest: undefined }, 'source-malformed'],
    [{}, { sourceVersion: 'v2' }, 'source-version-mismatch'],
    [{}, { sourceDigest: null }, 'source-digest-mismatch'],
  ];
  for (const [claimPatch, sourcePatch, code] of cases) {
    const s = snapshot([claim('c1', claimPatch)], [source('s1', sourcePatch)]);
    const result = explainMemoryEligibility(s, request);
    assert.equal(result.eligible, code === null, code ?? 'eligible');
    assert.deepEqual(result.blockers.map((issue) => issue.code), code ? [code] : []);
    assert.equal(search(s, '散步', index).hits.length > 0, result.eligible);
    assert.equal(filterEligibleClaimIds(s, { ...request, ids: ['c1'] }).length > 0, result.eligible);
  }
  assert.deepEqual(search(snapshot(), 'not a literal match').hits, []);
  assert.deepEqual(explainMemoryEligibility(snapshot(), request), { claimId: 'c1', eligible: true, blockers: [] });
});

test('multi-source diagnostics identify every affected ref in historical order without disclosing payloads', () => {
  const request = { scopeId: 'a', claimId: 'c1', now };
  const refs = ['s1', 's2', 's3', 's4', 's5'].map((sourceId) => ({ ...claim().sources[0]!, sourceId }));
  const s = snapshot([claim('c1', { sources: refs })], [
    source('s4', { scopeId: 'b', content: 'foreign canary' }),
    source('s2', { validUntil: now }),
    source('s1', { sourceVersion: 'v2', sourceDigest: 'd2' }),
    source('s5', { visibility: 'deleting', sourceVersion: 'hidden' }),
  ]);
  const before = structuredClone(s);
  const blockers = [
    { code: 'source-version-mismatch', sourceId: 's1' },
    { code: 'source-digest-mismatch', sourceId: 's1' },
    { code: 'source-expired', sourceId: 's2' },
    ...['s3', 's4', 's5'].map((sourceId) => ({ code: 'source-unavailable', sourceId })),
  ];
  assert.deepEqual(explainMemoryEligibility(s, request), { claimId: 'c1', eligible: false, blockers });
  assert.deepEqual(previewMemoryReconciliation(s, request), [{ claimId: 'c1', from: 'confirmed', to: 'needs_review', blockers }]);
  assert.deepEqual(s, before);
});

test('missing, hidden, deleted and foreign claims are indistinguishable to scoped diagnostics', () => {
  const request = { scopeId: 'a', claimId: 'c1', now };
  for (const patch of [null, { visibility: 'deleting' }, { status: 'trashed' }, { status: 'purged' }, { scopeId: 'b' }]) {
    const s = snapshot(patch ? [claim('c1', patch)] : [], []);
    assert.deepEqual(explainMemoryEligibility(s, request), { claimId: 'c1', eligible: false, blockers: [{ code: 'claim-unavailable' }] });
    assert.deepEqual(previewMemoryReconciliation(s, request), []);
    assert.deepEqual(search(s).staleHints, []);
  }
  assert.throws(() => explainMemoryEligibility(snapshot(), { ...request, claimId: ' ' }), /claim/i);
  for (const inspect of [explainMemoryEligibility, previewMemoryReconciliation]) {
    assert.throws(() => inspect(snapshot(), { ...request, now: 'yesterday' }), /Timestamp/);
    assert.throws(() => inspect(snapshot(), { ...request, scopeId: 'missing' }), /scope/);
    assert.throws(() => inspect(snapshot([claim(), claim()]), request), /duplicate/i);
  }
});

test('reconciliation preview predicts exactly the next changes, preserving old invalidations and refs', () => {
  const request = { scopeId: 'a', now };
  const s = snapshot([
    claim('one'),
    claim('two', { status: 'candidate' }),
    claim('three', { status: 'needs_review' }),
    claim('four', { status: 'needs_review', invalidatedAt: createdAt }),
    claim('five', { status: 'archived' }),
    claim('six', { invalidatedAt: createdAt }),
    claim('seven', { validUntil: now, sources: [{ ...claim().sources[0]!, sourceVersion: 'v2' }] }),
  ], [source('s1', { sourceVersion: 'v2' })]);
  const before = structuredClone(s);
  const preview = previewMemoryReconciliation(s, request);
  assert.deepEqual(preview.map((row) => [row.claimId, row.from]), [
    ['one', 'confirmed'], ['two', 'candidate'], ['three', 'needs_review'], ['six', 'confirmed'],
  ]);
  const result = reconcileMemorySources(s, request);
  assert.deepEqual(s, before);
  assert.deepEqual(result.claims.filter((row, i) => row !== s.claims[i]).map((row) => row.id), preview.map((row) => row.claimId));
  for (const { claimId, to, blockers } of preview) {
    const after = result.claims.find((row) => row.id === claimId)!;
    assert.equal(after.status, to);
    assert.equal(after.invalidatedAt, claimId === 'six' ? createdAt : now);
    assert.deepEqual(after.sources, claim().sources);
    assert.deepEqual(blockers, [{ code: 'source-version-mismatch', sourceId: 's1' }]);
  }
  assert.deepEqual(previewMemoryReconciliation(result, request), []);
  assert.deepEqual(reconcileMemorySources(result, request), result);
});

/* ---------------------------------------------------------------------------
 * V2 M1: new commands, stale hints, trace hooks
 * ------------------------------------------------------------------------- */

test('upsert_source adds and updates a source without rewriting historical claim refs', () => {
  const ref: HistoricalSourceRef = { sourceId: 's1', sourceVersion: 'v1', sourceDigest: 'digest-1' };
  const initial = snapshot([claim('c1', { sources: [ref] })], []);
  const before = JSON.stringify(initial);
  const added = applyMemoryCommand(initial, {
    kind: 'upsert_source', scopeId: 'a', now,
    source: { id: 's1', content: '初始观察', sourceVersion: 'v1', sourceDigest: 'digest-1' },
  });
  assert.equal(JSON.stringify(initial), before);
  assert.deepEqual(added.sources, [{
    id: 's1', scopeId: 'a', content: '初始观察', sourceVersion: 'v1', sourceDigest: 'digest-1',
    visibility: 'active', validFrom: null, validUntil: null, invalidatedAt: null,
  }]);
  assert.deepEqual(added.claims, initial.claims);
  assert.equal(search(added, '初始').hits[0]?.claimId, 'c1');

  const updated = applyMemoryCommand(added, {
    kind: 'upsert_source', scopeId: 'a', now,
    source: { id: 's1', content: '更新观察', sourceVersion: 'v2', sourceDigest: 'digest-2' },
  });
  assert.deepEqual(updated.claims[0]!.sources, [ref]);
  assert.equal(updated.claims[0]!.sourceVersion, 'v1');
  assert.deepEqual(search(updated, '散步').hits, []);
  assert.deepEqual(search(updated, '散步').staleHints, [{
    claimId: 'c1',
    status: 'confirmed',
    blockers: [
      { code: 'source-version-mismatch', sourceId: 's1' },
      { code: 'source-digest-mismatch', sourceId: 's1' },
    ],
  }]);

  // Fail-closed validation: explicit digest, canonical window, active scope, no foreign mutation.
  for (const bad of [
    { id: 's2', content: 'x', sourceVersion: 'v1' },
    { id: 's2', content: 'x', sourceVersion: 'v1', sourceDigest: '' },
    { id: 's2', content: ' ', sourceVersion: 'v1', sourceDigest: null },
    { id: 's2', content: 'x', sourceVersion: 'v1', sourceDigest: null, validFrom: 'bad' },
    { id: 's2', content: 'x', sourceVersion: 'v1', sourceDigest: null, validFrom: now, validUntil: now },
    { id: '', content: 'x', sourceVersion: 'v1', sourceDigest: null },
    { id: 's2', content: 'x', sourceVersion: 'v1', sourceDigest: null, scopeId: 'b' },
  ]) {
    assert.throws(() => applyMemoryCommand(initial, {
      kind: 'upsert_source', scopeId: 'a', now, source: bad,
    } as unknown as MemoryCoreCommand), /Invalid/);
  }
  assert.throws(() => applyMemoryCommand(initial, {
    kind: 'upsert_source', scopeId: 'missing', now,
    source: { id: 's1', content: 'x', sourceVersion: 'v1', sourceDigest: 'digest-1' },
  }), /scope/);
  const foreign = snapshot([claim('foreign', { scopeId: 'b', sources: [ref] })], [source('s1', { scopeId: 'b' })]);
  assert.throws(() => applyMemoryCommand(foreign, {
    kind: 'upsert_source', scopeId: 'a', now,
    source: { id: 's1', content: 'x', sourceVersion: 'v2', sourceDigest: 'digest-2' },
  }), /source scope/);
});

test('propose_claim defaults to strict and grounded requires a live-eligible claim', () => {
  const healthy = snapshot([], [source()]);
  const base = {
    kind: 'propose_claim' as const, scopeId: 'a', now, claimId: 'p1',
    statement: '新的记忆', sourceVersion: 'v1', sourceDigest: 'p1-digest',
    sources: [{ sourceId: 's1', sourceVersion: 'v1', sourceDigest: 'digest-1' }] as HistoricalSourceRef[],
  };
  const strict = applyMemoryCommand(healthy, base);
  assert.equal(strict.claims[0]!.status, 'candidate');
  assert.equal(strict.claims[0]!.createdAt, now);
  assert.equal(strict.claims[0]!.updatedAt, now);
  assert.deepEqual(healthy.claims, []);
  assert.deepEqual(search(strict, '新的记忆').hits, []);
  assert.deepEqual(search(strict, '新的记忆').staleHints, []);
  assert.throws(() => applyMemoryCommand(strict, base), /Duplicate claim ID/);

  const grounded = applyMemoryCommand(healthy, { ...base, claimId: 'p2', confirmationPolicy: 'grounded' as const });
  assert.equal(grounded.claims[0]!.status, 'confirmed');
  assert.equal(search(grounded, '新的记忆').hits.length, 1);

  for (const [sourcePatch, extra] of [
    [{ sourceVersion: 'v2' }, {}],
    [{ validUntil: now }, {}],
    [{ invalidatedAt: now }, {}],
    [{ visibility: 'deleting' }, {}],
    [{}, { validUntil: now }],
    [{}, { sources: [] }],
  ] as Array<[Record<string, unknown>, Record<string, unknown>]>) {
    const s = snapshot([], [source('s1', sourcePatch)]);
    const before = JSON.stringify(s);
    assert.throws(
      () => applyMemoryCommand(s, { ...base, claimId: 'p3', confirmationPolicy: 'grounded', ...extra } as unknown as MemoryCoreCommand),
      /Grounded|Invalid|source/,
    );
    assert.equal(JSON.stringify(s), before);
  }
});

test('reconcile command persists the same source-driven transitions as reconcileMemorySources', () => {
  const s = snapshot([
    claim('confirmed-stale', { sourceVersion: 'v1' }),
    claim('candidate-stale', { status: 'candidate' }),
    claim('review-stale', { status: 'needs_review' }),
    claim('already-invalidated', { status: 'needs_review', invalidatedAt: createdAt }),
    claim('archived', { status: 'archived' }),
  ], [source('s1', { sourceVersion: 'v2', sourceDigest: 'digest-2' })]);
  const before = structuredClone(s);
  const next = applyMemoryCommand(s, { kind: 'reconcile', scopeId: 'a', now });
  assert.deepEqual(s, before);
  assert.deepEqual(next, reconcileMemorySources(s, { scopeId: 'a', now }));
  for (const id of ['confirmed-stale', 'candidate-stale', 'review-stale']) {
    const row = next.claims.find((item) => item.id === id)!;
    assert.equal(row.status, 'needs_review');
    assert.equal(row.invalidatedAt, now);
  }
  assert.equal(next.claims.find((item) => item.id === 'already-invalidated')!.invalidatedAt, createdAt);
  assert.equal(next.claims.find((item) => item.id === 'archived')!.status, 'archived');
});

test('staleHints are scoped, visibility-filtered, non-leaking and limited to previously confirmed or reconciled states', () => {
  const drifted = [source('s1', { content: '更新观察', sourceVersion: 'v2', sourceDigest: 'digest-2' })];
  const s = snapshot([
    claim('confirmed-stale'),
    claim('reconciled-stale', { status: 'needs_review', invalidatedAt: now }),
    claim('candidate-stale', { status: 'candidate' }),
    claim('needs-review-unmarked', { status: 'needs_review' }),
    claim('trashed-stale', { status: 'trashed' }),
    claim('purged-stale', { status: 'purged' }),
    claim('hidden-stale', { visibility: 'deleting' }),
    claim('foreign-stale', { scopeId: 'b' }),
    claim('unrelated-statement', { statement: '其他内容' }),
  ], drifted);
  const result = search(s, '散步');
  assert.deepEqual(result.hits, []);
  assert.deepEqual(result.staleHints, [
    {
      claimId: 'confirmed-stale',
      status: 'confirmed',
      blockers: [
        { code: 'source-version-mismatch', sourceId: 's1' },
        { code: 'source-digest-mismatch', sourceId: 's1' },
      ],
    },
    {
      claimId: 'reconciled-stale',
      status: 'needs_review',
      blockers: [
        { code: 'claim-not-confirmed' },
        { code: 'claim-invalidated' },
        { code: 'source-version-mismatch', sourceId: 's1' },
        { code: 'source-digest-mismatch', sourceId: 's1' },
      ],
    },
  ]);
  for (const hint of result.staleHints) {
    assert.deepEqual(Object.keys(hint).sort(), ['blockers', 'claimId', 'status']);
    for (const blocker of hint.blockers) {
      assert.ok(Object.keys(blocker).every((key) => key === 'code' || key === 'sourceId'));
    }
  }
  // Expired confirmed claims are stale as well.
  const expired = snapshot([claim('expired', { validUntil: now })], [source()]);
  assert.deepEqual(search(expired, '散步').staleHints, [{
    claimId: 'expired', status: 'confirmed', blockers: [{ code: 'claim-expired' }],
  }]);
  // Non-matching queries do not reveal stale memory.
  assert.deepEqual(search(s, '不存在').staleHints, []);
});

test('trace hooks emit non-leaking events only when a sink is provided', () => {
  const s = snapshot([claim(), claim('candidate', { status: 'candidate' })], [source('s1', { sourceVersion: 'v2', sourceDigest: 'digest-2' })]);
  const events: TraceEvent[] = [];
  const result = searchMemory(buildMemoryIndex(s), s, { scopeId: 'a', query: '散步', now, onTrace: (event) => events.push(event) });
  assert.equal(result.hits.length, 0);
  assert.equal(events[0]?.type, 'search');
  assert.equal(events[0]?.hitCount, 0);
  assert.equal(events[0]?.staleHintCount, 1);
  assert.equal(events[1]?.type, 'stale-hint');
  assert.equal(events[1]?.claimId, 'c1');
  assert.deepEqual(events[1]?.blockerCodes, ['source-version-mismatch', 'source-digest-mismatch']);
  assert.ok(!JSON.stringify(events).includes('周末一起散步'));

  const reconcileEvents: TraceEvent[] = [];
  reconcileMemorySources(s, { scopeId: 'a', now, onTrace: (event) => reconcileEvents.push(event) });
  assert.equal(reconcileEvents[0]?.type, 'reconcile');
  assert.equal(reconcileEvents[0]?.changeCount, 2);
  assert.equal(reconcileEvents.filter((event) => event.type === 'reconcile-change').length, 2);
  assert.ok(!JSON.stringify(reconcileEvents).includes('周末一起散步'));

  // No sink: identical results, no observer required.
  assert.deepEqual(searchMemory(buildMemoryIndex(s), s, { scopeId: 'a', query: '散步', now }), result);
});

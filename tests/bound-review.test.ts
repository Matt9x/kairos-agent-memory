import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startMcpClient } from '../examples/clients/mcp.js';
import test, { type TestContext } from 'node:test';
import { WorkspaceMemoryService, type ReconcileInput } from '../src/workspace/memoryService.js';

const original = { claimId: 'q', statement: 'quota is three', sources: ['file:quota.ts', 'file:limit.ts'] };
const proposed = { claimId: 'q', statement: 'quota is four' };

async function fixture(t: TestContext, requireReview = false) {
  const repoRoot = mkdtempSync(join(tmpdir(), 'kairos-bound-'));
  const traces: unknown[] = [];
  const sessions: WorkspaceMemoryService[] = [];
  const open = (scopeId = 'base') => {
    const service = new WorkspaceMemoryService({ repoRoot, scopeId, requireReview,
      onTrace: event => traces.push(event) });
    sessions.push(service);
    return service;
  };
  t.after(() => {
    for (const session of sessions) session.close();
    rmSync(repoRoot, { recursive: true, force: true });
  });
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repoRoot, stdio: 'pipe' });
  git('init', '-q');
  git('config', 'core.autocrlf', 'false');
  const write = (n: number) => writeFileSync(join(repoRoot, 'quota.ts'), 'export const quota = ' + n + ';\n');
  write(3);
  writeFileSync(join(repoRoot, 'limit.ts'), 'export const limit = 10;\n');
  git('add', 'quota.ts', 'limit.ts');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'initial');
  const s = open();
  await s.remember(original);
  write(4);
  return { s, open, write, traces, repoRoot };
}

test('a returned symbol can restore a source projection but cannot clear a claim sent to review', async t => {
  const { s, open, repoRoot } = await fixture(t, true);
  const file = join(repoRoot, 'limit.ts');
  const show = () => writeFileSync(file, 'export function limit(){ return 10; }\n');
  const hide = () => writeFileSync(file, 'export function other(){ return 10; }\n');
  show();
  const claimId = 'projected';
  const statement = 'boundary evidence is ten';
  await s.remember({ claimId, statement, sources: ['symbol:limit.ts#limit'] });
  const available = async (service: WorkspaceMemoryService) =>
    (await service.recall({ query: 'boundary' })).hits.some(h => h.claimId === claimId);
  assert.equal(await available(s), true);
  hide();
  assert.equal(await available(s), false);
  assert.equal(s.inspect(claimId).claim?.status, 'confirmed');
  show();
  assert.equal(await available(s), true);
  hide();
  await s.reconcile({ mode: 'apply' });
  assert.equal(s.inspect(claimId).claim?.status, 'needs_review');
  s.close();
  show();
  const again = open();
  assert.equal(await available(again), false);
  assert.ok(again.inspect(claimId).claim?.invalidatedAt);
  const { reviewId } = await again.reconcile({ mode: 'review', claimId, statement });
  await again.reconcile({ mode: 'refresh', reviewId, claimId, statement });
  assert.equal(await available(again), true);
});

test('review is read-only; diagnostics label cached eligibility, default recall rechecks the workspace', async t => {
  const { s, traces } = await fixture(t);
  const snapshot = s.store.readMemoryScope({ scopeId: s.scopeId });
  const review = await s.reconcile({ mode: 'review', ...proposed });
  assert.match(review.reviewId!, /^review-v1-[0-9a-f]{64}$/);
  assert.deepEqual(review.evidence, { required: original.sources, added: [], removed: [] });
  assert.deepEqual(s.store.readMemoryScope({ scopeId: s.scopeId }), snapshot);
  const cached = s.explain('q');
  assert.equal(cached.eligible, true);
  assert.equal(cached.observation.basis, 'stored_projection');
  assert.equal(cached.nextActions[0]?.action, 'sync_before_use');
  assert.equal(s.status().observation.lastSyncAt, null);
  assert.equal(s.inspect('q').observation.basis, 'stored_projection');
  assert.equal(s.doctor({ sync: false }).observation.basis, 'stored_projection');
  const bypass = await s.recall({ query: 'quota', autoSync: false });
  assert.equal(bypass.observation.basis, 'stored_projection');
  assert.ok(!bypass.nextActions.some(a => a.action === 'use_hits'));
  const fresh = await s.recall({ query: 'quota' });
  assert.equal(fresh.observation.basis, 'workspace_sync');
  assert.equal(fresh.hits.length, 0);
  assert.equal(fresh.staleHints[0]?.claimId, 'q');
  assert.ok(s.explain('q').observation.lastSyncAt);
  const diagnostics = JSON.stringify([review, cached, fresh.staleHints, traces]);
  assert.doesNotMatch(diagnostics, /quota is three|quota is four|sourceDigest|sourceVersion|export const/);
});

test('confirmation checks claim, scope, current source and proposed text; stale review writes no commands', async t => {
  const { s, write, open } = await fixture(t, true);
  await assert.rejects(s.reconcile({ mode: 'refresh', ...proposed }), { code: 'REVIEW_REQUIRED' });
  await assert.rejects(s.reconcile({ mode: 'review', claimId: 'q' }), { code: 'STATEMENT_REQUIRED' });
  const { reviewId } = await s.reconcile({ mode: 'review', ...proposed });
  const confirm = { mode: 'refresh', ...proposed, reviewId, commandId: 'verify' } as const;
  const other = open('other');
  await other.remember(original);
  await assert.rejects(other.reconcile(confirm), { code: 'REVIEW_CHANGED' });
  await assert.rejects(s.reconcile({ ...confirm, statement: 'quota is different' }), { code: 'REVIEW_CHANGED' });
  await assert.rejects(s.reconcile({ ...confirm, sources: ['file:quota.ts'], reason: 'changed' }), { code: 'REVIEW_CHANGED' });
  write(5);
  await assert.rejects(s.reconcile(confirm), { code: 'REVIEW_CHANGED' });
  assert.equal(s.inspect('q').claim?.statement, original.statement);
  assert.equal(s.store.lookupMemoryCommand({ scopeId: s.scopeId, commandId: 'verify:edit' }), undefined);
  const later = await s.reconcile({ mode: 'review', ...proposed });
  await open().reconcile({ mode: 'archive', claimId: 'q' });
  await assert.rejects(s.reconcile({ ...confirm, reviewId: later.reviewId }), { code: 'CLAIM_NOT_REFRESHABLE' });
});

test('source shrink requires explicit diff and reason; verified revision survives reopen and hides on delete', async t => {
  const { s, open, traces } = await fixture(t);
  const input = { ...proposed, sources: ['file:quota.ts'] };
  await assert.rejects(s.reconcile({ mode: 'refresh', ...input }), { code: 'REVIEW_REQUIRED' });
  for (const sources of [[], ['file:quota.ts', 'file:quota.ts'], ['file:../escape']]) {
    await assert.rejects(s.reconcile({ mode: 'review', ...input, sources }), { code: 'INVALID_ARGUMENT' });
  }
  const review = await s.reconcile({ mode: 'review', ...input });
  assert.deepEqual(review.evidence?.removed, ['file:limit.ts']);
  const request = { mode: 'refresh', ...input, reviewId: review.reviewId, commandId: 'step' } as const;
  await assert.rejects(s.reconcile(request), { code: 'REASON_REQUIRED' });
  const command = { ...request, reason: 'limit is no longer a precondition' };
  const result = await s.reconcile(command);
  assert.equal(result.reviewBound, true);
  assert.equal(result.eligible, true);
  assert.doesNotMatch(JSON.stringify([result, traces]), /quota is three|quota is four|precondition|sourceDigest/);
  s.close();
  const next = open();
  const inspection = next.inspect('q', { history: true });
  assert.equal(inspection.reviews?.length, 1);
  assert.equal(inspection.reviews?.[0]?.before.statement, original.statement);
  assert.deepEqual(inspection.reviews?.[0]?.before.sources.map(r => r.sourceId), original.sources);
  assert.equal(inspection.reviews?.[0]?.after.statement, proposed.statement);
  assert.equal(inspection.reviews?.[0]?.reason, command.reason);
  assert.equal(next.inspect('q').reviews, undefined);
  assert.equal((await next.reconcile(command)).replayed, true);
  await assert.rejects(next.reconcile({ ...command, reason: 'another' }), { code: 'REVIEW_CHANGED' });
  await assert.rejects(next.reconcile({ ...command, commandId: 'other' }), { code: 'REVIEW_CHANGED' });
  assert.equal(next.store.readClaimReviews(next.scopeId, 'q').length, 1);
  await next.reconcile({ mode: 'delete', claimId: 'q' });
  assert.equal(next.inspect('q', { history: true }).found, false);
  assert.deepEqual(next.store.readClaimReviews(next.scopeId, 'q'), []);
  await assert.rejects(next.reconcile(command), { code: 'CLAIM_NOT_FOUND' });
});

test('failure after edit rolls back claim, FTS, review and both receipts; renewed attempt succeeds', async t => {
  const { s, open } = await fixture(t);
  const { reviewId } = await s.reconcile({ mode: 'review', ...proposed });
  const input: ReconcileInput = { ...proposed, mode: 'refresh', reviewId, commandId: 'txn' };
  const before = s.inspect('q').claim;
  s.store.db.exec(`CREATE TRIGGER reject_confirm BEFORE UPDATE ON claims WHEN NEW.status = 'confirmed'
    BEGIN SELECT RAISE(ABORT, 'injected failure'); END`);
  await assert.rejects(s.reconcile(input), { code: 'REVIEW_NOT_COMMITTED' });
  assert.deepEqual(s.inspect('q').claim, before);
  for (const stage of ['edit', 'confirm']) {
    assert.equal(s.store.lookupMemoryCommand({ scopeId: 'base', commandId: 'txn:' + stage }), undefined);
  }
  assert.equal(s.explain('q').eligible, false, 'new current-source projection still blocks old evidence');
  assert.deepEqual(s.store.readClaimReviews('base', 'q'), []);
  assert.equal((await s.recall({ query: 'four', autoSync: false })).hits.length, 0);
  s.store.db.exec('DROP TRIGGER reject_confirm');
  const next = open();
  assert.equal((await next.reconcile(input)).eligible, true);
  assert.deepEqual((await next.recall({ query: 'four' })).hits.map(hit => hit.claimId), ['q']);
});

test('source changed during confirmation aborts the whole transaction', async t => {
  const { s, write } = await fixture(t);
  const { reviewId } = await s.reconcile({ mode: 'review', ...proposed });
  s.store.db.function('change_now', () => { write(9); return 1; });
  s.store.db.exec(`CREATE TRIGGER edit_file AFTER UPDATE ON claims WHEN NEW.status = 'confirmed'
    BEGIN SELECT change_now(); END`);
  await assert.rejects(s.reconcile({ mode: 'refresh', ...proposed, reviewId }), { code: 'REVIEW_CHANGED' });
  assert.equal(s.inspect('q').claim?.statement, original.statement);
  assert.equal(s.store.readClaimReviews(s.scopeId, 'q').length, 0);
  assert.equal((await s.recall({ query: 'quota' })).hits.length, 0);
});

test('replacement linkage is durable in candidate and full projections', async t => {
  const { s, open } = await fixture(t);
  await s.remember({ ...original, claimId: 'replacement', statement: proposed.statement });
  await s.reconcile({ mode: 'supersede', claimId: 'q', replacementClaimId: 'replacement' });
  s.close();
  const reopened = open();
  assert.equal(reopened.inspect('q').claim?.supersededBy, 'replacement');
  const snapshot = await reopened.adapter.readScopedMemory({ scopeId: 'base', now: new Date().toISOString() });
  assert.equal(snapshot.claims.find(c => c.id === 'q')?.supersededBy, 'replacement');
});

test('silent loss of audit or confirm receipt also rolls back the revision', async t => {
  const { s } = await fixture(t);
  const { reviewId } = await s.reconcile({ mode: 'review', ...proposed });
  const input = { mode: 'refresh', ...proposed, reviewId, commandId: 'probe' } as const;
  const prior = s.inspect('q').claim;
  for (const target of ['claim_reviews', "commands WHEN NEW.id = 'probe:confirm'"]) {
    s.store.db.exec('CREATE TRIGGER drop_write BEFORE INSERT ON ' + target + ' BEGIN SELECT RAISE(IGNORE); END');
    await assert.rejects(s.reconcile(input), { code: 'REVIEW_NOT_COMMITTED' });
    assert.deepEqual(s.inspect('q').claim, prior);
    assert.equal(s.store.lookupMemoryCommand({ scopeId: 'base', commandId: 'probe:edit' }), undefined);
    assert.deepEqual(s.store.readClaimReviews('base', 'q'), []);
    s.store.db.exec('DROP TRIGGER drop_write');
  }
  assert.equal((await s.reconcile(input)).eligible, true);
  assert.equal((await s.adapter.searchMemory({ scopeId: 'base', query: 'four', now: new Date().toISOString() })).hits.length, 1);
  await assert.rejects(s.reconcile({ mode: 'delete', claimId: 'q', commandId: 'probe' }), /REVIEW_CONFLICT/);
  assert.equal(s.inspect('q').found, true);
  for (const bad of ['not-json', JSON.stringify({ ...prior, scopeId: 'foreign', statement: 'foreign text' })]) {
    s.store.db.prepare('UPDATE claim_reviews SET before_json = ?').run(bad);
    assert.throws(() => s.inspect('q', { history: true }), { message: 'CANONICAL_PROJECTION_INVALID' });
  }
});

test('strict guidance, hidden historical ids, and restored deletions are checked on reopen', async t => {
  const { s, open } = await fixture(t, true);
  const recall = await s.recall({ query: 'quota' });
  assert.ok(recall.nextActions.some(action => action.arguments?.mode === 'review'));
  assert.ok(!recall.nextActions.some(action => action.arguments?.mode === 'refresh'));
  assert.deepEqual(s.status().lastSync?.driftedClaimIds, ['q']);
  const command = { mode: 'delete', claimId: 'q', commandId: 'd', receiptId: 'r' } as const;
  await s.reconcile(command);
  s.close();
  const next = open();
  assert.deepEqual(next.status().lastSync?.driftedClaimIds, []);
  assert.equal((await next.reconcile(command)).retired, true);
  next.store.db.exec("UPDATE receipts SET status = 'restored' WHERE id = 'r'");
  await assert.rejects(next.reconcile(command), /COMMAND_NOT_APPLIED/);
  assert.ok(next.inspect('q').found);
  const candidate = await next.remember({ ...original, claimId: 'strict', policy: 'strict' });
  assert.equal(candidate.nextActions[0]?.arguments?.mode, 'review');
  assert.equal(next.status().requireReview, true);
  const proposal = { claimId: 'strict', statement: 'quota is four' };
  const { reviewId } = await next.reconcile({ ...proposal, mode: 'review' });
  await assert.rejects(next.reconcile({ ...proposal, mode: 'refresh', reviewId, commandId: 'd' }), { code: 'REVIEW_CONFLICT' });
  assert.equal((await next.reconcile({ ...proposal, mode: 'refresh', reviewId })).eligible, true);
});

test('non-mutating dependency advice never expands a claim or its eligible sources', async t => {
  const { s } = await fixture(t);
  writeFileSync(join(s.repoRoot, 'policy.ts'), [
    'export function quota() { return 3; }',
    'export function maxRetries() { return quota(); }',
  ].join('\n'));
  const before = s.store.readMemoryScope({ scopeId: 'base' });
  const result = await s.reconcile({ mode: 'suggest', sources: ['symbol:policy.ts#maxRetries'] });
  assert.deepEqual(result.suggestions?.suggestedSourceIds, ['symbol:policy.ts#quota']);
  assert.deepEqual(before, s.store.readMemoryScope({ scopeId: 'base' }));
  await assert.rejects(s.reconcile({ mode: 'suggest', sources: ['symbol:.git/hidden.ts#s'] }), { code: 'INVALID_ARGUMENT' });
});

test('CLI and real MCP processes share a bound review; retries and changed inputs are checked', { timeout: 90_000 }, async t => {
  const { s, write } = await fixture(t);
  const { dbPath, repoRoot, scopeId } = s;
  s.close();
  const cli = fileURLToPath(new URL('../../dist/cli/index.js', import.meta.url));
  const run = (...args: string[]) => JSON.parse(execFileSync(process.execPath, [
    '--disable-warning=ExperimentalWarning', cli, '--repo', repoRoot, '--scope', scopeId,
    '--db', dbPath, '--require-review', '--json', ...args,
  ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }));
  const client = await startMcpClient({ dbPath, repoRoot, scopeId, requireReview: true });
  try {
    assert.equal((await client.call('memory_status')).requireReview, true);
    await assert.rejects(client.call('memory_reconcile', { ...proposed, mode: 'refresh' }), { code: 'REVIEW_REQUIRED' });
    const fromCli = run('reconcile', 'review', 'q', '--statement', proposed.statement);
    const fromMcp = await client.call('memory_reconcile', { ...proposed, mode: 'review' });
    assert.ok(fromMcp.reviewId);
    assert.equal(fromCli.reviewId, fromMcp.reviewId);
    write(6);
    await assert.rejects(client.call('memory_reconcile', { ...proposed, mode: 'refresh', reviewId: fromCli.reviewId }),
      { code: 'REVIEW_CHANGED' });
    const statement = 'quota is six';
    const { reviewId } = await client.call('memory_reconcile', { mode: 'review', claimId: 'q', statement });
    const confirmed = run('reconcile', 'refresh', 'q', '--statement', statement, '--review-id', reviewId!, '--command-id', 'shared');
    assert.equal(confirmed.reviewBound, true);
    assert.equal(confirmed.eligible, true);
    assert.equal((await client.call('memory_reconcile', {
      mode: 'refresh', claimId: 'q', statement, reviewId, commandId: 'shared',
    })).replayed, true);
    assert.equal(run('inspect', 'q', '--history').reviews.length, 1);
    assert.equal(run('inspect', 'q').reviews, undefined);
    assert.equal((await client.call('memory_recall', { query: 'six' })).hits[0]?.claimId, 'q');
    assert.doesNotMatch(JSON.stringify(await client.call('memory_explain', { claimId: 'q' })), /quota is|reason|reviewId/);
  } finally {
    await client.close();
  }
});

test('a changed replacement cannot retire a valid original before the next synchronized recall', async t => {
  const { s, open, write } = await fixture(t, true);
  await s.remember({ claimId: 'stable', statement: 'limit is ten', sources: ['file:limit.ts'] });
  await s.remember({ claimId: 'new', statement: 'quota is four', sources: ['file:quota.ts'] });
  write(7);
  await assert.rejects(s.reconcile({
    mode: 'supersede', claimId: 'stable', replacementClaimId: 'new', commandId: 'swap',
  }), { code: 'REPLACEMENT_INELIGIBLE' });
  s.close();
  const next = open();
  assert.equal(next.store.lookupMemoryCommand({ scopeId: 'base', commandId: 'swap' }), undefined);
  assert.equal(next.inspect('stable').claim?.status, 'confirmed');
  assert.equal(next.explain('new').eligible, false);
  assert.deepEqual((await next.recall({ query: 'limit is ten' })).hits.map(hit => hit.claimId), ['stable']);
});

test('custom SQLite and trace paths cannot become their own sources, even through explicit tracking', async t => {
  const { s } = await fixture(t);
  const svc = new WorkspaceMemoryService({ repoRoot: s.repoRoot,
    dbPath: join(s.repoRoot, 'working.sqlite'), traceFile: join(s.repoRoot, 'events.jsonl') });
  try {
    svc.trace({ type: 'synthetic-trace-marker' });
    const runtime = ['working.sqlite', 'working.sqlite-shm', 'working.sqlite-wal', 'working.sqlite-journal', 'events.jsonl'];
    const ids = runtime.map(file => 'file:' + file);
    svc.sync();
    const candidates = svc.store.readMemoryScope({ scopeId: svc.scopeId }).sources.map(row => row.id);
    assert.deepEqual(candidates.filter(id => ids.includes(id)), []);
    assert.deepEqual(svc.syncer.observeSources(ids), ids.map(() => null));
    await assert.rejects(svc.remember({ statement: 'internal data', sources: [ids[0]!] }), { code: 'SOURCE_UNAVAILABLE' });
    await svc.recall({ query: 'quota' });
    assert.ok(svc.store.readMemoryScope({ scopeId: svc.scopeId }).sources.every(row => !ids.includes(row.id)));
    assert.ok(svc.syncer.trackSource('file:quota.ts'));
  } finally {
    svc.close();
  }
});

test('remember retries reuse the original receipt, never new proposal IDs or stale facts', async t => {
  const { s, open, write } = await fixture(t);
  const request = { statement: 'quota is four', sources: ['file:quota.ts'], commandId: 'once' };
  const first = await s.remember(request);
  const client = open();
  const again = await client.remember(request);
  assert.equal(again.claimId, first.claimId);
  assert.equal(again.eligible, true);
  assert.equal(client.status().counts.total, 2);
  await assert.rejects(client.remember({ ...request, statement: 'changed request' }), { code: 'COMMAND_ID_CONFLICT' });
  await assert.rejects(client.remember({ ...request, policy: 'strict' }), { code: 'COMMAND_ID_CONFLICT' });
  write(8);
  await assert.rejects(client.remember(request), { code: 'COMMAND_ID_CONFLICT' });
  assert.equal(client.status().counts.total, 2);
});

test('preview labels its stored observation and apply rechecks disk before reconciling', async t => {
  const { s } = await fixture(t);
  const preview = await s.reconcile({ mode: 'preview' });
  assert.equal(preview.changes?.length, 0);
  assert.equal(preview.observation?.basis, 'stored_projection');
  const apply = await s.reconcile({ mode: 'apply', commandId: 'scan' });
  assert.equal(apply.observation?.basis, 'workspace_sync');
  assert.deepEqual(apply.changes?.map(c => c.claimId), ['q']);
  assert.equal(s.inspect('q').claim?.status, 'needs_review');
  assert.equal((await s.reconcile({ mode: 'apply', commandId: 'scan' })).ok, true);
});

for (const boundary of ['before-commit', 'after-commit']) {
  test('bound review survives writer interruption ' + boundary, async t => {
    const { s, open } = await fixture(t, true);
    const { reviewId } = await s.reconcile({ mode: 'review', ...proposed });
    const command = { mode: 'refresh', ...proposed, reviewId, commandId: 'crash' } as const;
    const repoRoot = s.repoRoot;
    s.close();
    const child = spawnSync(process.execPath, [
      '--disable-warning=ExperimentalWarning', fileURLToPath(new URL('./fixtures/review-writer.js', import.meta.url)),
      '--synthetic-bound-review', repoRoot, boundary,
    ], { encoding: 'utf8', input: JSON.stringify(command), timeout: 30_000, windowsHide: true });
    assert.ifError(child.error);
    assert.notEqual(child.status, 0);
    assert.equal(child.stdout, boundary, child.stderr);
    const recovered = open();
    const applied = boundary === 'after-commit';
    assert.equal(recovered.store.db.prepare('PRAGMA integrity_check').get()!.integrity_check, 'ok');
    assert.equal(recovered.store.readClaimReviews('base', 'q').length, applied ? 1 : 0);
    assert.equal(recovered.inspect('q').claim?.statement, applied ? proposed.statement : original.statement);
    assert.equal(recovered.explain('q').eligible, applied);
    for (const suffix of ['edit', 'confirm']) {
      assert.equal(!!recovered.store.lookupMemoryCommand({ scopeId: 'base', commandId: 'crash:' + suffix }), applied);
    }
    if (applied) recovered.store.db.exec('PRAGMA query_only=ON');
    assert.equal((await recovered.reconcile(command)).replayed, applied);
    assert.equal(recovered.store.readClaimReviews('base', 'q').length, 1);
    assert.equal((await recovered.recall({ query: 'four', autoSync: false })).hits[0]?.claimId, 'q');
  });
}

test('a no-op review consumes its predecessor even without a claim row change', async t => {
  const { s } = await fixture(t, true);
  const first = await s.reconcile({ ...proposed, mode: 'review' });
  await s.reconcile({ ...proposed, reviewId: first.reviewId, mode: 'refresh' });
  const before = s.inspect('q').claim;
  const older = await s.reconcile({ ...proposed, statement: 'other wording', mode: 'review' });
  const current = await s.reconcile({ ...proposed, mode: 'review' });
  const result = await s.reconcile({ ...proposed, mode: 'refresh', reviewId: current.reviewId });
  assert.equal(result.refreshed, false);
  assert.deepEqual(s.inspect('q').claim, before);
  await assert.rejects(s.reconcile({ ...proposed, statement: 'other wording', mode: 'refresh', reviewId: older.reviewId }),
    { code: 'REVIEW_CHANGED' });
  assert.equal(s.store.readClaimReviews('base', 'q').length, 2);
});

for (const example of [
  {
    title: 'a semicolon-free declaration must not hide a later block var',
    file: 'policy.js', rejection: 'SOURCE_UNAVAILABLE',
    before: 'var quota = () => 3;\nconst active = true\n',
    after: 'var quota = () => 3;\nconst active = true\nif (active) { var quota = () => 5; }\n',
    statement: 'quota returns three',
  },
  {
    title: 'the newline after a TypeScript non-null assertion changes the updated variable',
    file: 'policy.ts', rejection: 'REVIEW_CHANGED',
    before: 'function quota(){ let x=1,y=2; x!++\ny; return x; }',
    after: 'function quota(){ let x=1,y=2; x!\n++y; return x; }',
    statement: 'quota returns two',
  },
]) {
  test(example.title, async t => {
    const { repoRoot, s } = await fixture(t, true);
    const file = join(repoRoot, example.file);
    writeFileSync(file, example.before);
    const proposal = { claimId: 'quota', statement: example.statement, sources: ['symbol:' + example.file + '#quota'] };
    assert.equal((await s.remember(proposal)).eligible, true);
    const { reviewId } = await s.reconcile({ mode: 'review', ...proposal });
    assert.ok(reviewId);
    writeFileSync(file, example.after);
    const { hits } = await s.recall({ query: 'quota' });
    assert.ok(!hits.some(hit => hit.claimId === proposal.claimId));
    await assert.rejects(s.reconcile({ mode: 'refresh', ...proposal, reviewId }), { code: example.rejection });
    assert.deepEqual(s.store.readClaimReviews(s.scopeId, proposal.claimId), []);
  });
}

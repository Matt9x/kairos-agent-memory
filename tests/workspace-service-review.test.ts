import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { WorkspaceMemoryService, actionsForBlockers, claimBundleForSources } from '../src/workspace/memoryService.js';

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function writeFile(root: string, relpath: string, content: string): void {
  const full = join(root, ...relpath.split('/'));
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content, 'utf8');
}

function removeTree(dir: string): void {
  const walk = (current: string): void => {
    try {
      for (const entry of readdirSync(current, { withFileTypes: true })) {
        const full = join(current, entry.name);
        if (entry.isDirectory()) walk(full);
        else {
          try { unlinkSync(full); } catch { /* best effort */ }
        }
      }
      rmdirSync(current);
    } catch { /* best effort */ }
  };
  walk(dir);
}

const AUTH_TS = `export function unrelated(input: string): string {
  return input.trim();
}

export function validateToken(token: string): boolean {
  return token.startsWith('valid-');
}
`;

test('empty files and empty Markdown parent sections never poison the scope write path', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'kairos-review-empty-'));
  git(repo, ['init', '-q']);
  git(repo, ['config', 'user.email', 'kairos-test@example.invalid']);
  git(repo, ['config', 'user.name', 'Kairos Test']);
  git(repo, ['config', 'core.autocrlf', 'false']);
  writeFile(repo, 'src/auth.ts', AUTH_TS);
  writeFile(repo, 'pkg/__init__.py', '');
  writeFile(repo, 'pkg/.gitkeep', '   \n');
  writeFile(repo, 'docs/guide.md', '# Guide\n## Empty Parent\n### Child\ngrounded child body\n');
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-qm', 'initial']);

  const service = new WorkspaceMemoryService({
    repoRoot: repo,
    scopeId: 'svc',
    provenanceGranularity: 'section',
  });
  try {
    const summary = service.sync({ scanAll: true });
    assert.ok(summary.updatedSources >= 1);
    const rows = service.store.db.prepare('SELECT id, content FROM sources WHERE scope_id = ?').all('svc') as
      Array<{ id: string; content: string }>;
    assert.ok(rows.length > 0);
    assert.ok(rows.every((row) => row.content.trim().length > 0), 'no empty source content may enter canonical storage');
    assert.ok(!rows.some((row) => row.id === 'file:pkg/__init__.py' || row.id === 'file:pkg/.gitkeep'));
    assert.ok(!rows.some((row) => row.id === 'section:docs/guide.md#guide'));
    assert.ok(!rows.some((row) => row.id === 'section:docs/guide.md#guide/empty-parent'));
    assert.ok(rows.some((row) => row.id === 'section:docs/guide.md#guide/empty-parent/child'));

    // The adapter projection still succeeds and all writes still work after syncing empty files.
    const remembered = await service.remember({
      statement: 'validateToken accepts the valid- prefix',
      sources: ['symbol:src/auth.ts#validateToken'],
    });
    assert.equal(remembered.status, 'confirmed');
    assert.equal(remembered.eligible, true);
    const recalled = await service.recall({ query: 'validateToken', autoSync: false });
    assert.deepEqual(recalled.hits.map((hit) => hit.claimId), [remembered.claimId]);
  } finally {
    service.close();
    removeTree(repo);
  }
});

test('service retire modes, refresh statement and commandId retries; null single-source digest is preserved', async () => {
  assert.deepEqual(
    claimBundleForSources([{ sourceId: 's', sourceVersion: 'v1', sourceDigest: null }]),
    { sourceVersion: 'v1', sourceDigest: null },
    'single-source null digest must not become an empty string',
  );

  const repo = mkdtempSync(join(tmpdir(), 'kairos-review-service-'));
  git(repo, ['init', '-q']);
  git(repo, ['config', 'user.email', 'kairos-test@example.invalid']);
  git(repo, ['config', 'user.name', 'Kairos Test']);
  git(repo, ['config', 'core.autocrlf', 'false']);
  writeFile(repo, 'src/auth.ts', AUTH_TS);
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-qm', 'initial']);

  const service = new WorkspaceMemoryService({ repoRoot: repo, scopeId: 'svc', provenanceGranularity: 'symbol' });
  try {
    const original = await service.remember({
      statement: 'validateToken accepts the valid- prefix',
      sources: ['symbol:src/auth.ts#validateToken'],
    });
    const replacement = await service.remember({
      statement: 'validateToken requires a valid- prefix and a minimum length',
      sources: ['file:src/auth.ts'],
    });
    assert.equal(original.status, 'confirmed');
    assert.equal(replacement.status, 'confirmed');

    const superseded = await service.reconcile({
      mode: 'supersede',
      claimId: original.claimId,
      replacementClaimId: replacement.claimId,
    });
    assert.equal(superseded.retired, true);
    assert.equal(superseded.status, 'superseded');
    assert.equal(superseded.replacementClaimId, replacement.claimId);
    assert.deepEqual((await service.recall({ query: 'accepts the valid- prefix', autoSync: false })).hits, []);

    const archived = await service.reconcile({ mode: 'archive', claimId: replacement.claimId });
    assert.equal(archived.retired, true);
    assert.equal(archived.status, 'archived');
    const statusAfterArchive = service.status();
    assert.equal(statusAfterArchive.counts.archived, 1);
    assert.equal(statusAfterArchive.counts.superseded, 1);
    assert.equal(statusAfterArchive.counts.drifted, 0);

    const removed = await service.reconcile({
      mode: 'delete',
      claimId: replacement.claimId,
      receiptId: 'receipt-service-delete',
    });
    assert.equal(removed.retired, true);
    assert.equal(removed.status, 'trashed');
    assert.equal(service.status().counts.total, 1, 'deleted replacement is hidden from the scope projection');

    const strictCandidate = await service.remember({
      statement: 'commandId retries stay stable',
      sources: ['symbol:src/auth.ts#unrelated'],
      policy: 'strict',
    });
    assert.equal(strictCandidate.status, 'candidate');
    const confirmed1 = await service.reconcile({
      mode: 'refresh',
      claimId: strictCandidate.claimId,
      commandId: 'idem-confirm-1',
    });
    assert.equal(confirmed1.status, 'confirmed');
    assert.equal(confirmed1.eligible, true);
    assert.equal(confirmed1.confirmed, true);
    const confirmed2 = await service.reconcile({
      mode: 'refresh',
      claimId: strictCandidate.claimId,
      commandId: 'idem-confirm-1',
    });
    assert.equal(confirmed2.status, 'confirmed');
    assert.equal(confirmed2.eligible, true);
    assert.equal(confirmed2.confirmed, false, 'retry after commit is a no-op');

    const newStatement = 'unrelated trims input strings';
    const updated = await service.reconcile({
      mode: 'refresh',
      claimId: strictCandidate.claimId,
      statement: newStatement,
      commandId: 'idem-statement-1',
    });
    assert.equal(updated.status, 'confirmed');
    assert.equal(updated.eligible, true);
    assert.equal(updated.statement, newStatement);
    assert.equal(updated.refreshed, true);
    assert.equal(updated.reviewBound, false, 'a same-source refresh without a review ID stays unbound by default');
    const updatedRetry = await service.reconcile({
      mode: 'refresh',
      claimId: strictCandidate.claimId,
      statement: newStatement,
      commandId: 'idem-statement-1',
    });
    assert.equal(updatedRetry.status, 'confirmed');
    assert.equal(updatedRetry.eligible, true);
    assert.equal(updatedRetry.refreshed, false);
    assert.equal(updatedRetry.reviewBound, false);

    // Candidate drift guidance must suggest delete (candidate -> archived is an illegal transition).
    const candidateActions = actionsForBlockers('cand', 'candidate', [
      { code: 'source-digest-mismatch', sourceId: 'symbol:src/auth.ts#unrelated' },
    ]);
    const candidateRetire = candidateActions.find((action) => action.action === 'retire_if_obsolete');
    assert.equal(candidateRetire?.arguments?.mode, 'delete');

    // Retiring a candidate is possible via delete; same-commandId retries stay idempotent.
    const retired = await service.reconcile({
      mode: 'delete',
      claimId: strictCandidate.claimId,
      commandId: 'del-idem-1',
      receiptId: 'receipt-idem-1',
    });
    assert.equal(retired.status, 'trashed');
    assert.equal(service.inspect(strictCandidate.claimId).found, false);
    const retiredRetry = await service.reconcile({
      mode: 'delete',
      claimId: strictCandidate.claimId,
      commandId: 'del-idem-1',
      receiptId: 'receipt-idem-1',
    });
    assert.equal(retiredRetry.retired, true);
    assert.equal(retiredRetry.status, 'trashed');
    await assert.rejects(
      service.reconcile({
        mode: 'delete',
        claimId: strictCandidate.claimId,
        commandId: 'del-idem-1',
        receiptId: 'receipt-different',
      }),
      /different receiptId/,
    );
  } finally {
    service.close();
    removeTree(repo);
  }
});


test('refresh after reconcile apply can re-confirm when the source is rolled back to its original ref', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'kairos-review-rollback-'));
  const baseCommit = (() => {
    git(repo, ['init', '-q']);
    git(repo, ['config', 'user.email', 'kairos-test@example.invalid']);
    git(repo, ['config', 'user.name', 'Kairos Test']);
    git(repo, ['config', 'core.autocrlf', 'false']);
    writeFile(repo, '.gitignore', '.kairos/\n');
    writeFile(repo, 'src/auth.ts', AUTH_TS);
    git(repo, ['add', '-A']);
    git(repo, ['commit', '-qm', 'initial']);
    return git(repo, ['rev-parse', 'HEAD']);
  })();
  const service = new WorkspaceMemoryService({ repoRoot: repo, scopeId: 'rollback', provenanceGranularity: 'symbol' });
  try {
    const remembered = await service.remember({
      statement: 'validateToken accepts the valid- prefix',
      sources: ['symbol:src/auth.ts#validateToken'],
    });
    assert.equal(remembered.status, 'confirmed');

    // Commit a logic change, sync it, and mark the claim needs_review/invalidated.
    writeFile(repo, 'src/auth.ts', AUTH_TS.replace("token.startsWith('valid-')", "token.startsWith('valid-') && token.length > 12"));
    git(repo, ['add', '-A']);
    git(repo, ['commit', '-qm', 'logic change']);
    const drift = await service.recall({ query: 'validateToken', autoSync: true });
    assert.deepEqual(drift.hits, []);
    assert.equal(drift.staleHints[0]?.claimId, remembered.claimId);
    const applied = await service.reconcile({ mode: 'apply' });
    assert.equal(applied.changes?.length, 1);
    assert.equal(service.inspect(remembered.claimId).claim?.invalidatedAt != null, true);

    // Roll the working tree/HEAD back to the exact original commit: fresh refs now
    // equal the claim's persisted refs, but invalidatedAt still needs clearing via edit.
    git(repo, ['checkout', '-q', baseCommit]);
    const refreshed = await service.reconcile({ mode: 'refresh', claimId: remembered.claimId });
    assert.equal(refreshed.refreshed, true, 'refresh must edit to clear invalidatedAt even when refs match');
    assert.equal(refreshed.confirmed, true);
    assert.equal(refreshed.status, 'confirmed');
    assert.equal(refreshed.eligible, true);
    const recalled = await service.recall({ query: 'validateToken', autoSync: false });
    assert.deepEqual(recalled.hits.map((hit) => hit.claimId), [remembered.claimId]);
    assert.deepEqual(recalled.staleHints, []);
  } finally {
    service.close();
    removeTree(repo);
  }
});

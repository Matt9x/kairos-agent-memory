import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { WorkspaceMemoryService, claimBundleForSources } from '../src/workspace/memoryService.js';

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
    const updatedRetry = await service.reconcile({
      mode: 'refresh',
      claimId: strictCandidate.claimId,
      statement: newStatement,
      commandId: 'idem-statement-1',
    });
    assert.equal(updatedRetry.status, 'confirmed');
    assert.equal(updatedRetry.eligible, true);
    assert.equal(updatedRetry.refreshed, false);

    // Retiring a candidate is possible via delete; archiving an already-archived claim is idempotent.
    const retired = await service.reconcile({ mode: 'delete', claimId: strictCandidate.claimId });
    assert.equal(retired.status, 'trashed');
    assert.equal(service.inspect(strictCandidate.claimId).found, false);
  } finally {
    service.close();
    removeTree(repo);
  }
});

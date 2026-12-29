import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { SqliteMemoryStore } from '../src/storage/sqliteStore.js';
import { createWorkspaceMemory } from '../src/code-provenance/workspaceMemory.js';
import type { MemoryCommand, TraceEvent } from '../src/core/types.js';

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  }).trim();
}

function commitAll(cwd: string, message: string): string {
  git(cwd, ['add', '-A']);
  git(cwd, ['commit', '-qm', message]);
  return git(cwd, ['rev-parse', '--short', 'HEAD']);
}

function writeFiles(root: string, files: Record<string, string>): void {
  for (const [relpath, content] of Object.entries(files)) {
    const full = join(root, ...relpath.split('/'));
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content, 'utf8');
  }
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

function initRepo(files: Record<string, string>): string {
  const repo = mkdtempSync(join(tmpdir(), 'kairos-m3-git-'));
  git(repo, ['init', '-q']);
  git(repo, ['config', 'user.email', 'kairos-test@example.invalid']);
  git(repo, ['config', 'user.name', 'Kairos Test']);
  git(repo, ['config', 'core.autocrlf', 'false']);
  writeFiles(repo, files);
  commitAll(repo, 'initial commit');
  return repo;
}

const AUTH_TS = `export function unrelatedHelper(input: string): string {
  return input.trim();
}

export async function verifyToken(token: string): Promise<boolean> {
  // verify token signature and expiry
  return token.startsWith('valid-');
}

export function otherHelper(value: number): number {
  return value * 2;
}
`;

test('real multi-commit git evolution keeps symbol provenance precise across 6 scenarios', async () => {
  const repo = initRepo({ 'src/auth.ts': AUTH_TS });
  const store = new SqliteMemoryStore(':memory:');
  const trace: TraceEvent[] = [];
  let tick = 0;
  const now = (): string => new Date(Date.UTC(2026, 0, 1, 0, 0, tick++)).toISOString();
  try {
    const workspace = createWorkspaceMemory({
      repoRoot: repo,
      store,
      scopeId: 'repo',
      provenanceGranularity: 'symbol',
      onTrace: (event) => trace.push(event),
    });
    const execute = (command: MemoryCommand) => workspace.adapter.execute(command);
    const search = (query: string) => workspace.store.searchMemory({ scopeId: 'repo', now: now(), query, limit: 10 });
    const sourceRow = (id: string) => store.db.prepare(`
      SELECT id, content, source_version, source_digest, invalidated_at FROM sources
      WHERE scope_id = 'repo' AND id = ?
    `).get(id) as { id: string; content: string; source_version: string; source_digest: string; invalidated_at: string | null } | undefined;
    const claimRefs = (id: string): unknown => {
      const row = store.db.prepare('SELECT source_refs_json FROM claims WHERE scope_id = ? AND id = ?').get('repo', id) as
        { source_refs_json: string };
      return JSON.parse(row.source_refs_json);
    };

    // Scenario 1: remember a confirmed architecture conclusion anchored to a code symbol.
    const initial = workspace.registerSource('symbol:src/auth.ts#verifyToken');
    assert.ok(initial);
    assert.ok(initial!.sourceVersion.startsWith('git:'));
    assert.equal(initial!.sourceDigest.length, 64);
    const originalRef = {
      sourceId: initial!.sourceId,
      sourceVersion: initial!.sourceVersion,
      sourceDigest: initial!.sourceDigest,
    };
    const initialSync = workspace.sync();
    assert.equal(initialSync.updatedSources, 0);
    assert.equal(initialSync.removedSources, 0);
    assert.deepEqual(initialSync.driftedClaimIds, []);
    assert.ok(initialSync.scannedFiles >= 1);
    assert.ok(trace.some((event) => event.type === 'sync-start'));
    assert.ok(trace.some((event) => event.type === 'sync-complete'));

    const propose: MemoryCommand = {
      kind: 'propose_claim',
      scopeId: 'repo',
      now: now(),
      commandId: 'propose-arch-1',
      claimId: 'arch-1',
      statement: 'verifyToken validates the token prefix in src/auth.ts',
      sourceVersion: initial!.sourceVersion,
      sourceDigest: initial!.sourceDigest,
      sources: [originalRef],
      confirmationPolicy: 'grounded',
    };
    await execute(propose);
    const scenario1 = search('verifyToken');
    assert.deepEqual(scenario1.hits.map((hit) => hit.claimId), ['arch-1']);
    assert.deepEqual(scenario1.staleHints, []);
    assert.deepEqual(sourceRow(originalRef.sourceId)!.source_digest, originalRef.sourceDigest);

    // Scenario 2: change an unrelated function in the same file and commit.
    writeFiles(repo, {
      'src/auth.ts': AUTH_TS.replace('return input.trim();', 'return input.trim().toLowerCase();'),
    });
    commitAll(repo, 'change unrelated helper');
    const sync2 = workspace.sync();
    assert.deepEqual(sync2.driftedClaimIds, []);
    const scenario2 = search('verifyToken');
    assert.deepEqual(scenario2.hits.map((hit) => hit.claimId), ['arch-1']);
    assert.deepEqual(scenario2.staleHints, []);
    assert.equal(sourceRow(originalRef.sourceId)!.source_version, originalRef.sourceVersion);
    assert.equal(sourceRow(originalRef.sourceId)!.source_digest, originalRef.sourceDigest);
    assert.deepEqual(claimRefs('arch-1'), [originalRef]);

    // Scenario 3: edit only a comment inside verifyToken and commit.
    writeFiles(repo, {
      'src/auth.ts': readFileSync(join(repo, 'src', 'auth.ts'), 'utf8')
        .replace('// verify token signature and expiry', '// comment changed only, no logic change'),
    });
    commitAll(repo, 'edit verifyToken comment');
    const sync3 = workspace.sync();
    assert.deepEqual(sync3.driftedClaimIds, []);
    const scenario3 = search('verifyToken');
    assert.deepEqual(scenario3.hits.map((hit) => hit.claimId), ['arch-1']);
    assert.deepEqual(scenario3.staleHints, []);
    assert.equal(sourceRow(originalRef.sourceId)!.source_version, originalRef.sourceVersion);
    assert.equal(sourceRow(originalRef.sourceId)!.source_digest, originalRef.sourceDigest);

    // Scenario 4: change verifyToken's core logic and commit -> fail closed with stale hint.
    writeFiles(repo, {
      'src/auth.ts': readFileSync(join(repo, 'src', 'auth.ts'), 'utf8')
        .replace("return token.startsWith('valid-');", "return token.startsWith('valid-') && token.length >= 12;"),
    });
    commitAll(repo, 'change verifyToken logic');
    const sync4 = workspace.sync();
    assert.ok(sync4.updatedSources >= 1);
    assert.ok(sync4.driftedClaimIds.includes('arch-1'));
    const changedRow = sourceRow(originalRef.sourceId)!;
    assert.notEqual(changedRow.source_digest, originalRef.sourceDigest);
    assert.notEqual(changedRow.source_version, originalRef.sourceVersion);
    assert.deepEqual(claimRefs('arch-1'), [originalRef], 'historical refs must never be rewritten by sync');
    const scenario4 = search('verifyToken');
    assert.deepEqual(scenario4.hits, []);
    assert.equal(scenario4.staleHints.length, 1);
    assert.equal(scenario4.staleHints[0]!.claimId, 'arch-1');
    assert.equal(scenario4.staleHints[0]!.status, 'confirmed');
    assert.ok(scenario4.staleHints[0]!.blockers.some((blocker) =>
      blocker.code === 'source-digest-mismatch' && blocker.sourceId === originalRef.sourceId));

    // Scenario 5: re-read the new source, edit with the new digest and reconfirm.
    const refreshed = workspace.registerSource('symbol:src/auth.ts#verifyToken');
    assert.ok(refreshed);
    assert.notEqual(refreshed!.sourceDigest, originalRef.sourceDigest);
    assert.equal(refreshed!.sourceVersion, changedRow.source_version);
    const refreshedRef = {
      sourceId: refreshed!.sourceId,
      sourceVersion: refreshed!.sourceVersion,
      sourceDigest: refreshed!.sourceDigest,
    };
    await execute({
      kind: 'edit',
      scopeId: 'repo',
      now: now(),
      commandId: 'edit-arch-1',
      claimId: 'arch-1',
      statement: 'verifyToken validates the token prefix and minimum length',
      sourceVersion: refreshedRef.sourceVersion,
      sourceDigest: refreshedRef.sourceDigest,
      sources: [refreshedRef],
    } as MemoryCommand);
    await execute({
      kind: 'confirm', scopeId: 'repo', now: now(), commandId: 'confirm-arch-2', claimId: 'arch-1',
    } as MemoryCommand);
    const scenario5 = search('verifyToken');
    assert.deepEqual(scenario5.hits.map((hit) => hit.claimId), ['arch-1']);
    assert.deepEqual(scenario5.staleHints, []);
    const scenario5ByLogic = search('minimum');
    assert.deepEqual(scenario5ByLogic.hits.map((hit) => hit.claimId), ['arch-1']);

    // Scenario 6: remove the target symbol and commit -> precise fail-closed invalidation.
    writeFiles(repo, {
      'src/auth.ts': `export function unrelatedHelper(input: string): string {
  return input.trim().toLowerCase();
}

export function otherHelper(value: number): number {
  return value * 2;
}
`,
    });
    commitAll(repo, 'remove verifyToken symbol');
    const sync6 = workspace.sync();
    assert.ok(sync6.removedSources >= 1);
    assert.ok(sync6.driftedClaimIds.includes('arch-1'));
    assert.ok(sourceRow(originalRef.sourceId)!.invalidated_at);
    const scenario6 = search('verifyToken');
    assert.deepEqual(scenario6.hits, []);
    assert.equal(scenario6.staleHints.length, 1);
    assert.equal(scenario6.staleHints[0]!.claimId, 'arch-1');
    assert.deepEqual(scenario6.staleHints[0]!.blockers, [
      { code: 'source-invalidated', sourceId: originalRef.sourceId },
    ]);
    assert.deepEqual(claimRefs('arch-1'), [refreshedRef], 'reconciliation must not rewrite refs either');
  } finally {
    store.close();
    removeTree(repo);
  }
});

test('git mv rename and file deletion invalidate old path sources and can discover the new path', async () => {
  const repo = initRepo({
    'src/config.ts': 'export const config = { retries: 3 };\n',
    'docs/guide.md': '# Guide\n\nInstall steps.\n',
  });
  const store = new SqliteMemoryStore(':memory:');
  let tick = 0;
  const now = (): string => new Date(Date.UTC(2026, 0, 1, 0, 0, tick++)).toISOString();
  try {
    const workspace = createWorkspaceMemory({
      repoRoot: repo, store, scopeId: 'repo', provenanceGranularity: 'file',
    });
    const fileSource = workspace.registerSource('file:src/config.ts');
    assert.ok(fileSource);
    const ref = {
      sourceId: fileSource!.sourceId,
      sourceVersion: fileSource!.sourceVersion,
      sourceDigest: fileSource!.sourceDigest,
    };
    workspace.sync();
    await workspace.adapter.execute({
      kind: 'propose_claim', scopeId: 'repo', now: now(), commandId: 'propose-config', claimId: 'config-claim',
      statement: 'config file defines three retries', sourceVersion: ref.sourceVersion, sourceDigest: ref.sourceDigest,
      sources: [ref], confirmationPolicy: 'grounded',
    } as MemoryCommand);
    const rowFor = (id: string) => store.db.prepare(
      'SELECT source_version, source_digest, invalidated_at FROM sources WHERE scope_id = ? AND id = ?',
    ).get('repo', id) as { source_version: string; source_digest: string; invalidated_at: string | null } | undefined;

    // git mv + commit: old path source invalidated, new path source discovered by the syncer.
    mkdirSync(join(repo, 'src'), { recursive: true });
    git(repo, ['mv', 'src/config.ts', 'src/settings.ts']);
    commitAll(repo, 'rename config to settings');
    const renameSync = workspace.sync();
    assert.ok(renameSync.removedSources >= 1);
    assert.ok(rowFor('file:src/config.ts')?.invalidated_at);
    assert.ok(store.db.prepare("SELECT 1 AS ok FROM sources WHERE scope_id = 'repo' AND id = 'file:src/settings.ts'").get());
    const afterRename = store.searchMemory({ scopeId: 'repo', now: now(), query: 'config' });
    assert.deepEqual(afterRename.hits, []);
    assert.equal(afterRename.staleHints[0]!.claimId, 'config-claim');
    assert.equal(afterRename.staleHints[0]!.blockers[0]!.code, 'source-invalidated');

    // Delete the renamed file: tracked new source is invalidated too.
    unlinkSync(join(repo, 'src', 'settings.ts'));
    commitAll(repo, 'delete settings file');
    const deleteSync = workspace.sync();
    assert.ok(deleteSync.removedSources >= 1);
    assert.ok(rowFor('file:src/settings.ts')?.invalidated_at);
    const afterDelete = store.searchMemory({ scopeId: 'repo', now: now(), query: 'config' });
    assert.deepEqual(afterDelete.hits, []);
    assert.equal(afterDelete.staleHints[0]!.claimId, 'config-claim');
    assert.equal(afterDelete.staleHints[0]!.blockers[0]!.code, 'source-invalidated');

    // Section-level granularity discovers Markdown sections in changed files.
    writeFiles(repo, { 'docs/guide.md': '# Guide\n\nInstall steps.\n\n## Advanced\n\nMore details.\n' });
    commitAll(repo, 'update guide sections');
    const sectionWorkspace = createWorkspaceMemory({
      repoRoot: repo, store, scopeId: 'repo', provenanceGranularity: 'section',
    });
    sectionWorkspace.sync({ scanAll: true });
    assert.ok(store.db.prepare("SELECT 1 AS ok FROM sources WHERE scope_id = 'repo' AND id = 'section:docs/guide.md#guide/advanced'").get());
  } finally {
    store.close();
    removeTree(repo);
  }
});

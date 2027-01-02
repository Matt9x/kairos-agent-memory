import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { getDefaultEnvironment } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { MemorySearchResult } from '../src/core/types.js';
import { SqliteMemoryStore } from '../src/storage/sqliteStore.js';
import { KAIROS_VERSION } from '../src/version.js';
import {
  WorkspaceMemoryService,
  type RecallInput, type RecallResult, type RememberResult,
} from '../src/workspace/memoryService.js';
import { startMcpClient, type ClientWorkspace } from './clients/mcp.js';
import { fixture } from './replay/fixtures.js';

const cli = fileURLToPath(new URL('../../dist/cli/index.js', import.meta.url));
const entries = ['workspace', 'cli', 'mcp'] as const;
type Entry = typeof entries[number];
const scenarios = ['original', 'unrelated-edit', 'equivalent-refactor', 'indirect-change'] as const;
type Scenario = typeof scenarios[number];
const query = 'maxRetries';
const statement = 'maxRetries returns 3';
const scopeId = 'client-replay';
const bindings = {
  file: ['file:policy.js'],
  symbol: ['symbol:policy.js#maxRetries'],
  multi: ['symbol:policy.js#maxRetries', 'symbol:policy.js#quota'],
};
const ids = Object.keys(bindings) as (keyof typeof bindings)[];
type Decisions = Record<keyof typeof bindings, 'hit' | 'review'>;
interface ReplayClient {
  remember(input: { claimId: string; sources: string[]; statement: string }): Promise<RememberResult>;
  recall(input: RecallInput): Promise<RecallResult>;
  close(): Promise<void> | void;
}

const elapsed = (start: number) => Number((performance.now() - start).toFixed(3));

function subprocess(command: string, args: string[], cwd: string): string {
  const result = spawnSync(command, args, {
    cwd, encoding: 'utf8', timeout: 30_000, windowsHide: true,
    env: {
      ...getDefaultEnvironment(),
      GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
      GIT_TERMINAL_PROMPT: '0',
    },
  });
  if (result.error || result.status !== 0) {
    throw new Error(`Replay ${command === 'git' ? 'Git' : 'CLI'} subprocess failed (${result.error?.name ?? result.status})`);
  }
  return result.stdout.trim();
}

function git(repoRoot: string, ...args: string[]) {
  return subprocess('git', [
    '-c', 'user.email=replay@example.invalid', '-c', 'user.name=Kairos Replay',
    '-c', 'core.autocrlf=false', '-c', 'commit.gpgSign=false',
    '-c', 'core.hooksPath=.git/no-hooks', ...args,
  ], repoRoot);
}

function checkout(repoRoot: string, change: Scenario) {
  if (change === 'original') git(repoRoot, 'init', '-q', '-b', 'original', '--template=');
  else git(repoRoot, 'switch', '-qc', change, 'original');
  const program = fixture(change);
  writeFileSync(join(repoRoot, 'policy.js'), program.content);
  git(repoRoot, 'add', '--', 'policy.js');
  git(repoRoot, 'commit', '-qm', change);
  return { head: git(repoRoot, 'rev-parse', '--short', 'HEAD'), stillTrue: program.retries === 3 };
}

async function open(entry: Entry, options: ClientWorkspace): Promise<ReplayClient> {
  if (entry === 'workspace') return new WorkspaceMemoryService(options);
  if (entry === 'mcp') {
    const sdk = await startMcpClient(options);
    return {
      remember: input => sdk.call('memory_remember', input),
      recall: input => sdk.call('memory_recall', input),
      close: sdk.close,
    };
  }
  const run = <T>(...args: string[]): T => JSON.parse(subprocess(process.execPath, [
    '--disable-warning=ExperimentalWarning', cli, ...args, '--repo', options.repoRoot,
    '--db', options.dbPath, '--scope', options.scopeId, '--json',
  ], options.repoRoot));
  return {
    remember: async input => run<RememberResult>('remember', input.statement, '--claim-id', input.claimId,
      ...input.sources.flatMap(source => ['--source', source])),
    recall: async input => run<RecallResult>('recall', input.query, ...(input.autoSync === false ? ['--no-sync'] : [])),
    close() {},
  };
}

async function seed(entry: Entry, options: ClientWorkspace, head: string) {
  const client = await open(entry, options);
  try {
    const start = performance.now();
    for (const claimId of ids) {
      const response = await client.remember({ statement, claimId, sources: bindings[claimId] });
      assert.ok(response.ok && response.eligible && response.status === 'confirmed');
      assert.equal(response.claimId, claimId);
      assert.deepEqual(response.sources.map(ref => ref.sourceId), bindings[claimId]);
      assert.ok(response.sources.every(ref => ref.sourceVersion === `git:${head}`));
    }
    return { entry, rememberThreeMs: elapsed(start) };
  } finally {
    await client.close();
  }
}

function decisions(result: MemorySearchResult): Decisions {
  const hits = result.hits.map(hit => hit.claimId);
  const hints = result.staleHints.map(hint => hint.claimId);
  assert.deepEqual([...hits, ...hints].sort(), [...ids].sort(), 'A candidate was missing, duplicated or substituted');
  for (const hit of result.hits) {
    assert.equal(hit.statement, statement);
    assert.deepEqual(hit.sources.map(ref => ref.sourceId), bindings[hit.claimId as keyof typeof bindings]);
  }
  for (const hint of result.staleHints) {
    assert.deepEqual(Object.keys(hint).sort(), ['blockers', 'claimId', 'status']);
    assert.equal(hint.status, 'confirmed');
    assert.deepEqual(hint.blockers.map(reason => reason.code).sort(),
      ['source-digest-mismatch', 'source-version-mismatch']);
    for (const blocker of hint.blockers) {
      assert.ok(Object.keys(blocker).every(key => key === 'code' || key === 'sourceId'));
      assert.equal(blocker.sourceId, hint.claimId === 'file' ? bindings.file[0] : bindings.multi[1]);
    }
  }
  return Object.fromEntries(ids.map(id => [id, hits.includes(id) ? 'hit' : 'review'])) as Decisions;
}

function measureReopenedStore(dbPath: string, expected: Decisions) {
  const store = new SqliteMemoryStore(dbPath);
  try {
    const request = { scopeId, query, now: new Date().toISOString() };
    const start = performance.now();
    const result = store.searchMemory(request);
    const duration = elapsed(start);
    assert.deepEqual(decisions(result), expected, 'Reopened store diverged');
    return duration;
  } finally {
    store.close();
  }
}

async function probe(
  entry: Entry, options: ClientWorkspace, change: Scenario, { head, stillTrue }: ReturnType<typeof checkout>,
) {
  const opening = performance.now();
  const client = await open(entry, options);
  const start = entry === 'cli' ? null : elapsed(opening);
  let synced: Decisions;
  let noSync: Decisions;
  let summary: NonNullable<RecallResult['syncSummary']>;
  let noSyncMs: number;
  let recall: number;
  try {
    const before = performance.now();
    const cached = await client.recall({ query, autoSync: false });
    noSyncMs = elapsed(before);
    assert.ok(cached.ok && cached.scopeId === scopeId && cached.syncSummary === null);
    noSync = decisions(cached);
    assert.ok(ids.every(id => noSync[id] === 'hit'), 'Expected the unchanged seed snapshot');

    const after = performance.now();
    const fresh = await client.recall({ query });
    recall = elapsed(after);
    assert.ok(fresh.ok && fresh.scopeId === scopeId && fresh.syncSummary);
    summary = fresh.syncSummary;
    assert.equal(summary.head, head, 'The synchronizer did not observe the fixture commit');
    assert.equal(summary.workspaceDirty, false);
    synced = decisions(fresh);
    assert.deepEqual([...summary.driftedClaimIds].sort(), ids.filter(id => synced[id] === 'review').sort());
  } finally {
    await client.close();
  }
  const reopenedSearch = measureReopenedStore(options.dbPath, synced);
  return {
    entry, change, stillTrue, noSync, synced, updatedSources: summary.updatedSources, reopenedMatches: true,
    timingMs: { start, noSync: noSyncMs, recall, sync: summary.durationMs, reopenedSearch },
  };
}

/** A fresh SQLite snapshot for each cell prevents an earlier sync from changing a later no-sync result. */
export async function runClientReplay({ smoke = false } = {}) {
  const parent = realpathSync(tmpdir());
  const root = mkdtempSync(join(parent, 'kairos-client-'));
  const repoRoot = join(root, 'sample code');
  const seedPath = (entry: Entry) => join(root, `${entry}.sqlite`);
  try {
    mkdirSync(repoRoot);
    const original = checkout(repoRoot, 'original');
    const setup = [];
    for (const entry of entries) {
      setup.push(await seed(entry, { repoRoot, scopeId, dbPath: seedPath(entry) }, original.head));
    }
    const rows = [];
    for (const change of scenarios) {
      if (smoke && change !== 'original' && change !== 'indirect-change') continue;
      const version = change === 'original' ? original : checkout(repoRoot, change);
      assert.equal(version.stillTrue, change !== 'indirect-change', 'Unexpected fixture behavior');
      const expected: Decisions = {
        file: change === 'original' ? 'hit' : 'review',
        symbol: 'hit',
        multi: change === 'original' || change === 'unrelated-edit' ? 'hit' : 'review',
      };
      for (const entry of entries) {
        const dbPath = join(root, `${entry}-${change}.sqlite`);
        const source = new DatabaseSync(seedPath(entry), { readOnly: true });
        try {
          source.prepare('VACUUM INTO ?').run(dbPath);
        } finally {
          source.close();
        }
        const row = await probe(entry, { repoRoot, scopeId, dbPath }, change, version);
        assert.deepEqual(row.synced, expected, `${entry} diverged from the expected decisions for ${change}`);
        rows.push(row);
      }
    }
    return {
      schema: 'kairos-client-replay/1', evidence: 'synthetic-git-sqlite', smoke,
      kairos: KAIROS_VERSION, node: process.versions.node, platform: process.platform, arch: process.arch,
      decisionsPerMode: rows.length * ids.length, setup, rows,
    };
  } finally {
    if (realpathSync(root) !== root || dirname(root) !== parent) throw new Error('Unexpected replay directory');
    rmSync(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const report = await runClientReplay({ smoke: process.argv.includes('--smoke') });
  if (process.argv.includes('--json')) console.log(JSON.stringify(report, null, 2));
  else {
    console.log('Synthetic Git + SQLite replay. No-sync always hit all three claims.');
    console.log('The matrix shows synced decisions. Times in ms. Sync is included in recall.');
    console.table(report.rows.map(({ change, entry, stillTrue, synced, timingMs }) =>
      ({ change, entry, stillTrue, ...synced, ...timingMs })));
  }
}

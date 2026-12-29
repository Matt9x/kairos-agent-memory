import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { startMcpClient } from '../examples/clients/mcp.js';
import type { runClientReplay } from '../examples/client-replay.js';

test('SDK stdio surfaces structured errors and closes cleanly', { timeout: 45_000 }, async () => {
  const client = await startMcpClient({ repoRoot: process.cwd(), dbPath: ':memory:', scopeId: 'isolated' });
  try {
    assert.ok(client.tools.includes('memory_recall') && client.tools.includes('memory_remember'));
    await assert.rejects(client.call('memory_recall', { query: '' }), { code: 'INVALID_ARGUMENT' });
    assert.equal((await client.call('memory_status')).counts.total, 0);
  } finally {
    await client.close();
  }
  await client.close();
  await assert.rejects(client.call('memory_status'), /closed/);
});

test('workspace, CLI and SDK agree after Git drift, no-sync and SQLite reopen', { timeout: 120_000 }, () => {
  const cli = fileURLToPath(new URL('../examples/client-replay.js', import.meta.url));
  const raw = execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', cli, '--smoke', '--json'], {
    encoding: 'utf8', timeout: 110_000,
  });
  const report = JSON.parse(raw) as Awaited<ReturnType<typeof runClientReplay>>;
  assert.equal(report.rows.length, 6);
  assert.equal(report.decisionsPerMode, 18);
  const all = { file: 'hit', symbol: 'hit', multi: 'hit' };
  for (const change of ['original', 'indirect-change']) {
    const rows = report.rows.filter(row => row.change === change);
    assert.deepEqual(rows.map(row => row.entry), ['workspace', 'cli', 'mcp']);
    for (const row of rows) {
      assert.equal(row.stillTrue, change === 'original');
      assert.deepEqual(row.noSync, all);
      assert.deepEqual(row.synced, change === 'original' ? all : { file: 'review', symbol: 'hit', multi: 'review' });
      assert.equal(row.reopenedMatches, true);
      assert.equal(row.updatedSources, change === 'original' ? 0 : 2);
      const { start, noSync, recall, sync, reopenedSearch } = row.timingMs;
      if (row.entry === 'cli') assert.equal(start, null);
      else assert.ok(start !== null && start >= 0);
      for (const ms of [noSync, recall, sync, reopenedSearch]) assert.ok(Number.isFinite(ms) && ms >= 0);
      assert.ok(recall + 0.01 >= sync);
    }
  }
  assert.doesNotMatch(raw, /(?:maxRetries|quota|policy\.js|commandId|sourceDigest|sourceVersion|git:|[a-f0-9]{64}|[/\\]kairos-client-\w{6}[/\\])/);
});

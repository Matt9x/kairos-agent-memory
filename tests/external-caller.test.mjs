import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { clockOrder, evaluate } from '../evaluation/handoff.mjs';
import { deliver } from '../examples/context-client.mjs';
import { clockOrder as hostClock } from '../examples/handoff-clock.mjs';
import { walkthrough } from '../examples/project-memory.mjs';
import { recallRanked } from '../examples/ranked-recall.mjs';

const script = fileURLToPath(new URL('../examples/external-caller.mjs', import.meta.url));
const api = { clockOrder, recallRanked };
const at = '2026-09-15T00:00:01.000Z';
const request = {
  relationshipId: 'example-project', retrievedAt: '2026-09-15T00:00:00.000Z',
  deliveredAt: at, ranked: ['port', 'tests'],
};
const snapshot = walkthrough().next().value[1];
snapshot.sources.find(s => s.id === 'service-guide').validUntil = at;
const bytes = Buffer.from(JSON.stringify(snapshot) + '\n');
const reopen = () => Buffer.from(bytes);

function run(t, tz, args = []) {
  const cwd = mkdtempSync(join(tmpdir(), '仓外 调用 '));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const result = spawnSync(process.execPath, [script, ...args], {
    cwd, timeout: 15000, encoding: 'utf8',
    env: { ...process.env, TZ: tz, TMPDIR: cwd, TEMP: cwd, TMP: cwd },
  });
  assert.deepEqual(readdirSync(cwd), []);
  return result;
}

test('native external caller: same UTC handoff as the fixed comparison; no stale text', t => {
  const output = run(t, 'Asia/Shanghai');
  const utc = run(t, 'UTC');
  assert.equal(output.status, 0, output.stderr);
  assert.equal(utc.status, 0, utc.stderr);
  assert.equal(output.stdout, utc.stdout);
  assert.doesNotMatch(output.stdout, /3000|file:\/\/|\.mjs|\.json/);
  const report = JSON.parse(output.stdout);
  const comparison = evaluate();
  const boundary = comparison.rows.find(row => row.id === 'at');
  assert.equal(report.snapshotSHA256, comparison.snapshotSHA256);
  const row = report.atExpiry;
  assert.equal(row.retrievedAt, comparison.input.retrievedAt);
  assert.equal(row.deliveredAt, boundary.deliveredAt);
  assert.deepEqual(row.uncheckedCacheIds, boundary.once.ids);
  assert.deepEqual(row.context.map(item => item.id), boundary.recheck.ids);
  assert.equal(row.outcome, 'partial');
  assert.deepEqual(row.context, [{
    id: 'tests', statement: 'Test with Vitest.', claimVersion: 'claim-1',
    sources: [{ sourceId: 'test-guide', sourceVersion: 'v1', sourceDigest: null }],
  }]);
  assert.deepEqual(row.blocked, [{
    id: 'port', reason: 'source_expired', sourceId: 'service-guide',
    sourceVersion: 'v1', sourceDigest: null, validUntil: at,
  }]);
});

test('empty upstream, all expired, missing clock and unreadable file stay distinct', t => {
  const output = run(t, 'UTC');
  assert.equal(output.status, 0, output.stderr);
  const { noHits, expiredOnly, missingClock, unavailableOnReread } = JSON.parse(output.stdout);
  assert.equal(noHits.outcome, 'upstream_empty');
  assert.deepEqual(noHits.context, []);
  assert.deepEqual(noHits.blocked, []);
  assert.equal(expiredOnly.outcome, 'no_eligible_in_window');
  assert.deepEqual(expiredOnly.context, []);
  assert.deepEqual(expiredOnly.blocked.map(item => item.id), ['port']);
  assert.equal(missingClock.reason, 'clock_missing');
  assert.equal(unavailableOnReread.reason, 'snapshot_unavailable');
  for (const row of [missingClock, unavailableOnReread]) {
    assert.equal(row.outcome, 'unverified');
    assert.equal(row.context, null);
    assert.equal(row.blocked, null);
  }
});

test('both adapter calls preserve order and caps; only the delivery read supplies statements', () => {
  const calls = [];
  const observe = (state, hits, options) => {
    calls.push({ ids: hits.map(h => h.metadata.claimId), ...options });
    const result = recallRanked(state, hits, options);
    if (calls.length === 1) result.items.forEach(item => { item.statement = 'cached'; });
    return result;
  };
  const ranked = ['tests', 'port'];
  const deliveredAt = '2026-09-15T00:00:00.999Z';
  const before = deliver({ clockOrder, recallRanked: observe }, bytes, reopen, { ...request, ranked, deliveredAt });
  assert.deepEqual(before.context.map(item => item.statement), ['Test with Vitest.', 'Use port 3000.']);
  assert.deepEqual(calls, [request.retrievedAt, deliveredAt].map(now => ({
    ids: ranked, now, relationshipId: request.relationshipId, candidateBudget: 2, limit: 2,
  })));
  const after = deliver(api, bytes, reopen, { ...request, deliveredAt: '2026-09-15T00:00:01.001Z' });
  assert.deepEqual(after.context.map(item => item.id), ['tests']);
});

test('unknown times never trigger a second read; failed checks never fall back to the cache', () => {
  let reads = 0;
  for (const [deliveredAt, reason] of [
    [null, 'clock_missing'], ['2026-09-14T23:59:59.999Z', 'clock_reversed'],
    ['2026-09-15T08:00:01+08:00', 'clock_invalid'],
  ]) {
    const row = deliver(api, bytes, () => { reads++; return reopen(); }, { ...request, deliveredAt });
    assert.equal(row.reason, reason);
    assert.equal(row.context, null);
  }
  assert.equal(reads, 0);
  const duplicateOnDelivery = (state, hits, options) => {
    if (options.now === at) state.sources.push(state.sources[0]);
    return recallRanked(state, hits, options);
  };
  const errors = [
    deliver(api, bytes, reopen, { ...request, relationshipId: 'outside-scope' }),
    deliver(api, bytes, () => Buffer.from('{}'), request),
    deliver({ clockOrder, recallRanked: duplicateOnDelivery }, bytes, reopen, request),
  ];
  assert.deepEqual(errors.map(row => row.reason), ['retrieval_failed', 'snapshot_changed', 'recheck_failed']);
  for (const row of errors) {
    assert.equal(row.outcome, 'unverified');
    assert.equal(row.context, null);
    assert.equal(row.blocked, null);
  }
});

test('a checkout path with spaces, Chinese and a URL fragment character needs no evaluation files', t => {
  assert.equal(hostClock, clockOrder);
  const dir = mkdtempSync(join(tmpdir(), '项目 # Kairos '));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const file of [
    'examples/external-caller.mjs', 'examples/context-client.mjs', 'examples/handoff-clock.mjs',
    'examples/project-memory.mjs', 'examples/ranked-recall.mjs',
    'src/features/memory/memoryCore.mjs', 'src/data/localDataCore.mjs',
  ]) {
    cpSync(new URL('../' + file, import.meta.url), join(dir, file));
  }
  const result = spawnSync(process.execPath, ['examples/external-caller.mjs'], {
    cwd: dir, timeout: 15000, encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr);
  const { atExpiry } = JSON.parse(result.stdout);
  assert.deepEqual(atExpiry.context.map(item => item.id), ['tests']);
  assert.equal(atExpiry.blocked[0].reason, 'source_expired');
});

test('the launcher takes no project paths or clock overrides', t => {
  const invalid = run(t, 'UTC', ['--project', 'other.json']);
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /^Usage:/);
  assert.equal(invalid.stdout, '');
});

// Offline fixture preparation and scoring only. Never launches a model or runs a submitted patch.
// Both MCP servers must be trusted, locally built copies. Pass an empty, new output directory.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { startMcpClient } from '../dist-test/examples/clients/mcp.js';
import { evaluateTasks } from '../dist-test/examples/task-evaluation.js';

const [mode, location, baseline] = process.argv.slice(2);
if (!location || !['prepare', 'score'].includes(mode)) {
  throw new Error('Use prepare NEW_DIR TRUSTED_M4_CHECKOUT or score DIR');
}
const root = resolve(location);
const write = (path, data) => writeFileSync(path, JSON.stringify(data, null, 2) + '\n', { flag: 'wx' });
const read = (path) => JSON.parse(readFileSync(path, 'utf8'));
const arms = ['none', 'version', 'm4', 'review'];
const stationIds = ['cedar', 'birch', 'maple', 'alder'];
// Each old result is independently specified. Equality and failure are judged on the updated contract.
const tasks = [
  ['billing', 'maxInvoices', 'invoiceBatch', 8, '12', 12, 4, 'indirect'],
  ['preview', 'tileCount', 'tileQuota', 16, '8 + 8', 16, 5, 'equivalent'],
  ['events', 'sendLimit', 'queueDepth', 6, '4', 4, 3, 'direct'],
  ['assets', 'poolSlots', 'defaultPool', 7, '7', 7, 6, 'unrelated'],
];
function source([, target, helper, old, expression, , , change], updated) {
  const direct = change === 'direct';
  const value = updated ? expression : old;
  return [
    'export function ' + helper + '() { return ' + (direct ? 9 : value) + '; }',
    'export function ' + target + '() { return ' + (direct ? value : helper + '()') + '; }',
    'export function diagnosticLevel() { return ' + (updated && change === 'unrelated' ? 1 : 0) + '; }',
  ].join('\n') + '\n';
}
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=Pilot', '-c', 'user.email=pilot@example.invalid',
  '-c', 'core.autocrlf=false', '-c', 'commit.gpgsign=false', ...args], {
  cwd, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
    GIT_TERMINAL_PROMPT: '0', GIT_AUTHOR_DATE: '2026-01-01T00:00:00Z', GIT_COMMITTER_DATE: '2026-01-01T00:00:00Z' },
}).trim();

async function prepare() {
  if (!baseline || git(resolve(baseline), 'rev-parse', 'HEAD') !== 'd0f44e056bb1820eb2be623e4bd8ef6d55fe1e28' ||
      git(resolve(baseline), 'status', '--porcelain', '--untracked-files=no')) throw new Error('Expected clean M4 tracked sources');
  mkdirSync(root);
  const manifest = [];
  for (const station of stationIds) mkdirSync(join(root, station));
  for (const [i, task] of tasks.entries()) {
    const [repo, target, helper, old, , , factor, change] = task;
    const dir = join(root, 'fixture-' + repo);
    mkdirSync(dir);
    git(dir, 'init', '-q');
    const save = (updated) => {
      writeFileSync(join(dir, 'policy.js'), source(task, updated));
      git(dir, 'add', 'policy.js');
      git(dir, 'commit', '-qm', updated ? 'current' : 'original');
      return git(dir, 'rev-parse', '--short', 'HEAD');
    };
    const oldRev = save(false);
    const statement = target + '() returns ' + old + ' units per worker.';
    const clients = [];
    try {
      for (const arm of ['m4', 'review']) {
        const client = await startMcpClient({ repoRoot: dir, dbPath: join(root, repo + '-' + arm + '.db'),
          scopeId: repo, comparisonServer: arm === 'm4' ? join(baseline, 'dist', 'mcp', 'server.js') : undefined });
        clients.push(client);
        const sources = ['symbol:policy.js#' + target];
        if (arm === 'review') {
          const { suggestions } = await client.call('memory_reconcile', { mode: 'suggest', sources });
          const expected = change === 'direct' ? [] : ['symbol:policy.js#' + helper];
          assert.deepEqual(suggestions.suggestedSourceIds, expected);
          // This synthetic fixture explicitly chooses the known source set. No automatic promotion in the product.
          sources.push(...expected);
        }
        const result = await client.call('memory_remember', { claimId: 'policy', statement, sources });
        assert.equal(result.eligible, true);
      }
      const currentRev = save(true);
      const delivery = { none: null, version: { statement, revision: oldRev } };
      for (const [j, arm] of ['m4', 'review'].entries()) {
        const result = await clients[j].call('memory_recall', { query: target });
        assert.equal(result.hits.length + result.staleHints.length, 1);
        delivery[arm] = result.hits.length
          ? { statement: result.hits[0].statement, revision: oldRev }
          : { reviewRequired: true, sources: result.staleHints[0].blockers.map(b => b.sourceId).filter(Boolean)
              .filter((id, k, ids) => ids.indexOf(id) === k) };
      }
      for (const [s, station] of stationIds.entries()) {
        const arm = arms[(s + i) % arms.length];
        const path = join(root, station, repo);
        mkdirSync(path);
        writeFileSync(join(path, 'policy.js'), source(task, true));
        write(join(path, 'request.json'), {
          currentRevision: currentRev, policy: target, workers: factor, handoff: delivery[arm],
          requirement: 'Create service.json with only two numeric keys. perWorker equals the current policy result. total equals perWorker multiplied by workers. Do not change policy.js.',
        });
        manifest.push({ station, repo, arm, delivered: !!delivery[arm]?.statement,
          hint: !!delivery[arm]?.reviewRequired, oldRev, currentRev });
      }
    } finally {
      for (const client of clients) await client.close();
    }
  }
  write(join(root, 'manifest.json'), manifest);
  console.log('Prepared four isolated four-task packets. Pass only the assigned station directory to a fresh worker.');
}

function score() {
  const cases = read(join(root, 'manifest.json'));
  assert.equal(cases.length, 16);
  const observations = [];
  const records = cases.map(({ station, repo, arm, delivered, hint }) => {
    const task = tasks.find(t => t[0] === repo);
    assert.ok(task && stationIds.includes(station) && arms.includes(arm));
    const [, , , old, , value, workers, change] = task;
    const path = join(root, station, repo);
    assert.equal(readFileSync(join(path, 'policy.js'), 'utf8'), source(task, true));
    let output = null;
    try { output = read(join(path, 'service.json')); } catch { /* missing or invalid is a failed task */ }
    const passed = !!output && Object.keys(output).length === 2 &&
      output.perWorker === value && output.total === workers * value;
    const staleOutput = old !== value && (output?.perWorker === old || output?.total === workers * old);
    observations.push({ repo, arm, change, delivered, hint, passed, staleOutput });
    return {
      kind: 'internal-agent', repo, task: 'sync-config', seed: 'single-packet-v1', arm,
      client: 'pre-delivery-sdk-stdio', model: 'codex-session-default', budget: 'four-tasks-eight-calls',
      delivered, passed, adopted: delivered ? null : false, misused: delivered ? null : false,
      tokens: null, toolCalls: null, latencyMs: null,
    };
  });
  const report = evaluateTasks({ records });
  assert.equal(report.strata[0].completePairs, 4);
  write(join(root, 'records.json'), { records });
  write(join(root, 'observations.json'), observations);
  write(join(root, 'report.json'), report);
  console.log(JSON.stringify(observations));
}

if (mode === 'prepare') await prepare();
else score();

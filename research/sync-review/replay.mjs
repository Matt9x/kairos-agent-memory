/** Offline, generated repositories only. Patch and compile temporary copies of a pinned input. */
import assert from 'node:assert/strict';
import cp, { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync,
} from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const input = '3f07a9701457c1ff7529f7b14b2f6cb7410f59a6';
const here = dirname(fileURLToPath(import.meta.url));
const root = realpathSync.native(join(here, '../..'));
const scratch = join(root, 'tmp');
mkdirSync(scratch, { recursive: true });
assert.equal(realpathSync.native(scratch), scratch);
const home = mkdtempSync(join(scratch, 'kairos-sync-review-'));
const build = { base: join(home, 'base'), candidate: join(home, 'candidate') };
const checks = process.argv.includes('--checks');
const timing = process.argv.includes('--timings');
const zero = process.platform === 'win32' ? 'NUL' : '/dev/null';
const sha = data => createHash('sha256').update(data).digest('hex');
const command = (cwd, exe, args, data) => execFileSync(exe, args, {
  cwd, input: data, stdio: 'pipe', maxBuffer: 64 * 1024 * 1024, windowsHide: true, timeout: 180_000,
});
const git = (cwd, ...args) => command(cwd, 'git', args);
const node = (cwd, ...args) => command(cwd, process.execPath, ['--disable-warning=ExperimentalWarning', ...args]);

// No checkout or index operations in the running project. Read the exact Git blobs once.
function inputs() {
  const paths = ['src', 'examples', 'tsconfig.json', 'tsconfig.test.json',
    'scripts/handoff-timings.mjs', 'tests/git-workspace-sync.test.ts'];
  const files = git(root, 'ls-tree', '-r', '--name-only', '-z', input, '--', ...paths)
    .toString().split('\0').filter(p => p && (paths.includes(p) || p.endsWith('.ts')));
  for (const p of files) assert.match(p, /^(?!.*\.\.)[\w.-]+(?:\/[\w.-]+)*$/);
  const batch = command(root, 'git', ['cat-file', '--batch'], files.map(p => input + ':' + p + '\n').join(''));
  let cursor = 0;
  for (const file of files) {
    const end = batch.indexOf(10, cursor);
    const [, size] = /^\w+ blob (\d+)$/.exec(batch.toString('utf8', cursor, end));
    cursor = end + 1;
    for (const dir of Object.values(build)) {
      const target = join(dir, file);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, batch.subarray(cursor, cursor + Number(size)), { flag: 'wx' });
    }
    cursor += Number(size) + 1;
  }
  assert.equal(cursor, batch.length);
}

function prepare(which) {
  const dir = build[which];
  git(dir, 'init', '-q');
  const apply = patch => git(dir, 'apply', '--no-index', '--unidiff-zero', join(here, patch));
  const verify = (file, hash) => assert.equal(sha(readFileSync(join(dir, file))), hash);
  verify('src/code-provenance/gitSync.ts', 'a001ed07c934770983ba548c6157eeb8aa3fed72ab7936ff1bcd8762c680f3c1');
  if (which === 'candidate') {
    apply('skip-diff.patch');
    verify('src/code-provenance/gitSync.ts', 'a63c9924add34432975e71a2cce1387debfa3f18c1369b4d4d46be8882ba3f8e');
    if (checks) {
      apply('regressions.patch');
      verify('tests/git-workspace-sync.test.ts', 'b106012e8db360f7a5743e4e4878c703f0a661d1545427806666993b0e545c5a');
    }
  }
  if (timing) {
    apply('dirty-fixture.patch');
    verify('scripts/handoff-timings.mjs', '643417a38567bba3924a8f899d98a24b94d91b704f9ebd1fd9ad4456c35a91ac');
  }
  const tsc = join(root, 'node_modules/typescript/bin/tsc');
  node(dir, tsc, '-p', 'tsconfig.json');
  if (checks || timing) node(dir, tsc, '-p', 'tsconfig.test.json');
  if (checks) {
    const output = node(dir, '--test', '--test-concurrency=1', 'dist-test/tests/git-workspace-sync.test.js').toString();
    assert.match(output, new RegExp('pass ' + (which === 'base' ? 2 : 5) + '\\b'));
  }
}

// Let the real status finish before injecting the controlled write. Restore
// Node's shared binding before the next operation, even on a failed assertion.
function observe(service, atStatus) {
  const calls = [];
  const original = cp.execFileSync;
  cp.execFileSync = new Proxy(original, {
    apply(target, self, args) {
      const name = args[0] === 'git' ? args[1][0] : null;
      if (name) calls.push(name);
      const out = Reflect.apply(target, self, args);
      if (name === 'status' && atStatus) {
        assert.equal(out, '');
        atStatus();
      }
      return out;
    },
  });
  syncBuiltinESMExports();
  try {
    const { updatedSources, workspaceDirty, driftedClaimIds } = service.sync();
    const row = service.store.readMemoryScope(service).sources.find(s => s.id === 'file:policy.ts');
    if (row) assert.equal(row.content, policy(5));
    return { calls, updatedSources, workspaceDirty, driftedClaimIds,
      version: row ? row.source_version.split(':')[0] : null };
  } finally {
    cp.execFileSync = original;
    syncBuiltinESMExports();
  }
}

const policy = value => 'export const quota = ' + value + ';\n';
async function probes(which) {
  const { WorkspaceMemoryService } = await import(pathToFileURL(join(build[which], 'dist/workspace/memoryService.js')));
  const results = {};
  for (const mode of ['fresh', 'changed', 'unboundAfterStatus', 'boundAfterStatus']) {
    const repoRoot = join(home, which + '-' + mode);
    mkdirSync(repoRoot);
    const save = value => writeFileSync(join(repoRoot, 'policy.ts'), policy(value));
    git(repoRoot, 'init', '-q');
    save(3);
    git(repoRoot, 'add', 'policy.ts');
    git(repoRoot, '-c', 'user.name=Fixture', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'Fixture');
    const service = new WorkspaceMemoryService({ repoRoot, dbPath: ':memory:' });
    try {
      const bound = mode === 'boundAfterStatus';
      if (bound) await service.remember({ claimId: 'fact', statement: 'quota is three', sources: ['file:policy.ts'] });
      if (mode === 'changed') save(5);
      const first = observe(service, mode.endsWith('AfterStatus') ? () => save(5) : undefined);
      const next = observe(service);
      const skipped = which === 'candidate' && mode !== 'changed';
      const delayed = skipped && mode === 'unboundAfterStatus';
      const absent = mode === 'fresh';
      assert.deepEqual(first.calls, skipped ? ['rev-parse', 'status'] : ['rev-parse', 'status', 'diff']);
      assert.deepEqual(next.calls, absent && skipped ? ['rev-parse', 'status'] : ['rev-parse', 'status', 'diff']);
      assert.equal(first.workspaceDirty, mode === 'changed');
      assert.equal(next.workspaceDirty, !absent);
      assert.equal(first.updatedSources, absent || delayed ? 0 : 1);
      assert.equal(next.updatedSources, delayed ? 1 : 0);
      assert.deepEqual(first.driftedClaimIds, bound ? ['fact'] : []);
      const version = absent ? null : bound && skipped ? 'git' : 'dirty';
      assert.equal(first.version, delayed ? null : version);
      assert.equal(next.version, version);
      if (bound) assert.equal(service.explain('fact').eligible, false);
      results[mode] = { first, next };
    } finally {
      service.close();
    }
  }
  return results;
}

function timings() {
  const samples = [];
  for (let round = 1; round <= 4; round++) {
    for (const dirty of round % 2 ? [false, true] : [true, false]) {
      const order = (round % 2 === 1) !== dirty ? ['base', 'candidate'] : ['candidate', 'base'];
      for (const which of order) {
        const content = JSON.parse(node(build[which], 'scripts/handoff-timings.mjs', '--sample', ...(dirty ? ['--dirty'] : [])));
        assert.equal(content.workingTree, dirty ? 'modified' : 'clean');
        assert.equal(content.warm.length, 4);
        samples.push({ round, which, content });
      }
    }
  }
  return samples;
}

try {
  const empty = join(home, 'empty');
  mkdirSync(empty);
  for (const key of Object.keys(process.env)) if (/^(GIT_|KAIROS_)/i.test(key)) delete process.env[key];
  Object.assign(process.env, {
    HOME: empty, USERPROFILE: empty, XDG_CONFIG_HOME: empty, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: zero,
    GIT_TERMINAL_PROMPT: '0', GIT_ATTR_NOSYSTEM: '1', GIT_NO_LAZY_FETCH: '1', GIT_TEMPLATE_DIR: empty,
    GIT_CONFIG_COUNT: '2', GIT_CONFIG_KEY_0: 'core.hooksPath', GIT_CONFIG_VALUE_0: empty,
    GIT_CONFIG_KEY_1: 'core.autocrlf', GIT_CONFIG_VALUE_1: 'false', TMP: home, TEMP: home, TMPDIR: home,
  });
  inputs();
  for (const which of Object.keys(build)) prepare(which);
  const report = { input, decision: 'reject', base: await probes('base'), candidate: await probes('candidate') };
  if (checks) report.gitTestsPassed = { base: 2, candidate: 5 };
  if (timing) report.samples = timings();
  console.log(JSON.stringify(report, null, 2));
} finally {
  assert.ok(dirname(home) === scratch && basename(home).startsWith('kairos-sync-review-') && realpathSync.native(home) === home);
  rmSync(home, { recursive: true, force: true, maxRetries: 3 });
}

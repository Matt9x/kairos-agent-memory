import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync, execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WorkspaceMemoryService } from '../src/index.js';
import { seedLegacyDatabase } from './fixtures/storage-legacy.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const CLI = join(ROOT, 'dist', 'cli', 'index.js');

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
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

const STATEMENT = 'verifyToken validates tokens with the valid- prefix in src/auth.ts.';

function initRepo(): string {
  const repo = mkdtempSync(join(tmpdir(), 'kairos-m4-cli-'));
  git(repo, ['init', '-q']);
  git(repo, ['config', 'user.email', 'kairos-test@example.invalid']);
  git(repo, ['config', 'user.name', 'Kairos Test']);
  git(repo, ['config', 'core.autocrlf', 'false']);
  writeFiles(repo, { 'src/auth.ts': AUTH_TS });
  commitAll(repo, 'initial commit');
  return repo;
}

function cleanEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of Object.keys(env)) if (key.startsWith('KAIROS_')) delete env[key];
  return env;
}

function runCli(cwd: string, args: string[]): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', CLI, ...args], {
    cwd,
    env: cleanEnv(),
    encoding: 'utf8',
    timeout: 30_000,
  });
  if (result.error) throw result.error;
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

test('CLI end-to-end: init, sync, doctor, inspect, recall and JSONL trace export', { timeout: 90_000 }, async () => {
  assert.ok(existsSync(CLI), 'dist/cli/index.js must exist; run npm run build before tests');
  const repo = initRepo();
  const artifacts = mkdtempSync(join(tmpdir(), 'kairos-m4-cli-trace-'));
  const traceFile = join(artifacts, 'events.jsonl');
  let service: WorkspaceMemoryService | undefined;

  try {
    // 1. kairos init
    const init = runCli(repo, ['init', '--scope', 'workspace']);
    assert.equal(init.status, 0, init.stderr);
    assert.equal(init.stderr, '');
    assert.match(init.stdout, /Kairos initialized/);
    assert.match(init.stdout, /\.kairos[\\/]memory\.db/);
    assert.match(init.stdout, /\.gitignore/);
    assert.match(init.stdout, /"mcpServers"/);
    assert.match(init.stdout, /server\.js/);
    assert.doesNotMatch(init.stdout, /"npx"/);
    assert.match(init.stdout, /\.cursor\/mcp\.json/);
    assert.match(init.stdout, /\.codex\/config\.toml/);
    assert.match(init.stdout, /\[mcp_servers\.kairos\]/);
    assert.ok(existsSync(join(repo, '.kairos', 'memory.db')), 'init must create .kairos/memory.db');

    // Seed one strict-policy claim, confirm it, then let its source drift in a later commit.
    service = new WorkspaceMemoryService({
      repoRoot: repo,
      scopeId: 'workspace',
      defaultPolicy: 'grounded',
      provenanceGranularity: 'symbol',
    });
    const remembered = await service.remember({
      statement: STATEMENT,
      sources: ['symbol:src/auth.ts#verifyToken'],
      policy: 'strict',
    });
    assert.equal(remembered.status, 'candidate');
    const claimId = remembered.claimId;
    const initiallyRefreshed = await service.reconcile({ mode: 'refresh', claimId });
    assert.equal(initiallyRefreshed.status, 'confirmed');
    assert.equal(initiallyRefreshed.eligible, true);
    service.close();
    service = undefined;

    const changed = AUTH_TS.replace(
      "return token.startsWith('valid-');",
      "return token.startsWith('valid-') && token.length >= 12;",
    );
    writeFiles(repo, { 'src/auth.ts': changed });
    commitAll(repo, 'change verifyToken logic');

    // 2. kairos sync — detects the drift through the tracked symbol source.
    const sync = runCli(repo, ['sync']);
    assert.equal(sync.status, 0, sync.stderr);
    assert.equal(sync.stderr, '');
    assert.match(sync.stdout, /Drifted claims \(1\)/);
    assert.ok(sync.stdout.includes(claimId));
    assert.match(sync.stdout, /updated sources: 1/);

    // 3. kairos recall — clear separation of Eligible Hits and Stale Hints; no payload leak in hints.
    const recall = runCli(repo, ['recall', 'verifyToken', '--no-sync', '--trace', traceFile]);
    assert.equal(recall.status, 0, recall.stderr);
    assert.match(recall.stdout, /Eligible Hits \(0\)/);
    assert.match(recall.stdout, /Stale Hints \(1\) — NOT eligible/);
    assert.ok(recall.stdout.includes(claimId));
    assert.match(recall.stdout, /source-digest-mismatch/);
    assert.ok(!recall.stdout.includes(STATEMENT), 'stale hint output must not disclose the claim statement');

    // 4. kairos doctor — lists drift with blocker codes, non-leaking; --strict returns non-zero.
    const doctor = runCli(repo, ['doctor', '--no-sync']);
    assert.equal(doctor.status, 0, doctor.stderr);
    assert.equal(doctor.stderr, '');
    assert.match(doctor.stdout, /Issues \(1\): 1 drifted, 0 pending/);
    assert.ok(doctor.stdout.includes(claimId));
    assert.match(doctor.stdout, /source-digest-mismatch/);
    assert.match(doctor.stdout, /source-version-mismatch/);
    assert.ok(!doctor.stdout.includes(STATEMENT), 'doctor must not leak claim payloads');
    assert.match(doctor.stdout, /Result: ISSUES FOUND/);

    const doctorStrict = runCli(repo, ['doctor', '--strict', '--no-sync']);
    assert.equal(doctorStrict.status, 1, 'doctor --strict must exit non-zero when drift exists');
    assert.match(doctorStrict.stdout, /Result: ISSUES FOUND \(--strict\)/);

    // 5. kairos inspect <claimId> — full state, immutable historical refs, transitions, live eligibility.
    const inspect = runCli(repo, ['inspect', claimId, '--no-sync']);
    assert.equal(inspect.status, 0, inspect.stderr);
    assert.ok(inspect.stdout.includes(`Claim ${claimId}`));
    assert.ok(inspect.stdout.includes(STATEMENT));
    assert.match(inspect.stdout, /status: +confirmed/);
    assert.match(inspect.stdout, /historical source refs \(immutable\): 1/);
    assert.match(inspect.stdout, /1\. symbol:src\/auth\.ts#verifyToken @ git:[0-9a-f]+ digest=[0-9a-f]{64}/);
    assert.match(inspect.stdout, /state transitions: 1/);
    assert.match(inspect.stdout, /candidate -> confirmed at/);
    assert.match(inspect.stdout, /eligibility: +BLOCKED/);
    assert.match(inspect.stdout, /blocker: source-digest-mismatch \(symbol:src\/auth\.ts#verifyToken\)/);

    // 6. Trace JSONL attached to recall: every line is a complete TraceEvent JSON object.
    const traceText = readFileSync(traceFile, 'utf8');
    assert.ok(traceText.endsWith('\n'), 'JSONL trace must be newline terminated');
    const traceEvents = traceText.trim().split('\n').map((line) => JSON.parse(line) as Record<string, unknown>);
    assert.ok(traceEvents.length >= 2);
    for (const event of traceEvents) {
      assert.equal(typeof event.type, 'string');
      assert.equal(typeof event.timestamp, 'string');
      assert.equal(event.scopeId, 'workspace');
    }
    assert.ok(traceEvents.some((event) => event.type === 'search' && event.hitCount === 0 && event.staleHintCount === 1));
    assert.ok(traceEvents.some((event) => event.type === 'stale-hint' && event.claimId === claimId));
    assert.ok(traceEvents.some((event) => event.type === 'mcp-tool' || event.type === 'search'));

    // 7. After re-reading the source, refresh via the service; CLI recall + strict doctor recover.
    service = new WorkspaceMemoryService({
      repoRoot: repo,
      scopeId: 'workspace',
      defaultPolicy: 'grounded',
      provenanceGranularity: 'symbol',
    });
    const refreshed = await service.reconcile({ mode: 'refresh', claimId });
    assert.equal(refreshed.status, 'confirmed');
    assert.equal(refreshed.eligible, true);
    service.close();
    service = undefined;

    const recalledJson = runCli(repo, ['recall', 'verifyToken', '--no-sync', '--json']);
    assert.equal(recalledJson.status, 0, recalledJson.stderr);
    const parsedRecall = JSON.parse(recalledJson.stdout) as {
      hits: Array<{ claimId: string; statement: string }>;
      staleHints: unknown[];
    };
    assert.deepEqual(parsedRecall.hits.map((hit) => hit.claimId), [claimId]);
    assert.equal(parsedRecall.hits[0]!.statement, STATEMENT);
    assert.deepEqual(parsedRecall.staleHints, []);

    const inspectAfter = runCli(repo, ['inspect', claimId]);
    assert.equal(inspectAfter.status, 0, inspectAfter.stderr);
    assert.match(inspectAfter.stdout, /state transitions: 3/);
    assert.match(inspectAfter.stdout, /confirmed -> needs_review at/);
    assert.match(inspectAfter.stdout, /needs_review -> confirmed at/);
    assert.match(inspectAfter.stdout, /eligibility: +ELIGIBLE/);

    const cleanDoctor = runCli(repo, ['doctor', '--strict', '--no-sync']);
    assert.equal(cleanDoctor.status, 0, 'doctor --strict must exit 0 when no issues exist');
    assert.match(cleanDoctor.stdout, /Issues \(0\): 0 drifted, 0 pending/);
    assert.match(cleanDoctor.stdout, /Result: PASS \(--strict\)/);

    // 8. Missing claim inspection exits non-zero; unknown command is a clean stderr error.
    const missing = runCli(repo, ['inspect', 'claim-does-not-exist']);
    assert.equal(missing.status, 1);
    assert.match(missing.stdout, /not found/);

    const bad = runCli(repo, ['definitely-not-a-command']);
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /Unknown command/);
  } finally {
    service?.close();
    removeTree(repo);
    removeTree(artifacts);
  }
});

test('CLI remember/reconcile: strict candidate -> refresh confirm -> eligible recall', { timeout: 60_000 }, async () => {
  const repo = initRepo();
  try {
    const init = runCli(repo, ['init', '--scope', 'cli-demo']);
    assert.equal(init.status, 0, init.stderr);

    const remember = runCli(repo, [
      'remember', STATEMENT,
      '--source', 'symbol:src/auth.ts#verifyToken',
      '--policy', 'strict',
      '--scope', 'cli-demo',
      '--json',
    ]);
    assert.equal(remember.status, 0, remember.stderr);
    const remembered = JSON.parse(remember.stdout) as {
      ok: boolean; claimId: string; status: string; policy: string; eligible: boolean;
    };
    assert.equal(remembered.ok, true);
    assert.equal(remembered.status, 'candidate');
    assert.equal(remembered.policy, 'strict');
    assert.equal(remembered.eligible, false);

    const before = runCli(repo, ['recall', 'verifyToken', '--scope', 'cli-demo', '--no-sync']);
    assert.equal(before.status, 0, before.stderr);
    assert.match(before.stdout, /Eligible Hits \(0\)/);
    assert.match(before.stdout, /Stale Hints \(0\)/);

    const refresh = runCli(repo, ['reconcile', 'refresh', remembered.claimId, '--scope', 'cli-demo', '--json']);
    assert.equal(refresh.status, 0, refresh.stderr);
    const refreshed = JSON.parse(refresh.stdout) as {
      ok: boolean; status: string; eligible: boolean; confirmed: boolean; refreshed: boolean;
    };
    assert.equal(refreshed.ok, true);
    assert.equal(refreshed.status, 'confirmed');
    assert.equal(refreshed.eligible, true);
    assert.equal(refreshed.confirmed, true);
    assert.equal(refreshed.refreshed, false);

    const after = runCli(repo, ['recall', 'verifyToken', '--scope', 'cli-demo', '--no-sync']);
    assert.equal(after.status, 0, after.stderr);
    assert.match(after.stdout, /Eligible Hits \(1\)/);
    assert.ok(after.stdout.includes(remembered.claimId));
    assert.match(after.stdout, /Stale Hints \(0\)/);

    // retire an obsolete memory: archive removes it from retrieval/diagnostics; delete hides it.
    const archive = runCli(repo, ['reconcile', 'archive', remembered.claimId, '--scope', 'cli-demo', '--json']);
    assert.equal(archive.status, 0, archive.stderr);
    const archived = JSON.parse(archive.stdout) as { retired: boolean; status: string };
    assert.equal(archived.retired, true);
    assert.equal(archived.status, 'archived');
    const afterArchive = runCli(repo, ['recall', 'verifyToken', '--scope', 'cli-demo', '--no-sync']);
    assert.equal(afterArchive.status, 0, afterArchive.stderr);
    assert.match(afterArchive.stdout, /Eligible Hits \(0\)/);
    assert.match(afterArchive.stdout, /Stale Hints \(0\)/);
    assert.equal(runCli(repo, ['doctor', '--strict', '--scope', 'cli-demo', '--no-sync']).status, 0);

    const deleteArgs = [
      'reconcile', 'delete', remembered.claimId, '--scope', 'cli-demo',
      '--receipt-id', 'cli-receipt-1', '--command-id', 'cli-delete-1', '--json',
    ];
    const remove = runCli(repo, deleteArgs);
    assert.equal(remove.status, 0, remove.stderr);
    const removed = JSON.parse(remove.stdout) as { retired: boolean; status: string };
    assert.equal(removed.retired, true);
    assert.equal(removed.status, 'trashed');
    assert.equal(runCli(repo, ['inspect', remembered.claimId, '--scope', 'cli-demo']).status, 1);

    // Same commandId retry succeeds idempotently even though the claim is now receipt-hidden.
    const removeRetry = runCli(repo, deleteArgs);
    assert.equal(removeRetry.status, 0, removeRetry.stderr);
    const removedRetry = JSON.parse(removeRetry.stdout) as { retired: boolean; status: string };
    assert.equal(removedRetry.retired, true);
    assert.equal(removedRetry.status, 'trashed');

    const textRemember = runCli(repo, [
      'remember', 'second fact',
      '--source', 'file:src/auth.ts',
      '--scope', 'cli-demo',
    ]);
    assert.equal(textRemember.status, 0, textRemember.stderr);
    assert.match(textRemember.stdout, /Remembered .* \[confirmed\] \(policy grounded, eligible=true\)/);
  } finally {
    removeTree(repo);
  }
});


test('CLI module is import-safe and exports runCli without executing the binary', async () => {
  const before = process.exitCode;
  const mod = await import('../src/cli/index.js');
  assert.equal(typeof mod.runCli, 'function');
  assert.equal(process.exitCode, before, 'importing the CLI module must not mutate process.exitCode');
  const help = await mod.runCli(['--version']);
  assert.equal(help, 0);
});

test('legacy adoption is explicit, init-only and produces a local MCP config with the same database and policy', () => {
  const repo = initRepo();
  try {
    const db = join(repo, 'legacy.sqlite');
    seedLegacyDatabase(db, 3, {
      kind: 'delete', scopeId: 'old', claimId: 'removed', commandId: 'c1', receiptId: 'r1',
      now: '2026-01-01T00:00:00.000Z',
    });
    const flags = ['--db', db, '--scope', 'old', '--require-review', '--json'];
    const before = readFileSync(db);
    const initial = runCli(repo, ['init', ...flags]);
    assert.equal(initial.status, 1);
    assert.match(initial.stderr, /WORKSPACE_SCOPE_UNBOUND/);
    const implicit = runCli(repo, ['inspect', 'survivor', '--adopt-unbound-scope', ...flags]);
    assert.equal(implicit.status, 1);
    assert.match(implicit.stderr, /only valid with init/);
    assert.deepEqual(readFileSync(db), before);
    const explicit = runCli(repo, ['init', '--adopt-unbound-scope', ...flags]);
    assert.equal(explicit.status, 0, explicit.stderr);
    const result = JSON.parse(explicit.stdout);
    assert.equal(result.schemaVersion, 4);
    const config = result.mcp.mcpServers.kairos;
    assert.equal(config.command, process.execPath);
    assert.ok(existsSync(config.args[0]));
    assert.ok(config.args.includes('--require-review'));
    assert.ok(!config.args.includes('--adopt-unbound-scope'));
    assert.equal(config.args[config.args.indexOf('--db') + 1], db);
    assert.equal(config.args[config.args.indexOf('--scope') + 1], 'old');
    assert.equal(runCli(repo, ['inspect', 'survivor', ...flags]).status, 0);
    assert.equal(runCli(repo, ['inspect', 'removed', ...flags]).status, 1);
  } finally {
    removeTree(repo);
  }
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { spawn, execFileSync, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmdirSync, unlinkSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SERVER = join(ROOT, 'dist', 'mcp', 'server.js');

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

function initRepo(): string {
  const repo = mkdtempSync(join(tmpdir(), 'kairos-m4-mcp-'));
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
  for (const key of Object.keys(env)) {
    if (key.startsWith('KAIROS_')) delete env[key];
  }
  return env;
}

interface JsonRpcMessage {
  jsonrpc?: unknown;
  id?: unknown;
  method?: unknown;
  result?: unknown;
  error?: unknown;
  [key: string]: unknown;
}

class RawMcpProcess {
  readonly child: ChildProcessWithoutNullStreams;
  readonly rawLines: string[] = [];
  readonly messages: JsonRpcMessage[] = [];
  readonly pollution: string[] = [];
  stderr = '';
  buffer = '';
  private nextId = 1;
  private readonly pending = new Map<number, {
    resolve: (result: unknown) => void;
    reject: (error: Error) => void;
    timer: NodeJS.Timeout;
  }>();
  private exited = false;

  constructor(serverPath: string, args: string[], cwd: string, env: NodeJS.ProcessEnv) {
    this.child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', serverPath, ...args], {
      cwd,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.child.stderr.on('data', (chunk: Buffer) => { this.stderr += chunk.toString('utf8'); });
    this.child.stdout.on('data', (chunk: Buffer) => this.onStdout(chunk));
    this.child.on('exit', () => {
      this.exited = true;
      for (const [id, entry] of this.pending) {
        clearTimeout(entry.timer);
        entry.reject(new Error(`MCP server exited before responding to request ${id}. stderr: ${this.stderr}`));
      }
      this.pending.clear();
    });
  }

  private onStdout(chunk: Buffer): void {
    this.buffer += chunk.toString('utf8');
    let index: number;
    while ((index = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, index);
      this.buffer = this.buffer.slice(index + 1);
      if (!line.trim()) continue;
      this.rawLines.push(line);
      let parsed: unknown;
      try {
        parsed = JSON.parse(line);
      } catch (error) {
        this.pollution.push(line);
        continue;
      }
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
        this.pollution.push(line);
        continue;
      }
      const message = parsed as JsonRpcMessage;
      this.messages.push(message);
      if (message.jsonrpc !== '2.0') this.pollution.push(line);
      const isResponse = typeof message.id === 'number'
        && (Object.hasOwn(message, 'result') || Object.hasOwn(message, 'error'));
      if (!isResponse && message.method === undefined) this.pollution.push(line);
      if (typeof message.id === 'number') {
        const entry = this.pending.get(message.id);
        if (entry) {
          clearTimeout(entry.timer);
          this.pending.delete(message.id);
          if (message.error !== undefined) entry.reject(new Error(JSON.stringify(message.error)));
          else entry.resolve(message.result);
        }
      }
    }
  }

  request(method: string, params?: Record<string, unknown>, timeoutMs = 30_000): Promise<unknown> {
    const id = this.nextId++;
    const message: Record<string, unknown> = { jsonrpc: '2.0', id, method };
    if (params !== undefined) message.params = params;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Timed out waiting for MCP response to ${method} (id=${id}). stderr: ${this.stderr}`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.child.stdin.write(`${JSON.stringify(message)}\n`);
    });
  }

  notify(method: string, params?: Record<string, unknown>): void {
    const message: Record<string, unknown> = { jsonrpc: '2.0', method };
    if (params !== undefined) message.params = params;
    this.child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  async end(): Promise<number | null> {
    try { this.child.stdin.end(); } catch { /* already closed */ }
    if (!this.exited) {
      await new Promise<void>((resolveExit) => {
        const timer = setTimeout(() => {
          if (!this.exited) this.child.kill();
        }, 2_000);
        this.child.once('exit', () => { clearTimeout(timer); resolveExit(); });
      });
    }
    return this.child.exitCode;
  }
}

interface ToolPayload {
  ok?: boolean;
  claimId?: string;
  status?: string;
  eligible?: boolean;
  blockers?: Array<{ code: string; sourceId?: string }>;
  hits?: Array<{ claimId: string; statement: string }>;
  staleHints?: Array<{ claimId: string; status: string; blockers: Array<{ code: string; sourceId?: string }> }>;
  changes?: Array<{ claimId: string; from: string; to: string }>;
  counts?: Record<string, number>;
  [key: string]: unknown;
}

function parseToolResult(result: unknown): { isError: boolean; payload: ToolPayload; structuredContent: unknown; text: string } {
  assert.ok(result !== null && typeof result === 'object', 'tool result must be an object');
  const entry = result as Record<string, unknown>;
  assert.ok(Array.isArray(entry.content), 'tool result.content must be an array');
  const first = (entry.content as Array<Record<string, unknown>>)[0];
  assert.equal(first?.type, 'text');
  assert.equal(typeof first?.text, 'string');
  const text = first!.text as string;
  const payload = JSON.parse(text) as ToolPayload;
  return { isError: entry.isError === true, payload, structuredContent: entry.structuredContent, text };
}

test('MCP stdio server: full lifecycle, stdio purity, drift gate, stale hints and refresh', { timeout: 90_000 }, async () => {
  assert.ok(existsSync(SERVER), 'dist/mcp/server.js must exist; run npm run build before tests');
  const repo = initRepo();
  const artifacts = mkdtempSync(join(tmpdir(), 'kairos-m4-mcp-trace-'));
  const traceFile = join(artifacts, 'trace.jsonl');
  const client = new RawMcpProcess(SERVER, [
    '--repo', repo,
    '--scope', 'mcp-scope',
    '--policy', 'grounded',
    '--trace-file', traceFile,
  ], repo, cleanEnv());

  try {
    // 1. initialize -> tools/list
    const initializeResult = await client.request('initialize', {
      protocolVersion: '2025-11-25',
      capabilities: {},
      clientInfo: { name: 'kairos-e2e-test', version: '1.0.0' },
    }) as Record<string, unknown>;
    assert.ok(typeof initializeResult.protocolVersion === 'string');
    assert.deepEqual(initializeResult.serverInfo, { name: 'kairos-agent-memory', version: '0.3.0-dev.0' });
    assert.ok(initializeResult.capabilities && typeof initializeResult.capabilities === 'object');
    client.notify('notifications/initialized');

    const listed = await client.request('tools/list', {}) as { tools: Array<Record<string, unknown>> };
    const names = listed.tools.map((tool) => tool.name);
    assert.deepEqual(names, [
      'memory_remember',
      'memory_recall',
      'memory_reconcile',
      'memory_explain',
      'memory_status',
    ]);
    for (const tool of listed.tools) {
      assert.equal(typeof tool.description, 'string');
      const schema = tool.inputSchema as Record<string, unknown>;
      assert.equal(schema.type, 'object');
      assert.ok(schema.properties && typeof schema.properties === 'object');
    }

    const call = async (name: string, args: Record<string, unknown> = {}) =>
      parseToolResult(await client.request('tools/call', { name, arguments: args }));

    // 2. memory_remember (policy defaults to grounded => confirmed only when live gate passes).
    const remembered = await call('memory_remember', {
      statement: 'verifyToken validates tokens with the valid- prefix in src/auth.ts.',
      sources: ['symbol:src/auth.ts#verifyToken'],
    });
    assert.equal(remembered.isError, false, JSON.stringify(remembered.payload));
    assert.equal(remembered.payload.ok, true);
    assert.equal(remembered.payload.status, 'confirmed');
    assert.equal(remembered.payload.policy, 'grounded');
    assert.equal(remembered.payload.eligible, true);
    const claimId = remembered.payload.claimId!;
    assert.ok(claimId);
    assert.deepEqual(remembered.structuredContent, remembered.payload, 'structuredContent mirrors the JSON text');
    assert.ok(existsSync(join(repo, '.kairos', 'memory.db')), 'default DB path is <repo>/.kairos/memory.db');

    // 3. memory_recall -> hit.
    const recall1 = await call('memory_recall', { query: 'verifyToken' });
    assert.equal(recall1.isError, false);
    assert.deepEqual(recall1.payload.hits?.map((hit) => hit.claimId), [claimId]);
    assert.deepEqual(recall1.payload.staleHints, []);
    assert.equal((recall1.payload.syncSummary as Record<string, unknown> | null)?.driftedClaimIds instanceof Array, true);

    // 4. Unrelated function edit + commit -> sync must not false-invalidate the symbol memory.
    const afterUnrelated = AUTH_TS.replace('return input.trim();', 'return input.trim().toLowerCase();');
    writeFiles(repo, { 'src/auth.ts': afterUnrelated });
    commitAll(repo, 'change unrelatedHelper');
    const recall2 = await call('memory_recall', { query: 'verifyToken' });
    assert.deepEqual(recall2.payload.hits?.map((hit) => hit.claimId), [claimId]);
    assert.deepEqual(recall2.payload.staleHints, []);

    // 5. Comment-only change inside verifyToken + commit -> still eligible.
    const afterComment = afterUnrelated.replace(
      '// verify token signature and expiry',
      '// comment-only edit, no semantic change',
    );
    writeFiles(repo, { 'src/auth.ts': afterComment });
    commitAll(repo, 'comment edit');
    const recall3 = await call('memory_recall', { query: 'verifyToken' });
    assert.deepEqual(recall3.payload.hits?.map((hit) => hit.claimId), [claimId]);
    assert.deepEqual(recall3.payload.staleHints, []);

    // 6. verifyToken logic change + commit -> autoSync blocks it and reports non-leaking staleHints.
    const changedLogic = afterComment.replace(
      "return token.startsWith('valid-');",
      "return token.startsWith('valid-') && token.length >= 12;",
    );
    writeFiles(repo, { 'src/auth.ts': changedLogic });
    commitAll(repo, 'change verifyToken logic');
    const recall4 = await call('memory_recall', { query: 'verifyToken', autoSync: true });
    assert.equal(recall4.isError, false);
    assert.deepEqual(recall4.payload.hits, [], 'drifted claim must fail closed');
    assert.equal(recall4.payload.staleHints?.length, 1);
    assert.equal(recall4.payload.staleHints![0]!.claimId, claimId);
    assert.equal(recall4.payload.staleHints![0]!.status, 'confirmed');
    assert.ok(recall4.payload.staleHints![0]!.blockers.some((blocker) => blocker.code === 'source-digest-mismatch'));
    assert.ok(recall4.payload.staleHints![0]!.blockers.some((blocker) => blocker.code === 'source-version-mismatch'));
    // staleHints stay non-leaking: no statement/version/digest values, only claimId/status/blockers(+sourceId).
    assert.deepEqual(Object.keys(recall4.payload.staleHints![0]!).sort(), ['blockers', 'claimId', 'status']);
    for (const blocker of recall4.payload.staleHints![0]!.blockers) {
      assert.ok(Object.keys(blocker).every((key) => key === 'code' || key === 'sourceId'));
    }
    const serializedHints = JSON.stringify(recall4.payload.staleHints);
    assert.ok(!serializedHints.includes('verified') && !serializedHints.includes('valid- prefix'));
    assert.ok(!serializedHints.includes('git:'));
    assert.ok(!/[0-9a-f]{64}/.test(serializedHints));
    const actions = recall4.payload.nextActions as Array<Record<string, unknown>>;
    assert.ok(actions.some((action) => action.action === 'do_not_use_stale_memory'));
    assert.ok(actions.some((action) => action.action === 'read_source' && action.claimId === claimId));
    assert.ok(actions.some((action) =>
      action.tool === 'memory_reconcile'
      && (action.arguments as Record<string, unknown> | undefined)?.mode === 'refresh'
      && action.claimId === claimId));

    // 7. memory_explain before reconcile: blocked by source drift, status confirmed.
    const explainBlocked = await call('memory_explain', { claimId });
    assert.equal(explainBlocked.isError, false);
    assert.equal(explainBlocked.payload.eligible, false);
    assert.equal(explainBlocked.payload.status, 'confirmed');
    assert.ok((explainBlocked.payload.blockers ?? []).some((blocker) => blocker.code === 'source-digest-mismatch'));

    // 8. memory_reconcile preview -> apply -> refresh.
    const preview = await call('memory_reconcile', { mode: 'preview' });
    assert.equal(preview.isError, false);
    assert.equal(preview.payload.changes?.length, 1);
    assert.equal(preview.payload.changes![0]!.claimId, claimId);
    assert.equal(preview.payload.changes![0]!.from, 'confirmed');

    const applied = await call('memory_reconcile', { mode: 'apply' });
    assert.equal(applied.isError, false);
    assert.equal(applied.payload.changes?.length, 1);
    assert.deepEqual(applied.payload.remaining, []);

    const afterApply = await call('memory_explain', { claimId });
    assert.equal(afterApply.payload.eligible, false);
    assert.equal(afterApply.payload.status, 'needs_review');
    assert.ok((afterApply.payload.blockers ?? []).some((blocker) => blocker.code === 'claim-not-confirmed'));

    const updatedStatement = 'verifyToken validates the valid- prefix and requires at least 12 characters.';
    const refreshed = await call('memory_reconcile', { mode: 'refresh', claimId, statement: updatedStatement });
    assert.equal(refreshed.isError, false, JSON.stringify(refreshed.payload));
    assert.equal(refreshed.payload.status, 'confirmed');
    assert.equal(refreshed.payload.eligible, true);
    assert.equal(refreshed.payload.statement, updatedStatement, 'refresh can replace the statement when edit+confirm passes');
    assert.ok((refreshed.payload.sources as Array<Record<string, unknown>>).every((ref) =>
      typeof ref.sourceVersion === 'string' && typeof ref.sourceDigest === 'string'));

    // 9. memory_recall recovers the hit; explain and status reflect healthy state.
    const recall5 = await call('memory_recall', { query: 'verifyToken' });
    assert.deepEqual(recall5.payload.hits?.map((hit) => hit.claimId), [claimId]);
    assert.deepEqual(recall5.payload.staleHints, []);

    const explainOk = await call('memory_explain', { claimId });
    assert.equal(explainOk.payload.eligible, true);
    assert.equal(explainOk.payload.status, 'confirmed');
    assert.deepEqual(explainOk.payload.blockers, []);

    const status = await call('memory_status');
    assert.equal(status.isError, false);
    assert.equal(status.payload.scopeId, 'mcp-scope');
    assert.equal(status.payload.counts?.total, 1);
    assert.equal(status.payload.counts?.confirmed, 1);
    assert.equal(status.payload.counts?.candidate, 0);
    assert.equal(status.payload.counts?.needs_review, 0);
    assert.equal(status.payload.counts?.drifted, 0);
    assert.equal(status.payload.counts?.superseded, 0);
    assert.equal(status.payload.counts?.archived, 0);
    assert.equal(typeof status.payload.lastSyncAt, 'string');

    // 10. A strict remember remains a candidate and is not returned as a hit or stale hint.
    const strictRemembered = await call('memory_remember', {
      statement: 'Strict-policy notes are candidates until reviewed.',
      sources: ['file:src/auth.ts'],
      policy: 'strict',
    });
    assert.equal(strictRemembered.isError, false);
    assert.equal(strictRemembered.payload.status, 'candidate');
    assert.equal(strictRemembered.payload.eligible, false);
    const afterStrict = await call('memory_status');
    assert.equal(afterStrict.payload.counts?.candidate, 1);
    assert.equal(afterStrict.payload.counts?.confirmed, 1);
    const strictRecall = await call('memory_recall', { query: 'Strict-policy', autoSync: false });
    assert.deepEqual(strictRecall.payload.hits, []);
    assert.deepEqual(strictRecall.payload.staleHints, []);

    // A pending strict candidate can be retired explicitly (delete hides it everywhere).
    const deletedStrict = await call('memory_reconcile', {
      mode: 'delete',
      claimId: strictRemembered.payload.claimId,
      receiptId: 'receipt-strict-1',
    });
    assert.equal(deletedStrict.isError, false, JSON.stringify(deletedStrict.payload));
    assert.equal(deletedStrict.payload.retired, true);
    assert.equal(deletedStrict.payload.status, 'trashed');
    const afterDelete = await call('memory_status');
    assert.equal(afterDelete.payload.counts?.candidate, 0);
    assert.equal(afterDelete.payload.counts?.total, 1);
    const deletedRecall = await call('memory_recall', { query: 'Strict-policy', autoSync: false });
    assert.deepEqual(deletedRecall.payload.hits, []);
    assert.deepEqual(deletedRecall.payload.staleHints, []);

    // Retiring an obsolete confirmed claim removes it from recall/staleHints/status without rewriting history.
    const archived = await call('memory_reconcile', { mode: 'archive', claimId });
    assert.equal(archived.isError, false, JSON.stringify(archived.payload));
    assert.equal(archived.payload.retired, true);
    assert.equal(archived.payload.status, 'archived');
    const archivedRecall = await call('memory_recall', { query: 'verifyToken', autoSync: false });
    assert.deepEqual(archivedRecall.payload.hits, []);
    assert.deepEqual(archivedRecall.payload.staleHints, []);
    const afterArchive = await call('memory_status');
    assert.equal(afterArchive.payload.counts?.archived, 1);
    assert.equal(afterArchive.payload.counts?.confirmed, 0);

    // 11. Invalid source/arguments return structured tool errors, not stdout pollution.
    const badSource = await call('memory_remember', {
      statement: 'Should fail',
      sources: ['../etc/passwd'],
    });
    assert.equal(badSource.isError, true);
    assert.equal(badSource.payload.ok, false);
    assert.equal((badSource.payload.error as Record<string, unknown>).code, 'INVALID_SOURCE_URI');

    const missingSource = await call('memory_remember', {
      statement: 'Should fail',
      sources: ['symbol:src/auth.ts#noSuchSymbol'],
    });
    assert.equal(missingSource.isError, true);
    assert.equal((missingSource.payload.error as Record<string, unknown>).code, 'SOURCE_UNAVAILABLE');

    // 12. End process and verify EVERY stdout line is a valid JSON-RPC 2.0 frame.
    const exitCode = await client.end();
    assert.equal(exitCode, 0, `server should exit cleanly. stderr: ${client.stderr}`);
    assert.ok(client.rawLines.length >= 10, 'expected responses for initialize/tools/calls');
    assert.deepEqual(client.pollution, [], 'stdout must contain only valid JSON-RPC frames');
    for (const line of client.rawLines) {
      const message = JSON.parse(line) as JsonRpcMessage;
      assert.equal(message.jsonrpc, '2.0');
      assert.ok(typeof message.id === 'number', 'server should only emit responses in this test');
      assert.ok(Object.hasOwn(message, 'result') || Object.hasOwn(message, 'error'));
    }
    assert.equal(client.buffer.trim(), '', 'no trailing partial JSON-RPC frame on stdout');

    // 13. Trace JSONL was appended and is valid one-event-per-line JSON.
    const traceLines = readFileSync(traceFile, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as Record<string, unknown>);
    const traceTypes = new Set(traceLines.map((event) => event.type));
    assert.ok(traceTypes.has('sync-complete'), 'trace should include sync completion events');
    assert.ok(traceTypes.has('search'), 'trace should include search events');
    assert.ok(traceTypes.has('stale-hint'), 'trace should include stale hint events');
    assert.ok(traceTypes.has('command-applied'), 'trace should include command application events');
    assert.ok(traceTypes.has('mcp-tool'), 'trace should include MCP tool events');
    for (const event of traceLines) {
      assert.equal(typeof event.timestamp, 'string');
      assert.equal(typeof event.type, 'string');
    }
  } finally {
    await client.end().catch(() => undefined);
    removeTree(repo);
    removeTree(artifacts);
  }
});

#!/usr/bin/env node
import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  WorkspaceMemoryService,
  KairosWorkspaceError,
  type AgentNextAction,
  type DoctorReport,
  type InspectResult,
} from '../workspace/memoryService.js';
import type { SyncSummary } from '../code-provenance/types.js';
import type { ConfirmationPolicy } from '../core/types.js';
import { KAIROS_NAME, KAIROS_VERSION } from '../version.js';

const out = (line = ''): void => { process.stdout.write(`${line}\n`); };
const err = (line: string): void => { process.stderr.write(`${line}\n`); };

interface ParsedArgs {
  command?: string;
  positionals: string[];
  values: Map<string, string>;
  lists: Map<string, string[]>;
  booleans: Set<string>;
}

const MULTI_VALUE_FLAGS = new Set(['source']);
const VALUE_FLAGS = new Set([
  'repo', 'db', 'scope', 'policy', 'trace', 'trace-file', 'granularity', 'limit', 'claim-id',
  'statement', 'replacement-claim-id', 'receipt-id', 'command-id', 'review-id', 'reason', ...MULTI_VALUE_FLAGS,
]);
const BOOLEAN_FLAGS = new Set([
  'json', 'strict', 'all', 'no-sync', 'help', 'version', 'require-review', 'history', 'adopt-unbound-scope',
]);

const HELP = `Kairos — provenance-aware long-term memory for coding agents

Usage:
  kairos <command> [options]
  kairos <command> --help

Commands:
  init                 Initialize <repo>/.kairos/memory.db and print MCP config
  remember <statement> Remember a fact bound to exact --source <uri> (repeatable)
  sync                 Run incremental Git sync and show drift summary
  recall <query>       Search eligible memory; show Eligible Hits and Stale Hints separately
  reconcile <mode>     preview | apply | suggest | review | refresh | archive | delete | supersede <claimId> [replacementClaimId]
                       refresh re-reads current sources, edits + confirms; archive/delete/supersede retire
  inspect <claimId>    Show stored state; --history includes local reviewed revisions
  doctor               Report unavailable/drifted/pending claims (--strict for CI exit code)

Global options:
  --repo <path>          Repository root (default: cwd; env KAIROS_REPO)
  --db <path>            SQLite path (default: <repo>/.kairos/memory.db; env KAIROS_DB)
  --scope <id>           Memory scope id (default: workspace; env KAIROS_SCOPE)
  --policy <mode>        remembered claims default: grounded | strict (default: grounded)
  --granularity <level>  Git discovery granularity: file | section | symbol (default: file)
  --trace <file.jsonl>   Append structured TraceEvent JSONL records (alias: --trace-file;
                         env KAIROS_TRACE / KAIROS_TRACE_FILE)
  --require-review       Require a review id for refresh in this invocation
  --json                 Emit machine-readable JSON
  -h, --help             Show help
  -v, --version          Print version

Command options:
  init     --adopt-unbound-scope  Bind a verified legacy scope after backing it up
  sync     --all              Scan all git-tracked files, not only changed/tracked sources
  doctor   --strict           Exit non-zero when drift or pending review issues exist
           --no-sync          Do not auto-sync before checking
  recall   --limit <n>        Maximum hits (1-50, default 10)
           --no-sync          Do not auto-sync before searching
  remember --source <uri>     Provenance URI (file:/section:/symbol:), repeat for multiple sources
           --policy <mode>    grounded (default) | strict for this claim
           --claim-id <id>    Optional caller-supplied claim id
           --command-id <id>  Optional idempotency key
  reconcile preview | apply | suggest | review | refresh | archive | delete | supersede <claimId> [replacementClaimId]
           --statement <text> Checked statement (required for review and bound refresh)
           --review-id <id>   Bind refresh to a prior review of the same proposal
           --reason <text>    Required on refresh if sources are added or removed
           --source <uri>     One symbol for suggest, or replacement sources for review/refresh
           --receipt-id <id>  Optional deterministic deletion receipt id for delete
           --command-id <id>  Optional idempotency key (delete retries return the persisted result)
`;

function parseArgv(argv: readonly string[]): ParsedArgs {
  const parsed: ParsedArgs = { positionals: [], values: new Map(), lists: new Map(), booleans: new Set() };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === '--') {
      parsed.positionals.push(...argv.slice(i + 1));
      break;
    }
    if (arg === '-h') { parsed.booleans.add('help'); continue; }
    if (arg === '-v') { parsed.booleans.add('version'); continue; }
    if (arg.startsWith('--')) {
      const eq = arg.indexOf('=');
      const name = eq >= 0 ? arg.slice(2, eq) : arg.slice(2);
      const inlineValue = eq >= 0 ? arg.slice(eq + 1) : undefined;
      if (VALUE_FLAGS.has(name)) {
        let value = inlineValue;
        if (value === undefined) {
          i += 1;
          value = argv[i];
        }
        if (value === undefined || value === '') {
          throw new KairosWorkspaceError('INVALID_ARGUMENT', `Option --${name} requires a value`);
        }
        parsed.values.set(name, value);
        if (MULTI_VALUE_FLAGS.has(name)) {
          const list = parsed.lists.get(name) ?? [];
          list.push(value);
          parsed.lists.set(name, list);
        }
        continue;
      }
      if (BOOLEAN_FLAGS.has(name)) {
        if (inlineValue !== undefined && inlineValue !== 'true' && inlineValue !== 'false') {
          throw new KairosWorkspaceError('INVALID_ARGUMENT', `Option --${name} does not take a value`);
        }
        if (inlineValue !== 'false') parsed.booleans.add(name);
        continue;
      }
      throw new KairosWorkspaceError('INVALID_ARGUMENT', `Unknown option --${name}`);
    }
    if (arg.startsWith('-') && arg.length > 1) {
      throw new KairosWorkspaceError('INVALID_ARGUMENT', `Unknown option ${arg}`);
    }
    if (!parsed.command) parsed.command = arg;
    else parsed.positionals.push(arg);
  }
  return parsed;
}

function parsePolicy(value: string | undefined): ConfirmationPolicy {
  const policy = value ?? 'grounded';
  if (policy !== 'grounded' && policy !== 'strict') {
    throw new KairosWorkspaceError('INVALID_ARGUMENT', '--policy must be "grounded" or "strict"');
  }
  return policy;
}

function parseGranularity(value: string | undefined): 'file' | 'section' | 'symbol' {
  const granularity = value ?? 'file';
  if (granularity !== 'file' && granularity !== 'section' && granularity !== 'symbol') {
    throw new KairosWorkspaceError('INVALID_ARGUMENT', '--granularity must be "file", "section" or "symbol"');
  }
  return granularity;
}

function parseLimit(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const limit = Number(value);
  if (!Number.isInteger(limit) || limit < 1 || limit > 50) {
    throw new KairosWorkspaceError('INVALID_ARGUMENT', '--limit must be an integer between 1 and 50');
  }
  return limit;
}

function envValue(name: string): string | undefined {
  const value = process.env[name];
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function createService(args: ParsedArgs): WorkspaceMemoryService {
  const repoRoot = args.values.get('repo') ?? envValue('KAIROS_REPO') ?? process.cwd();
  const dbPath = args.values.get('db') ?? envValue('KAIROS_DB');
  const scopeId = args.values.get('scope') ?? envValue('KAIROS_SCOPE') ?? 'workspace';
  const policy = parsePolicy(args.values.get('policy') ?? envValue('KAIROS_POLICY'));
  const traceFile = args.values.get('trace-file')
    ?? args.values.get('trace')
    ?? envValue('KAIROS_TRACE_FILE')
    ?? envValue('KAIROS_TRACE');
  const provenanceGranularity = parseGranularity(
    args.values.get('granularity') ?? envValue('KAIROS_GRANULARITY'),
  );
  return new WorkspaceMemoryService({
    repoRoot,
    dbPath,
    scopeId,
    defaultPolicy: policy,
    requireReview: args.booleans.has('require-review'),
    adoptUnboundScope: args.command === 'init' && args.booleans.has('adopt-unbound-scope'),
    traceFile,
    provenanceGranularity,
  });
}

function printJson(value: unknown): void {
  out(JSON.stringify(value, null, 2));
}

function mcpConfig(service: WorkspaceMemoryService): {
  mcpServers: { kairos: { command: string; args: string[] } };
} {
  return {
    mcpServers: {
      kairos: {
        command: process.execPath,
        args: [
          fileURLToPath(new URL('../mcp/server.js', import.meta.url)),
          '--repo', service.repoRoot, '--db', service.dbPath,
          '--scope', service.scopeId, '--policy', service.defaultPolicy,
          '--granularity', service.provenanceGranularity,
          ...(service.requireReview ? ['--require-review'] : []),
        ],
      },
    },
  };
}

function commandInit(args: ParsedArgs): number {
  const service = createService(args);
  try {
    service.trace({ type: 'cli-command', command: 'init', phase: 'complete', scopeId: service.scopeId });
    const status = service.status();
    const config = mcpConfig(service);
    const tomlCommand = JSON.stringify(config.mcpServers.kairos.command);
    const configJson = JSON.stringify(config, null, 2);
    const tomlArgs = JSON.stringify(config.mcpServers.kairos.args);
    if (args.booleans.has('json')) {
      printJson({
        ok: true,
        repoRoot: service.repoRoot,
        dbPath: service.dbPath,
        scopeId: service.scopeId,
        policy: service.defaultPolicy,
        schemaVersion: service.store.getSchemaVersion(),
        gitignoreHint: 'Add .kairos/ to .gitignore so the local memory database stays untracked.',
        mcp: config,
        codexConfigToml: `[mcp_servers.kairos]\ncommand = ${tomlCommand}\nargs = ${tomlArgs}\n`,
      });
      return 0;
    }
    out('Kairos initialized');
    out(`  repository:  ${service.repoRoot}`);
    out(`  database:    ${service.dbPath}`);
    out(`  scope:       ${service.scopeId}`);
    out(`  policy:      ${service.defaultPolicy}`);
    out(`  schema:      v${service.store.getSchemaVersion()}`);
    out(`  claims:      ${status.counts.total} (${status.counts.confirmed} confirmed, ${status.counts.candidate} candidate, ${status.counts.needs_review} needs_review)`);
    out('');
    out('Tip: add `.kairos/` to your .gitignore so the local memory database stays untracked.');
    out('');
    out('MCP configuration (Claude Code: .mcp.json | Cursor: .cursor/mcp.json):');
    out(configJson);
    out('');
    out('Codex (~/.codex/config.toml):');
    out('[mcp_servers.kairos]');
    out('command = ' + tomlCommand);
    out(`args = ${tomlArgs}`);
    return 0;
  } finally {
    service.close();
  }
}

function printSyncText(summary: SyncSummary): void {
  out(`Sync scope complete — head ${summary.head ?? 'unknown'}${summary.workspaceDirty ? ' (dirty workspace)' : ''}`);
  out(`  scanned files:  ${summary.scannedFiles}`);
  out(`  updated sources: ${summary.updatedSources}`);
  out(`  removed sources: ${summary.removedSources}`);
  out(`  duration:       ${summary.durationMs} ms`);
  if (summary.driftedClaimIds.length) {
    out(`Drifted claims (${summary.driftedClaimIds.length}):`);
    for (const claimId of summary.driftedClaimIds) out(`  - ${claimId}`);
  } else {
    out('Drifted claims (0): none');
  }
}

function commandSync(args: ParsedArgs): number {
  const service = createService(args);
  try {
    service.trace({ type: 'cli-command', command: 'sync', phase: 'start', scopeId: service.scopeId });
    const summary = service.sync({ scanAll: args.booleans.has('all') });
    if (args.booleans.has('json')) {
      printJson({ ok: true, scopeId: service.scopeId, ...summary });
    } else {
      printSyncText(summary);
    }
    return 0;
  } finally {
    service.close();
  }
}

function formatBlockers(blockers: Array<{ code: string; sourceId?: string }>): string {
  return blockers.map((blocker) => blocker.sourceId ? `${blocker.code} (${blocker.sourceId})` : blocker.code).join(', ');
}

function printActions(actions: readonly AgentNextAction[], indent = '    '): void {
  for (const action of actions) {
    out(`${indent}next: ${action.message}`);
  }
}

async function commandRecall(args: ParsedArgs): Promise<number> {
  const query = args.positionals.join(' ').trim();
  if (!query) throw new KairosWorkspaceError('INVALID_ARGUMENT', 'recall requires a query: kairos recall <query>');
  const limit = parseLimit(args.values.get('limit'));
  const autoSync = !args.booleans.has('no-sync');
  const service = createService(args);
  try {
    service.trace({ type: 'cli-command', command: 'recall', phase: 'start', scopeId: service.scopeId });
    const result = await service.recall({ query, limit, autoSync });
    if (args.booleans.has('json')) {
      printJson(result);
      return 0;
    }
    out(`Kairos recall — scope "${service.scopeId}" — query: ${result.query}`);
    if (!result.syncSummary) out('Stored projection only. Sync before use.');
    if (result.syncSummary) {
      out(`Sync: head ${result.syncSummary.head ?? 'unknown'}, updated ${result.syncSummary.updatedSources}, removed ${result.syncSummary.removedSources}, drifted ${result.syncSummary.driftedClaimIds.length} (${result.syncSummary.durationMs} ms)`);
    }
    out('');
    out(`Eligible Hits (${result.hits.length})`);
    if (!result.hits.length) out('  (none)');
    result.hits.forEach((hit, index) => {
      out(`  ${index + 1}. ${hit.claimId} — ${hit.statement}`);
      if (hit.sources.length) {
        out(`     sources: ${hit.sources.map((ref) => `${ref.sourceId}@${ref.sourceVersion}`).join(', ')}`);
      }
    });
    out('');
    out(`Stale Hints (${result.staleHints.length}) — NOT eligible; do not use as memory`);
    if (!result.staleHints.length) out('  (none)');
    result.staleHints.forEach((hint, index) => {
      out(`  ${index + 1}. ${hint.claimId} [${hint.status}]`);
      out(`     blockers: ${formatBlockers(hint.blockers)}`);
      const hintActions = result.nextActions.filter((action) => action.claimId === hint.claimId);
      printActions(hintActions, '     ');
    });
    return 0;
  } finally {
    service.close();
  }
}

async function commandRemember(args: ParsedArgs): Promise<number> {
  const statement = args.positionals.join(' ').trim();
  if (!statement) throw new KairosWorkspaceError('INVALID_ARGUMENT', 'remember requires a statement: kairos remember "<statement>" --source <uri>');
  const sources = args.lists.get('source') ?? [];
  if (!sources.length) throw new KairosWorkspaceError('INVALID_ARGUMENT', 'remember requires at least one --source <file:/section:/symbol: URI>');
  const service = createService(args);
  try {
    service.trace({ type: 'cli-command', command: 'remember', phase: 'start', scopeId: service.scopeId });
    const result = await service.remember({
      statement,
      sources,
      policy: args.values.get('policy') as ConfirmationPolicy | undefined,
      claimId: args.values.get('claim-id'),
      commandId: args.values.get('command-id'),
    });
    if (args.booleans.has('json')) {
      printJson(result);
      return 0;
    }
    out(`Remembered ${result.claimId} [${result.status}] (policy ${result.policy}, eligible=${result.eligible})`);
    out(`  statement: ${result.statement}`);
    result.sources.forEach((ref, index) => {
      out(`  source ${index + 1}: ${ref.sourceId} @ ${ref.sourceVersion} digest=${ref.sourceDigest === null ? 'null' : ref.sourceDigest}`);
    });
    if (result.blockers.length) out(`  blockers: ${formatBlockers(result.blockers)}`);
    for (const action of result.nextActions) out(`  next: ${action.message}`);
    return 0;
  } finally {
    service.close();
  }
}

const RECONCILE_MODES = ['preview', 'apply', 'suggest', 'review', 'refresh', 'archive', 'delete', 'supersede'] as const;
type CliReconcileMode = typeof RECONCILE_MODES[number];

async function commandReconcile(args: ParsedArgs): Promise<number> {
  const mode = args.positionals[0] as CliReconcileMode | undefined;
  if (!mode || !(RECONCILE_MODES as readonly string[]).includes(mode)) {
    throw new KairosWorkspaceError(
      'INVALID_ARGUMENT',
      'reconcile requires a mode: preview | apply | suggest | review | refresh | archive | delete | supersede',
    );
  }
  const claimId = args.positionals[1];
  if (mode !== 'preview' && mode !== 'apply' && mode !== 'suggest' && !claimId) {
    throw new KairosWorkspaceError('INVALID_ARGUMENT', `reconcile ${mode} requires a claimId`);
  }
  const replacementClaimId = mode === 'supersede'
    ? (args.positionals[2] ?? args.values.get('replacement-claim-id'))
    : undefined;
  if (mode === 'supersede' && !replacementClaimId) {
    throw new KairosWorkspaceError(
      'INVALID_ARGUMENT',
      'reconcile supersede requires <claimId> <replacementClaimId> (or --replacement-claim-id)',
    );
  }
  const service = createService(args);
  try {
    service.trace({ type: 'cli-command', command: 'reconcile', phase: 'start', scopeId: service.scopeId, mode });
    const result = await service.reconcile({
      mode,
      claimId,
      commandId: args.values.get('command-id'),
      reviewId: args.values.get('review-id'),
      reason: args.values.get('reason'),
      sources: mode === 'refresh' || mode === 'review' || mode === 'suggest' ? args.lists.get('source') : undefined,
      statement: mode === 'refresh' || mode === 'review' ? args.values.get('statement') : undefined,
      replacementClaimId,
      receiptId: mode === 'delete' ? args.values.get('receipt-id') : undefined,
    });
    if (args.booleans.has('json')) {
      printJson(result);
      return 0;
    }
    if (mode === 'suggest' && result.suggestions) {
      out('Source suggestions: ' + result.suggestions.status + ' ' + (result.suggestions.reason ?? ''));
      for (const id of result.suggestions.suggestedSourceIds) out('  ' + id);
      for (const action of result.nextActions) out('  next: ' + action.message);
      return 0;
    }
    if (mode === 'review' && result.evidence) {
      out('Review ' + result.reviewId);
      out('  required: ' + result.evidence.required.join(', '));
      out('  added: ' + (result.evidence.added.join(', ') || '(none)'));
      out('  removed: ' + (result.evidence.removed.join(', ') || '(none)'));
      for (const action of result.nextActions) out('  next: ' + action.message);
      return 0;
    }
    if (mode === 'refresh') {
      out('Review binding: ' + (result.reviewBound ? 'checked' : 'legacy, unbound'));
      out(`Reconciled ${result.claimId}: status=${result.status} eligible=${result.eligible} refreshed=${result.refreshed} confirmed=${result.confirmed}`);
      if (result.statement) out(`  statement: ${result.statement}`);
      if (result.blockers?.length) out(`  blockers: ${formatBlockers(result.blockers)}`);
      for (const action of result.nextActions) out(`  next: ${action.message}`);
      return 0;
    }
    if (result.retired) {
      out(`Retired ${result.claimId}: status=${result.status}${result.replacementClaimId ? ` replacement=${result.replacementClaimId}` : ''}`);
      for (const action of result.nextActions) out(`  next: ${action.message}`);
      return 0;
    }
    if (result.observation?.basis === 'stored_projection') out('Stored projection only. Sync before use.');
    const changes = result.changes ?? [];
    out(`Reconcile ${mode}: ${changes.length} change(s)`);
    for (const change of changes) {
      out(`  - ${change.claimId}: ${change.from} -> ${change.to} [${formatBlockers(change.blockers)}]`);
    }
    if (result.remaining) out(`  remaining after apply: ${result.remaining.length}`);
    if (result.pending) {
      out(`Pending / stale claims (${result.pending.length}):`);
      for (const item of result.pending) {
        out(`  - ${item.claimId} [${item.status}] ${item.kind}${item.blockers.length ? ` [${formatBlockers(item.blockers)}]` : ''}`);
      }
    }
    for (const action of result.nextActions) out(`  next: ${action.message}`);
    return 0;
  } finally {
    service.close();
  }
}

function printDoctorText(report: DoctorReport, strict: boolean): void {
  if (!report.syncSummary) out('Stored projection only. Sync before use.');
  out(`Kairos doctor — scope "${report.scopeId}" — checked ${report.checkedAt}`);
  if (report.syncSummary) {
    const sync = report.syncSummary;
    out(`Sync: head ${sync.head ?? 'unknown'}, updated ${sync.updatedSources}, removed ${sync.removedSources}, drifted ${sync.driftedClaimIds.length} (${sync.durationMs} ms)`);
  }
  out(`Issues (${report.issues.length}): ${report.driftedCount} drifted, ${report.pendingCount} pending`);
  for (const issue of report.issues) {
    out(`  - ${issue.claimId} [${issue.status}] ${issue.kind}`);
    out(`      blockers: ${formatBlockers(issue.blockers)}`);
    printActions(issue.nextActions, '      ');
  }
  const strictNote = strict ? ' (--strict)' : '';
  out(report.ok ? `Result: PASS${strictNote}` : `Result: ISSUES FOUND${strictNote}`);
}

async function commandDoctor(args: ParsedArgs): Promise<number> {
  const strict = args.booleans.has('strict');
  const service = createService(args);
  try {
    service.trace({ type: 'cli-command', command: 'doctor', phase: 'start', scopeId: service.scopeId });
    const report = service.doctor({ sync: !args.booleans.has('no-sync') });
    if (args.booleans.has('json')) {
      printJson(report);
    } else {
      printDoctorText(report, strict);
    }
    return !report.ok && strict ? 1 : 0;
  } finally {
    service.close();
  }
}

function printInspectText(result: InspectResult): void {
  if (!result.found || !result.claim) {
    out(`Claim ${result.claimId}: not found in scope "${result.scopeId}"`);
    return;
  }
  const claim = result.claim;
  out('Stored projection only. Last workspace sync: ' + (result.observation.lastSyncAt ?? 'unknown'));
  const eligible = result.eligibility?.eligible ?? false;
  out(`Claim ${claim.id}`);
  out(`  scope:         ${claim.scopeId}`);
  out(`  status:        ${claim.status}`);
  out(`  statement:     ${claim.statement}`);
  out(`  sourceVersion: ${claim.sourceVersion}`);
  out(`  sourceDigest:  ${claim.sourceDigest === null ? 'null' : claim.sourceDigest}`);
  out(`  validity:      validFrom=${claim.validFrom ?? 'null'} validUntil=${claim.validUntil ?? 'null'} invalidatedAt=${claim.invalidatedAt ?? 'null'}`);
  out(`  timestamps:    createdAt=${claim.createdAt} updatedAt=${claim.updatedAt}`);
  if (claim.supersededBy) out(`  supersededBy:  ${claim.supersededBy}`);
  out(`  eligibility:   ${eligible ? 'ELIGIBLE' : 'BLOCKED'}`);
  if (!eligible) {
    for (const blocker of result.eligibility?.blockers ?? []) {
      out(`    blocker: ${blocker.sourceId ? `${blocker.code} (${blocker.sourceId})` : blocker.code}`);
    }
  }
  out(`  historical source refs (immutable): ${claim.sources.length}`);
  claim.sources.forEach((ref, index) => {
    out(`    ${index + 1}. ${ref.sourceId} @ ${ref.sourceVersion} digest=${ref.sourceDigest === null ? 'null' : ref.sourceDigest}`);
  });
  for (const revision of result.reviews ?? []) {
    out('  reviewed at ' + revision.reviewedAt + ' (' + (revision.reason ?? 'no reason supplied') + ')');
    out('    before: ' + revision.before.statement);
    out('    after: ' + revision.after.statement);
  }
  const transitions = claim.transitions ?? [];
  out(`  state transitions: ${transitions.length}`);
  transitions.forEach((transition, index) => {
    out(`    ${index + 1}. ${transition.from} -> ${transition.to} at ${transition.at}`);
  });
  if (result.nextActions.length) {
    out('  Next actions:');
    for (const action of result.nextActions) out(`    - ${action.message}`);
  }
}

function commandInspect(args: ParsedArgs): number {
  const claimId = args.positionals[0];
  if (!claimId) throw new KairosWorkspaceError('INVALID_ARGUMENT', 'inspect requires a claimId: kairos inspect <claimId>');
  const service = createService(args);
  try {
    service.trace({ type: 'cli-command', command: 'inspect', phase: 'start', scopeId: service.scopeId, claimId });
    const result = service.inspect(claimId, { history: args.booleans.has('history') });
    if (args.booleans.has('json')) printJson({ ok: result.found, ...result });
    else printInspectText(result);
    return result.found ? 0 : 1;
  } finally {
    service.close();
  }
}

async function main(argv: readonly string[]): Promise<number> {
  const args = parseArgv(argv);
  if (args.booleans.has('version')) {
    out(`${KAIROS_NAME} ${KAIROS_VERSION}`);
    return 0;
  }
  if (args.booleans.has('help') || !args.command || args.command === 'help') {
    out(HELP.trimEnd());
    return 0;
  }
  if (args.booleans.has('adopt-unbound-scope') && args.command !== 'init') {
    throw new KairosWorkspaceError('INVALID_ARGUMENT', '--adopt-unbound-scope is only valid with init');
  }
  switch (args.command) {
    case 'init': return commandInit(args);
    case 'remember': return commandRemember(args);
    case 'sync': return commandSync(args);
    case 'recall': return commandRecall(args);
    case 'reconcile': return commandReconcile(args);
    case 'doctor': return commandDoctor(args);
    case 'inspect': return commandInspect(args);
    default:
      throw new KairosWorkspaceError('UNKNOWN_COMMAND', `Unknown command "${args.command}". Run "kairos --help".`);
  }
}

/** Programmatic CLI entrypoint (also used by the `kairos` bin). Never mutates process state except via its return value and explicit I/O. */
export async function runCli(argv: readonly string[] = process.argv.slice(2)): Promise<number> {
  try {
    return await main(argv);
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    const code = error instanceof KairosWorkspaceError ? error.code : undefined;
    if (argv.includes('--json') && code) err(JSON.stringify({ ok: false, error: { code, message } }));
    else err(code ? 'kairos: [' + code + '] ' + message : 'kairos: ' + message);
    return 1;
  }
}

function isMainModule(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    const current = fileURLToPath(import.meta.url);
    return realpathSync(entry) === realpathSync(current) || resolve(entry) === resolve(current);
  } catch {
    try {
      return resolve(entry) === resolve(fileURLToPath(import.meta.url));
    } catch {
      return false;
    }
  }
}

if (isMainModule()) {
  runCli(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}

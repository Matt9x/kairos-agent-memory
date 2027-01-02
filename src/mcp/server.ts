#!/usr/bin/env node
import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ErrorCode,
  ListToolsRequestSchema,
  McpError,
  type CallToolResult,
  type Tool,
} from '@modelcontextprotocol/sdk/types.js';
import type { ConfirmationPolicy } from '../core/types.js';
import {
  WorkspaceMemoryService,
  KairosWorkspaceError,
  type WorkspaceMemoryServiceOptions,
} from '../workspace/memoryService.js';
import { KAIROS_NAME, KAIROS_VERSION } from '../version.js';

/* ---------------------------------------------------------------------------
 * Stdio stdout purity guard: every console.* diagnostic goes to stderr.
 * The only writer to stdout is the MCP JSON-RPC transport.
 * ------------------------------------------------------------------------- */

function installStdoutGuard(): void {
  const toStderr = (...args: unknown[]): void => {
    const text = args.map((value) => (typeof value === 'string' ? value : safeStringify(value))).join(' ');
    process.stderr.write(`${text}\n`);
  };
  console.log = toStderr as typeof console.log;
  console.info = toStderr as typeof console.info;
  console.debug = toStderr as typeof console.debug;
  console.warn = toStderr as typeof console.warn;
}

function safeStringify(value: unknown): string {
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

/* ---------------------------------------------------------------------------
 * Tool definitions (clear JSON Schema + self-explanatory anti-misuse text)
 * ------------------------------------------------------------------------- */

const SOURCE_URI_DESCRIPTION =
  'Exact repository-relative provenance URI: file:<relpath>, section:<relpath>#<heading-path> or symbol:<relpath>#<SymbolPath>. '
  + 'Examples: file:src/auth.ts, section:docs/auth.md#token-refresh, symbol:src/auth.ts#verifyToken, symbol:src/auth.ts#AuthService.verifyToken.';

const TOOLS: Tool[] = [
  {
    name: 'memory_remember',
    title: 'Remember provenance-bound memory',
    description:
      'Record one durable architectural/engineering memory bound to one or more exact file:, section: or symbol: sources. '
      + 'Kairos resolves the current workspace source state and stores a historical source ref (id/version/digest). '
      + 'Default policy "grounded" confirms immediately only when the live provenance gate passes; "strict" always stores a candidate '
      + 'that needs review and explicit refresh with the reviewId. Use for stable facts/rules, not transient task state. '
      + 'Returns structured JSON with the claimId, status, sources and nextActions.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        statement: {
          type: 'string',
          minLength: 1,
          description: 'One concise, self-contained fact or rule that should remain true while the cited sources stay unchanged.',
        },
        sources: {
          type: 'array',
          minItems: 1,
          items: { type: 'string', minLength: 1 },
          description: `1+ provenance URIs. ${SOURCE_URI_DESCRIPTION}`,
        },
        policy: {
          type: 'string',
          enum: ['grounded', 'strict'],
          default: 'grounded',
          description: '"grounded" (default) confirms only if the live gate passes; "strict" stores a candidate for later review/confirmation.',
        },
        confirmationPolicy: {
          type: 'string',
          enum: ['grounded', 'strict'],
          description: 'Optional alias of policy (Kairos core term). If both are supplied they must match.',
        },
        claimId: {
          type: 'string',
          description: 'Optional caller-supplied claim id for idempotent workflows; a unique id is generated when omitted.',
        },
        commandId: {
          type: 'string',
          description: 'Optional idempotency key for the underlying propose_claim command.',
        },
        validFrom: {
          type: ['string', 'null'],
          description: 'Optional canonical ISO UTC timestamp; memory is not eligible before this instant.',
        },
        validUntil: {
          type: ['string', 'null'],
          description: 'Optional canonical ISO UTC timestamp (half-open window [validFrom, validUntil)).',
        },
      },
      required: ['statement', 'sources'],
    },
    annotations: {
      title: 'Remember memory',
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
  },
  {
    name: 'memory_recall',
    title: 'Recall live-eligible memory',
    description:
      'Retrieve memories relevant to a question. By default (autoSync=true) Kairos first runs an incremental Git workspace sync, '
      + 'then applies the live provenance gate. Returns { hits, staleHints, syncSummary, nextActions } as structured JSON. '
      + 'ONLY hits are usable memory. staleHints are NOT valid memory: they identify a blocked claimId and non-leaking blocker codes/sourceIds. '
      + 'When staleHints exist, do not act on that memory; re-read the listed source file/symbol and call memory_reconcile '
      + 'with mode="review" and the proposed statement, then refresh with the reviewId.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        query: {
          type: 'string',
          minLength: 1,
          description: 'Keywords identifying the memory to retrieve (literal matching over statements and current source content).',
        },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 50,
          default: 10,
          description: 'Maximum number of eligible hits to return (1-50).',
        },
        autoSync: {
          type: 'boolean',
          default: true,
          description: 'Run an incremental Git sync before searching (default true). Set false only when the caller just synced.',
        },
      },
      required: ['query'],
    },
    annotations: {
      title: 'Recall memory',
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: 'memory_reconcile',
    title: 'Preview, apply or refresh stale memory',
    description:
      'Handle source-driven memory drift, pending candidates, statement updates and retirement. '
      + 'mode="preview": list claims that source drift would move to needs_review plus non-leaking pending/stale claims (no writes). '
      + 'mode="apply": persist those moves to needs_review with invalidatedAt. '
      + 'mode="suggest": pass one authorized symbol URI in sources for optional, read-only same-file dependency suggestions. '
      + 'mode="review": supply the checked statement and proposed source set to obtain a reviewId and evidence diff. '
      + 'Re-read all required sources. Repeat the proposal with reviewId for a bound refresh. '
      + 'mode="refresh": for the given claimId, re-resolve its current source(s), refresh the stored historical refs/digest via edit (and optional replacement statement), and confirm via the live gate. '
      + 'Use refresh ONLY after re-reading the current file/symbol and confirming the statement is still true. '
      + 'mode="archive" / mode="delete": retire a claim that is obsolete or whose source disappeared, so it stops appearing in staleHints/doctor. '
      + 'mode="supersede": retire claimId in favor of a live-eligible replacementClaimId. Returns structured JSON with blockers and nextActions.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        mode: {
          type: 'string',
          enum: ['preview', 'apply', 'suggest', 'review', 'refresh', 'archive', 'delete', 'supersede'],
          description: 'preview (read-only), apply (mark drifted claims needs_review), refresh (re-read sources + edit + confirm), archive/delete (retire obsolete claim), or supersede (replace with replacementClaimId).',
        },
        claimId: {
          type: 'string',
          description: 'Required for review/refresh/archive/delete/supersede; ignored by preview/apply.',
        },
        sources: {
          type: 'array',
          items: { type: 'string', minLength: 1 },
          description: 'Proposed source URIs for review or refresh; defaults to the claim\'s persisted historical source ids.',
        },
        statement: {
          type: 'string',
          minLength: 1,
          description: 'Explicitly restate the fact for review and bound refresh; edit+confirm still gates on live source eligibility.',
        },
        reviewId: { type: 'string', minLength: 1, description: 'Observation id from review. Required for protected refresh.' },
        reason: { type: 'string', minLength: 1, description: 'Explain any evidence set changes at refresh.' },
        replacementClaimId: {
          type: 'string',
          description: 'Required for mode="supersede": the id of a live-eligible replacement claim.',
        },
        receiptId: {
          type: 'string',
          description: 'Optional deterministic deletion receipt id for mode="delete".',
        },
        commandId: {
          type: 'string',
          description: 'Optional caller idempotency key. Retrying delete with the same commandId returns the persisted result; refresh derives deterministic edit/confirm ids from it.',
        },
      },
      required: ['mode'],
    },
    annotations: {
      title: 'Reconcile memory drift',
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
  },
  {
    name: 'memory_explain',
    title: 'Explain one claim eligibility decision',
    description:
      'Explain whether a claim passes against the stored projection (no workspace sync) or exactly which non-leaking blockers block it (for example source-digest-mismatch, '
      + 'source-version-mismatch, source-invalidated, source-expired, claim-not-confirmed). Returns structured JSON with status, eligible, '
      + 'blockers and nextActions. It does not return claim payload text. Use it to decide whether to re-read a source and refresh the claim.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        claimId: {
          type: 'string',
          minLength: 1,
          description: 'Claim id returned by memory_remember or memory_recall.',
        },
      },
      required: ['claimId'],
    },
    annotations: {
      title: 'Explain claim eligibility',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: 'memory_status',
    title: 'Scope memory health overview',
    description:
      'Return a health overview for the configured scope: counts of confirmed, candidate, needs_review, drifted, superseded and archived claims, '
      + 'plus the most recent Git sync timestamp/head. Use it to spot pending reviews or source drift before starting work.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {},
      required: [],
    },
    annotations: {
      title: 'Memory status',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
];

const TOOL_NAMES = new Set(TOOLS.map((tool) => tool.name));

/* ---------------------------------------------------------------------------
 * Argument helpers
 * ------------------------------------------------------------------------- */

type Args = Record<string, unknown>;

function asArgs(value: unknown): Args {
  if (value === undefined || value === null) return {};
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new KairosWorkspaceError('INVALID_ARGUMENT', 'Tool arguments must be a JSON object');
  }
  return value as Args;
}

function rejectUnknownKeys(args: Args, allowed: readonly string[]): void {
  const allowedSet = new Set(allowed);
  const unknown = Object.keys(args).filter((key) => !allowedSet.has(key));
  if (unknown.length) {
    throw new KairosWorkspaceError('INVALID_ARGUMENT', `Unknown argument(s): ${unknown.join(', ')}`);
  }
}

function optionalString(args: Args, key: string): string | undefined {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') throw new KairosWorkspaceError('INVALID_ARGUMENT', `${key} must be a string`);
  return value;
}

function optionalStringArray(args: Args, key: string): string[] | undefined {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== 'string')) {
    throw new KairosWorkspaceError('INVALID_ARGUMENT', `${key} must be an array of strings`);
  }
  return value as string[];
}

/* ---------------------------------------------------------------------------
 * Structured tool results
 * ------------------------------------------------------------------------- */

function jsonResult(payload: Record<string, unknown>, isError = false): CallToolResult {
  return {
    content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
    structuredContent: payload,
    isError,
  };
}

function errorResult(error: unknown): CallToolResult {
  if (error instanceof KairosWorkspaceError) {
    const payload: Record<string, unknown> = {
      ok: false,
      error: {
        code: error.code,
        message: error.message,
        ...(Object.keys(error.details).length ? { details: error.details } : {}),
      },
      nextActions: error.nextActions,
    };
    return jsonResult(payload, true);
  }
  const message = error instanceof Error ? error.message : String(error);
  const code = error instanceof Error && error.name === 'MemoryPersistenceError'
    ? 'MEMORY_PERSISTENCE_ERROR'
    : 'INTERNAL_ERROR';
  return jsonResult({
    ok: false,
    error: { code, message },
    nextActions: [],
  }, true);
}

/* ---------------------------------------------------------------------------
 * Tool dispatch
 * ------------------------------------------------------------------------- */

export async function callKairosTool(
  service: WorkspaceMemoryService,
  name: string,
  rawArgs: unknown,
): Promise<CallToolResult> {
  if (!TOOL_NAMES.has(name)) {
    throw new McpError(ErrorCode.MethodNotFound, `Unknown tool: ${name}`);
  }
  try {
    const args = asArgs(rawArgs);
    service.trace({ type: 'mcp-tool', tool: name, phase: 'start', scopeId: service.scopeId });
    let payload: Record<string, unknown>;
    if (name === 'memory_remember') {
      rejectUnknownKeys(args, ['statement', 'sources', 'policy', 'confirmationPolicy', 'claimId', 'commandId', 'validFrom', 'validUntil']);
      const sources = optionalStringArray(args, 'sources');
      if (!sources || !sources.length) {
        throw new KairosWorkspaceError('INVALID_ARGUMENT', 'sources must be a non-empty array of source URIs');
      }
      const policy = optionalString(args, 'policy');
      const confirmationPolicy = optionalString(args, 'confirmationPolicy');
      if (policy !== undefined && confirmationPolicy !== undefined && policy !== confirmationPolicy) {
        throw new KairosWorkspaceError('INVALID_ARGUMENT', 'policy and confirmationPolicy must match when both are supplied');
      }
      const effectivePolicy = policy ?? confirmationPolicy;
      if (effectivePolicy !== undefined && effectivePolicy !== 'grounded' && effectivePolicy !== 'strict') {
        throw new KairosWorkspaceError('INVALID_ARGUMENT', 'policy must be "grounded" or "strict"');
      }
      const validFrom = args.validFrom === null ? null : optionalString(args, 'validFrom');
      const validUntil = args.validUntil === null ? null : optionalString(args, 'validUntil');
      payload = { ...(await service.remember({
        statement: args.statement as string,
        sources,
        policy: effectivePolicy as ConfirmationPolicy | undefined,
        claimId: optionalString(args, 'claimId'),
        commandId: optionalString(args, 'commandId'),
        validFrom,
        validUntil,
      })) };
    } else if (name === 'memory_recall') {
      rejectUnknownKeys(args, ['query', 'limit', 'autoSync']);
      if (args.autoSync !== undefined && typeof args.autoSync !== 'boolean') {
        throw new KairosWorkspaceError('INVALID_ARGUMENT', 'autoSync must be a boolean');
      }
      payload = { ...(await service.recall({
        query: args.query as string,
        limit: args.limit as number | undefined,
        autoSync: args.autoSync as boolean | undefined,
      })) };
    } else if (name === 'memory_reconcile') {
      rejectUnknownKeys(args, ['mode', 'claimId', 'commandId', 'sources', 'statement', 'replacementClaimId', 'receiptId', 'reviewId', 'reason']);
      const mode = args.mode;
      if (mode !== 'preview' && mode !== 'apply' && mode !== 'suggest' && mode !== 'review' && mode !== 'refresh'
        && mode !== 'archive' && mode !== 'delete' && mode !== 'supersede') {
        throw new KairosWorkspaceError('INVALID_ARGUMENT', 'mode must be "preview", "apply", "suggest", "review", "refresh", "archive", "delete" or "supersede"');
      }
      for (const key of ['reviewId', 'reason', 'sources', 'statement']) {
        if (args[key] === null) throw new KairosWorkspaceError('INVALID_ARGUMENT', key + ' may not be null');
      }
      payload = { ...(await service.reconcile({
        reviewId: optionalString(args, 'reviewId'),
        reason: optionalString(args, 'reason'),
        mode,
        claimId: optionalString(args, 'claimId'),
        commandId: optionalString(args, 'commandId'),
        sources: optionalStringArray(args, 'sources'),
        statement: optionalString(args, 'statement'),
        replacementClaimId: optionalString(args, 'replacementClaimId'),
        receiptId: optionalString(args, 'receiptId'),
      })) };
    } else if (name === 'memory_explain') {
      rejectUnknownKeys(args, ['claimId']);
      if (typeof args.claimId !== 'string') {
        throw new KairosWorkspaceError('INVALID_ARGUMENT', 'claimId must be a non-empty string');
      }
      payload = { ...service.explain(args.claimId) };
    } else {
      rejectUnknownKeys(args, []);
      payload = { ...service.status() };
    }
    service.trace({
      type: 'mcp-tool',
      tool: name,
      phase: 'complete',
      scopeId: service.scopeId,
      ok: payload.ok === true,
    });
    return jsonResult(payload);
  } catch (error) {
    if (error instanceof McpError) throw error;
    service.trace({
      type: 'mcp-tool',
      tool: name,
      phase: 'error',
      scopeId: service.scopeId,
      errorCode: error instanceof KairosWorkspaceError ? error.code : 'INTERNAL_ERROR',
    });
    return errorResult(error);
  }
}

/* ---------------------------------------------------------------------------
 * Server construction and stdio entrypoint
 * ------------------------------------------------------------------------- */

export interface KairosMcpServer {
  server: Server;
  service: WorkspaceMemoryService;
  close(): Promise<void>;
}

export function createKairosMcpServer(options: WorkspaceMemoryServiceOptions): KairosMcpServer {
  const service = new WorkspaceMemoryService(options);
  const server = new Server(
    { name: KAIROS_NAME, version: KAIROS_VERSION },
    {
      capabilities: { tools: { listChanged: false } },
      instructions:
        'Kairos is a provenance-first, fail-closed memory server. Call memory_recall before relying on past project knowledge; '
        + 'only "hits" are usable memory. "staleHints" are blocked claims and must never be treated as valid. '
        + 'Call memory_reconcile mode="review" with the proposed statement, check all sources, then refresh with the same proposal and reviewId. '
        + 'Use memory_remember to store durable facts bound to exact file:/section:/symbol: sources.',
    },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS }));
  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    return callKairosTool(service, request.params.name, request.params.arguments);
  });

  let closed = false;
  return {
    server,
    service,
    async close(): Promise<void> {
      if (closed) return;
      closed = true;
      try {
        await server.close();
      } finally {
        service.close();
      }
    },
  };
}

export interface McpServerCliOptions extends WorkspaceMemoryServiceOptions {
  help?: boolean;
  version?: boolean;
}

function envValue(name: string): string | undefined {
  const value = process.env[name];
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function parseServerArgs(argv: readonly string[]): McpServerCliOptions {
  let repoRoot = envValue('KAIROS_REPO') ?? process.cwd();
  let dbPath = envValue('KAIROS_DB');
  let scopeId = envValue('KAIROS_SCOPE') ?? 'workspace';
  let requireReview = false;
  let policy = envValue('KAIROS_POLICY') ?? 'grounded';
  let traceFile = envValue('KAIROS_TRACE_FILE') ?? envValue('KAIROS_TRACE');
  let granularity = envValue('KAIROS_GRANULARITY') ?? 'file';
  let help = false;
  let version = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    const eq = arg.indexOf('=');
    const name = arg.startsWith('--') ? (eq >= 0 ? arg.slice(2, eq) : arg.slice(2)) : '';
    const readValue = (): string => {
      if (eq >= 0) return arg.slice(eq + 1);
      const next = argv[i + 1];
      if (next === undefined) throw new Error(`Option --${name} requires a value`);
      i += 1;
      return next;
    };
    if (arg === '--help' || arg === '-h') { help = true; continue; }
    if (arg === '--version' || arg === '-v') { version = true; continue; }
    if (arg === '--require-review') { requireReview = true; continue; }
    if (name === 'repo') { repoRoot = readValue(); continue; }
    if (name === 'db') { dbPath = readValue(); continue; }
    if (name === 'scope') { scopeId = readValue(); continue; }
    if (name === 'policy') { policy = readValue(); continue; }
    if (name === 'trace-file' || name === 'trace') { traceFile = readValue(); continue; }
    if (name === 'granularity') { granularity = readValue(); continue; }
    throw new Error(`Unknown option: ${arg}`);
  }
  if (policy !== 'grounded' && policy !== 'strict') {
    throw new Error('--policy must be "grounded" or "strict"');
  }
  if (granularity !== 'file' && granularity !== 'section' && granularity !== 'symbol') {
    throw new Error('--granularity must be "file", "section" or "symbol"');
  }
  return {
    repoRoot,
    dbPath,
    scopeId,
    defaultPolicy: policy,
    requireReview,
    traceFile,
    provenanceGranularity: granularity,
    help,
    version,
  };
}

const SERVER_HELP = `Usage: kairos-mcp [options]

MCP stdio server for Kairos provenance-aware memory.
stdout carries ONLY JSON-RPC 2.0 frames; diagnostics go to stderr.

Options:
  --repo <path>          Git workspace root (default: cwd; env KAIROS_REPO)
  --db <path>            SQLite path (default: <repo>/.kairos/memory.db; env KAIROS_DB)
  --scope <id>           Memory scope id (default: workspace; env KAIROS_SCOPE)
  --require-review       Reject refresh without a matching reviewId
  --policy <mode>        Default remember policy: grounded | strict (default: grounded)
  --trace-file <path>    Append TraceEvent JSONL records (aliases: --trace; env KAIROS_TRACE_FILE)
  --granularity <level>  Git discovery granularity: file | section | symbol (default: file)
  -h, --help             Show this help
  -v, --version          Print version

Requires Node.js >= 22.13 (uses the built-in node:sqlite module; no native compilation).
`;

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

export async function runStdioServer(argv: readonly string[] = process.argv.slice(2)): Promise<void> {
  // Install before constructing anything so even accidental dependency logs stay off stdout.
  installStdoutGuard();
  const options = parseServerArgs(argv);
  if (options.help) {
    process.stdout.write(SERVER_HELP);
    return;
  }
  if (options.version) {
    process.stdout.write(`${KAIROS_NAME} ${KAIROS_VERSION}\n`);
    return;
  }
  const { server, service, close } = createKairosMcpServer(options);
  const transport = new StdioServerTransport();
  let shuttingDown = false;
  const shutdown = (code = 0): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    close().catch(() => undefined).finally(() => {
      process.exitCode = code;
    });
  };
  process.on('SIGINT', () => shutdown(0));
  process.on('SIGTERM', () => shutdown(0));
  process.on('exit', () => service.close());
  transport.onclose = () => {
    service.close();
  };
  await server.connect(transport);
}

if (isMainModule()) {
  runStdioServer().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`kairos-mcp: ${message}\n`);
    process.exitCode = 1;
  });
}

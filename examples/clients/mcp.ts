import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type {
  ExplainResult, RecallResult, ReconcileResult, RememberResult, StatusResult,
} from '../../src/workspace/memoryService.js';
import { KAIROS_NAME, KAIROS_VERSION } from '../../src/version.js';

export interface ClientWorkspace {
  repoRoot: string;
  dbPath: string;
  scopeId: string;
  requireReview?: boolean;
  /** Explicit local comparison build used only by the offline pilot. */
  comparisonServer?: string;
}

interface ToolResults {
  memory_remember: RememberResult;
  memory_recall: RecallResult;
  memory_reconcile: ReconcileResult;
  memory_explain: ExplainResult;
  memory_status: StatusResult;
}

type ToolPayload<T extends string> = T extends keyof ToolResults ? ToolResults[T] : Record<string, unknown>;

const server = fileURLToPath(new URL('../../../dist/mcp/server.js', import.meta.url));
const timeout = 30_000;

/** Runs the local build over stdio. The caller owns the workspace and must close the client. */
export async function startMcpClient({ repoRoot, dbPath, scopeId, requireReview, comparisonServer }: ClientWorkspace) {
  if (!repoRoot.trim() || !dbPath.trim() || !scopeId.trim()) throw new Error('A workspace, database and scope are required');
  const client = new Client({ name: 'kairos-replay', version: KAIROS_VERSION });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [
      '--disable-warning=ExperimentalWarning', comparisonServer ? resolve(comparisonServer) : server, '--repo', resolve(repoRoot),
      '--db', dbPath === ':memory:' ? dbPath : resolve(dbPath), '--scope', scopeId,
      ...(requireReview ? ['--require-review'] : []),
    ],
    cwd: resolve(repoRoot),
    stderr: 'ignore',
  });
  let closed = false;

  async function close() {
    if (closed) return;
    closed = true;
    await client.close();
  }

  try {
    await client.connect(transport, { timeout });
    const info = client.getServerVersion();
    if (info?.name !== KAIROS_NAME || info.version !== (comparisonServer ? '0.2.0' : KAIROS_VERSION) || !transport.pid) {
      throw new Error('Unexpected Kairos server build or missing child process');
    }
    const tools = (await client.listTools({}, { timeout })).tools.map(tool => tool.name);
    async function call<T extends string>(name: T, args: object = {}): Promise<ToolPayload<T>> {
      if (closed) throw new Error('Kairos MCP client is closed');
      if (!tools.includes(name)) throw new Error('Unadvertised Kairos tool');
      const result = await client.callTool({ name, arguments: { ...args } }, undefined, { timeout });
      const { content, structuredContent: payload } = result;
      if (!Array.isArray(content) || content.length !== 1 || content[0]?.type !== 'text'
        || !payload || typeof payload !== 'object' || !('ok' in payload)
        || !isDeepStrictEqual(JSON.parse(content[0].text), payload)) {
        throw new Error('Invalid or divergent Kairos tool response');
      }
      if (result.isError || payload.ok !== true) {
        const detail = 'error' in payload ? payload.error : undefined;
        const code = detail && typeof detail === 'object' && 'code' in detail && typeof detail.code === 'string'
          && /^[A-Z][A-Z0-9_]{0,63}$/.test(detail.code) ? detail.code : 'TOOL_ERROR';
        throw Object.assign(new Error(`Kairos tool failed (${code})`), { code });
      }
      return payload as ToolPayload<T>;
    }
    return { tools: Object.freeze(tools), call, close };
  } catch (error) {
    await close();
    throw error;
  }
}

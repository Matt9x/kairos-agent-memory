import { SqliteMemoryStore } from '../storage/sqliteStore.js';
import { createMemoryPersistenceAdapter } from '../core/persistenceAdapter.js';
import type { MemoryPersistenceAdapter, TraceSink } from '../core/types.js';
import {
  GitWorkspaceSyncer,
  type GitWorkspaceSyncOptions,
  type SyncOptions,
  type SyncedSource,
} from './gitSync.js';
import type { ProvenanceGranularity, SymbolExtractorPort, SyncSummary } from './types.js';

export interface WorkspaceMemoryOptions {
  repoRoot: string;
  store?: SqliteMemoryStore;
  scopeId?: string;
  provenanceGranularity?: GitWorkspaceSyncOptions['provenanceGranularity'];
  ignore?: readonly string[];
  onTrace?: TraceSink;
  extractor?: SymbolExtractorPort;
}

export interface WorkspaceMemory {
  repoRoot: string;
  scopeId: string;
  provenanceGranularity: ProvenanceGranularity;
  store: SqliteMemoryStore;
  adapter: MemoryPersistenceAdapter;
  syncer: GitWorkspaceSyncer;
  registerSource(sourceId: string, options?: { now?: string | Date }): SyncedSource | null;
  sync(options?: SyncOptions): SyncSummary;
}

/** Compose SqliteMemoryStore + persistence adapter + GitWorkspaceSyncer. */
export function createWorkspaceMemory(options: WorkspaceMemoryOptions): WorkspaceMemory {
  const store = options.store ?? new SqliteMemoryStore(':memory:');
  const scopeId = options.scopeId ?? 'workspace';
  store.ensureScope(scopeId);
  const syncer = new GitWorkspaceSyncer({
    repoRoot: options.repoRoot,
    store,
    scopeId,
    ignore: options.ignore,
    onTrace: options.onTrace,
    provenanceGranularity: options.provenanceGranularity,
    extractor: options.extractor,
  });
  const adapter = createMemoryPersistenceAdapter(store);
  return {
    repoRoot: options.repoRoot,
    scopeId,
    provenanceGranularity: syncer.provenanceGranularity,
    store,
    adapter,
    syncer,
    registerSource(sourceId, registerOptions) {
      return syncer.trackSource(sourceId, registerOptions);
    },
    sync(syncOptions) {
      return syncer.sync(syncOptions);
    },
  };
}

/** One-shot helper: create a workspace binding, sync sources, return the structured summary. */
export function syncWorkspaceSources(options: WorkspaceMemoryOptions & SyncOptions): SyncSummary {
  const workspace = createWorkspaceMemory(options);
  try {
    return workspace.sync(options);
  } finally {
    if (options.store === undefined) workspace.store.close();
  }
}

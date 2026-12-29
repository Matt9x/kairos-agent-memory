import type {
  GateMode,
  MemorySearchResult,
  ProtocolFlags,
  RetrievalCandidate,
  RetrieverQuery,
  TraceSink,
} from '../core/types.js';
import { SqliteMemoryStore } from './sqliteStore.js';

/** Pluggable derived candidate source. Implementations are never authoritative. */
export interface RetrieverPort {
  retrieve(request: RetrieverQuery): Promise<RetrievalCandidate[]> | RetrievalCandidate[];
}

/** Default retriever: FTS5 BM25 over the derived claims_fts table. */
export class SqliteFtsRetriever implements RetrieverPort {
  readonly method = 'fts5';
  readonly store: SqliteMemoryStore;

  constructor(store: SqliteMemoryStore) {
    this.store = store;
  }

  async retrieve({ scopeId, query, limit }: RetrieverQuery): Promise<RetrievalCandidate[]> {
    return this.store.searchFtsCandidates(scopeId, query, limit);
  }
}

export interface HybridRetrieverOptions {
  store: SqliteMemoryStore;
  /** Explicit role-specific retrievers. */
  ftsRetriever?: RetrieverPort;
  externalRetriever?: RetrieverPort;
  /** Alias for externalRetriever. */
  external?: RetrieverPort;
  /** Optional explicit fusion list; defaults to [ftsRetriever, externalRetriever, ...extras]. */
  retrievers?: RetrieverPort[];
  extraRetrievers?: RetrieverPort[];
  flags?: ProtocolFlags;
  rrfK?: number;
}

export interface HybridSearchRequest {
  scopeId: string;
  now: string;
  query: string;
  limit?: number;
  flags?: ProtocolFlags;
  onTrace?: TraceSink;
}

/**
 * Reciprocal Rank Fusion over multiple candidate sources. Fused scores are
 * `sum(1 / (k + rank))` with 1-based ranks (default k = 60). Ties break by
 * claimId so ordering is deterministic.
 */
export function reciprocalRankFusion(lists: ReadonlyArray<ReadonlyArray<RetrievalCandidate>>, k = 60): RetrievalCandidate[] {
  const scores = new Map<string, number>();
  const methods = new Map<string, Set<string>>();
  for (const list of lists) {
    const seen = new Set<string>();
    let rank = 0;
    for (const candidate of list) {
      if (!candidate || typeof candidate.claimId !== 'string' || !candidate.claimId) continue;
      if (seen.has(candidate.claimId)) continue;
      seen.add(candidate.claimId);
      rank += 1;
      scores.set(candidate.claimId, (scores.get(candidate.claimId) ?? 0) + 1 / (k + rank));
      const methodSet = methods.get(candidate.claimId) ?? new Set<string>();
      methodSet.add(typeof candidate.method === 'string' && candidate.method ? candidate.method : 'unknown');
      methods.set(candidate.claimId, methodSet);
    }
  }
  return [...scores.entries()]
    .map(([claimId, score]) => ({
      claimId,
      score,
      method: `rrf:${[...(methods.get(claimId) ?? [])].sort().join('+')}`,
    }))
    .sort((a, b) => b.score - a.score || a.claimId.localeCompare(b.claimId, 'en'));
}

/**
 * Pluggable retrieval coordinator: executes FTS5, external, or RRF hybrid
 * candidate retrieval, then applies the live Kairos gate via candidate-local
 * batch loading. Derived candidates never bypass eligibility.
 */
export class HybridRetriever {
  readonly store: SqliteMemoryStore;
  readonly ftsRetriever: RetrieverPort;
  readonly externalRetriever?: RetrieverPort;
  readonly fusionRetrievers: RetrieverPort[];
  readonly flags: ProtocolFlags;
  readonly rrfK: number;

  constructor(options: HybridRetrieverOptions);
  constructor(
    store: SqliteMemoryStore,
    retrievers: RetrieverPort[],
    options?: { flags?: ProtocolFlags; rrfK?: number },
  );
  constructor(
    source: HybridRetrieverOptions | SqliteMemoryStore,
    positionalRetrievers?: RetrieverPort[],
    extra?: { flags?: ProtocolFlags; rrfK?: number },
  ) {
    const options: HybridRetrieverOptions = source instanceof SqliteMemoryStore
      ? { store: source, retrievers: positionalRetrievers ?? [], flags: extra?.flags, rrfK: extra?.rrfK }
      : source;
    this.store = options.store;
    let external = options.externalRetriever ?? options.external;
    if (!external && options.retrievers && options.retrievers.length > 1) {
      external = options.retrievers[1];
    }
    this.externalRetriever = external;
    this.ftsRetriever = options.ftsRetriever
      ?? (options.retrievers && options.retrievers.length ? options.retrievers[0]! : new SqliteFtsRetriever(options.store));
    const fusion: RetrieverPort[] = [];
    const seen = new Set<RetrieverPort>();
    const add = (retriever: RetrieverPort | undefined): void => {
      if (retriever && !seen.has(retriever)) {
        seen.add(retriever);
        fusion.push(retriever);
      }
    };
    if (options.retrievers && options.retrievers.length) {
      for (const retriever of options.retrievers) add(retriever);
    } else {
      add(this.ftsRetriever);
      add(external);
    }
    for (const retriever of options.extraRetrievers ?? []) add(retriever);
    this.fusionRetrievers = fusion;
    this.flags = options.flags ?? {};
    this.rrfK = options.rrfK ?? 60;
  }

  async search(request: HybridSearchRequest): Promise<MemorySearchResult> {
    const limit = request.limit ?? 10;
    const flags: ProtocolFlags = { ...this.flags, ...(request.flags ?? {}) };
    const retrievalMode = flags.retrievalMode ?? 'hybrid';
    const gateMode = (flags.gateMode ?? 'fail-closed-with-hints') as GateMode;
    if (retrievalMode !== 'fts5' && retrievalMode !== 'external' && retrievalMode !== 'hybrid') {
      throw new Error(`Invalid retrieval mode: ${String(retrievalMode)}`);
    }
    if (retrievalMode === 'external' && !this.externalRetriever) {
      throw new Error('External retriever is not configured');
    }

    const retrieveLists = async (probe: number): Promise<RetrievalCandidate[][]> => {
      const query: RetrieverQuery = { scopeId: request.scopeId, query: request.query, limit: probe };
      if (retrievalMode === 'fts5') return [await this.ftsRetriever.retrieve(query)];
      if (retrievalMode === 'external') return [await this.externalRetriever!.retrieve(query)];
      return Promise.all(this.fusionRetrievers.map(async (retriever) => retriever.retrieve(query)));
    };

    // Retrievers return candidates ranked by relevance; the live gate may reject
    // an arbitrary prefix of them. Start at `limit` (preserving retriever cost
    // and call contracts in the common case), then expand only when a retriever
    // saturated its window and fewer than `limit` eligible hits survived.
    let probe = limit;
    let result: MemorySearchResult = { hits: [], staleHints: [] };
    for (;;) {
      const lists = await retrieveLists(probe);
      const candidates = retrievalMode === 'hybrid'
        ? reciprocalRankFusion(lists, this.rrfK)
        : (lists[0] ?? []);
      result = this.store.gateCandidates(
        request.scopeId,
        candidates.map((candidate) => candidate.claimId),
        {
          now: request.now,
          query: request.query,
          limit,
          gateMode,
          // One logical trace is emitted after backfill completes.
          onTrace: undefined,
        },
      );
      if (gateMode === 'off' || result.hits.length >= limit) break;
      const saturated = lists.some((list) => list.length >= probe);
      if (!saturated) break;
      const nextProbe = Math.min(probe * 4, 100_000);
      if (nextProbe <= probe) break;
      probe = nextProbe;
    }

    if (request.onTrace) {
      request.onTrace({
        type: 'search',
        scopeId: request.scopeId,
        hitCount: result.hits.length,
        staleHintCount: result.staleHints.length,
      });
      for (const hint of result.staleHints) {
        request.onTrace({
          type: 'stale-hint',
          scopeId: request.scopeId,
          claimId: hint.claimId,
          status: hint.status,
          blockerCodes: hint.blockers.map((blocker) => blocker.code),
        });
      }
    }
    return result;
  }

  /** Alias for `search` for callers that mirror the store API. */
  searchMemory(request: HybridSearchRequest): Promise<MemorySearchResult> {
    return this.search(request);
  }
}

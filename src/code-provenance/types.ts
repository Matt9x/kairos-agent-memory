import type { ProvenanceGranularity, TraceSink } from '../core/types.js';
export type { ProvenanceGranularity };

export type SourceLevel = 'file' | 'section' | 'symbol';


export interface ParsedSourceId {
  /** Canonical string form of this source id. */
  raw: string;
  level: SourceLevel;
  scheme: SourceLevel;
  /** Normalized repo-relative POSIX path (no leading slash, no '..'). */
  relpath: string;
  /** Fragment without leading '#': heading path for sections, symbol path for symbols. */
  fragment?: string;
  /** Markdown heading slug path segments, e.g. ['auth', 'token-refresh']. */
  headingPath?: string[];
  /** Code symbol path, e.g. 'AuthService.verifyToken' or 'verify_token'. */
  symbolPath?: string;
}

export interface ResolveContext {
  repoRoot: string;
  ignore?: readonly string[];
}

export interface ResolvedSource {
  sourceId: string;
  level: SourceLevel;
  relpath: string;
  /** Canonical content whose sha256 is `digest`: normalized file text, section body, or normalized symbol code. */
  content: string;
  /** Lowercase hex sha256 of `content`. */
  digest: string;
  headingPath?: string[];
  symbolPath?: string;
  startLine?: number;
  endLine?: number;
}

export interface SourceResolver {
  readonly level?: SourceLevel;
  supports(parsed: ParsedSourceId): boolean;
  resolve(parsed: ParsedSourceId, context: ResolveContext): ResolvedSource | null;
}

export interface SymbolDescriptor {
  symbolPath: string;
  kind: 'function' | 'class' | 'method' | 'interface' | 'type' | 'enum';
  startIndex: number;
  endIndex: number;
  startLine: number;
  endLine: number;
}

/** Abstraction for future tree-sitter / other symbol extractors. */
export interface SymbolExtractorPort {
  readonly name: string;
  supports(relpath: string): boolean;
  extractSymbols(relpath: string, content: string): SymbolDescriptor[];
  listSymbols(relpath: string, content: string): string[];
  /** Normalize an extracted raw symbol slice (strip comments, collapse insignificant whitespace). */
  normalizeSymbol(raw: string, relpath: string): string;
}

export interface SyncSummary {
  scannedFiles: number;
  updatedSources: number;
  removedSources: number;
  driftedClaimIds: string[];
  durationMs: number;
  /** Optional extra diagnostics for callers/tests. */
  trackedSources?: number;
  skippedSources?: number;
  head?: string;
  workspaceDirty?: boolean;
  traceEvents?: number;
}

export interface SyncTraceEvent {
  type: string;
  scopeId?: string;
  relpath?: string;
  sourceId?: string;
  [key: string]: unknown;
}

export type SyncTraceSink = TraceSink;

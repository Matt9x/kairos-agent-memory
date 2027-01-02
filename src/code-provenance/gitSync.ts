import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { explainMemoryEligibilityBatch } from '../core/memoryCore.js';
import type { MemorySnapshotLike, TraceSink } from '../core/types.js';
import type { SqliteMemoryStore, SourceSyncEntry } from '../storage/sqliteStore.js';
import { isIgnoredPath, parseSourceId, resolveRepoPath } from './sourceUri.js';
import { buildFileSourceId } from './sourceUri.js';
import { listSectionSourceIds } from './markdownResolver.js';
import {
  builtinSymbolExtractor,
  createSymbolResolver,
  isJavaScriptLike,
  isPythonLike,
  listSymbolSourceIds,
} from './symbolResolver.js';
import { fileResolver } from './fileResolver.js';
import { markdownResolver } from './markdownResolver.js';
import type {
  ParsedSourceId,
  ProvenanceGranularity,
  ResolvedSource,
  SourceResolver,
  SymbolExtractorPort,
  SyncSummary,
} from './types.js';

export interface SyncedSource extends ResolvedSource {
  sourceVersion: string;
  sourceDigest: string;
}

export interface GitWorkspaceSyncOptions {
  repoRoot: string;
  store: SqliteMemoryStore;
  scopeId: string;
  ignore?: readonly string[];
  /** Local runtime files, such as trace output, that cannot be used as evidence. */
  runtimeFiles?: readonly string[];
  onTrace?: TraceSink;
  /** Automatic discovery granularity for changed files. Defaults to 'file'. */
  provenanceGranularity?: ProvenanceGranularity | 'l1' | 'l2' | 'l3';
  extractor?: SymbolExtractorPort;
}

export interface SyncOptions {
  /** Extra source URIs to track before syncing. */
  sources?: readonly string[];
  /** Override sync timestamp (canonical ISO UTC or Date). */
  now?: string | Date;
  /** Scan all git-tracked files at the configured granularity in addition to tracked sources. */
  scanAll?: boolean;
}

interface GitStatusEntry {
  code: string;
  path: string;
  origPath?: string;
}

interface NameStatusEntry {
  status: string;
  path: string;
  origPath?: string;
}

interface ExistingSource {
  id: string;
  content: string;
  sourceVersion: string;
  sourceDigest: string;
  invalidatedAt: string | null;
}

function runGit(repoRoot: string, args: readonly string[]): string {
  return execFileSync('git', [...args], {
    cwd: repoRoot,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
    maxBuffer: 64 * 1024 * 1024,
  });
}

function parsePorcelainZ(raw: string): GitStatusEntry[] {
  const parts = raw.split('\0');
  const entries: GitStatusEntry[] = [];
  let i = 0;
  while (i < parts.length) {
    const entry = parts[i++]!;
    if (!entry) continue;
    if (entry.length < 4) continue;
    const code = entry.slice(0, 2);
    const path = entry.slice(3);
    if (code.includes('R') || code.includes('C')) {
      const origPath = parts[i++] ?? '';
      entries.push({ code, path, origPath });
    } else {
      entries.push({ code, path });
    }
  }
  return entries;
}

function parseNameStatusZ(raw: string): NameStatusEntry[] {
  const parts = raw.split('\0');
  const entries: NameStatusEntry[] = [];
  let i = 0;
  while (i < parts.length) {
    const status = parts[i++]!;
    if (!status) continue;
    if (status.startsWith('R') || status.startsWith('C')) {
      const origPath = parts[i++] ?? '';
      const path = parts[i++] ?? '';
      entries.push({ status, path, origPath });
    } else {
      const path = parts[i++] ?? '';
      entries.push({ status, path });
    }
  }
  return entries;
}

function normalizeGranularity(value: GitWorkspaceSyncOptions['provenanceGranularity']): ProvenanceGranularity {
  if (value === 'section' || value === 'l2') return 'section';
  if (value === 'symbol' || value === 'l3') return 'symbol';
  return 'file';
}

function resolveSyncNow(now?: string | Date): string {
  if (now === undefined) return new Date().toISOString();
  if (now instanceof Date) return now.toISOString();
  const parsed = new Date(now);
  if (Number.isNaN(parsed.getTime())) throw new Error('Invalid sync timestamp');
  return parsed.toISOString();
}

/**
 * Git workspace incremental synchronizer. Tracks current code/doc sources in
 * the `sources` table (never claim historical refs) and marks vanished
 * files/headings/symbols as invalidated so claims fail closed.
 */
export class GitWorkspaceSyncer {
  readonly repoRoot: string;
  readonly store: SqliteMemoryStore;
  readonly scopeId: string;
  readonly ignore: readonly string[];
  private readonly runtimePaths = new Set<string>();
  private readonly pendingRuntimeLinks = new Set<string>();
  readonly onTrace?: TraceSink;
  readonly provenanceGranularity: ProvenanceGranularity;
  readonly extractor: SymbolExtractorPort;
  readonly resolvers: readonly SourceResolver[];
  private lastHead: string | null = null;

  constructor(options: GitWorkspaceSyncOptions);
  constructor(
    repoRoot: string,
    store: SqliteMemoryStore,
    options?: Omit<GitWorkspaceSyncOptions, 'repoRoot' | 'store'>,
  );
  constructor(
    source: GitWorkspaceSyncOptions | string,
    positionalStore?: SqliteMemoryStore,
    positionalOptions?: Omit<GitWorkspaceSyncOptions, 'repoRoot' | 'store'>,
  ) {
    const options: GitWorkspaceSyncOptions = typeof source === 'string'
      ? { repoRoot: source, store: positionalStore!, scopeId: positionalOptions?.scopeId ?? 'workspace', ...positionalOptions }
      : source;
    this.repoRoot = options.repoRoot;
    this.store = options.store;
    this.scopeId = options.scopeId;
    this.ignore = options.ignore ?? [];
    const db = this.store.path;
    const paths = [...(options.runtimeFiles ?? [])];
    if (db !== ':memory:') paths.push(db, db + '-wal', db + '-shm', db + '-journal');
    for (const path of paths) {
      const absolute = resolve(path);
      this.runtimePaths.add(this.pathKey(absolute));
      // Trace files and SQLite sidecars may not exist when the syncer starts.
      // Resolve the containing directory too, so an alias of the worktree
      // cannot turn a later-created runtime file into a tracked source.
      try {
        const parent = realpathSync.native(dirname(absolute));
        this.runtimePaths.add(this.pathKey(resolve(parent, basename(absolute))));
      } catch { /* Keep the configured path if its directory is unavailable. */ }
      try { this.runtimePaths.add(this.pathKey(realpathSync.native(absolute))); }
      catch {
        // A final symlink can exist before the first append creates its
        // destination. Retry only those links, not absent SQLite sidecars.
        try {
          if (lstatSync(absolute, { throwIfNoEntry: false })?.isSymbolicLink()) this.pendingRuntimeLinks.add(absolute);
        } catch { /* The configured name is already excluded. */ }
      }
    }
    this.onTrace = options.onTrace;
    this.provenanceGranularity = normalizeGranularity(options.provenanceGranularity);
    this.extractor = options.extractor ?? builtinSymbolExtractor;
    this.resolvers = [
      fileResolver,
      markdownResolver,
      createSymbolResolver(this.extractor),
    ];
  }

  private emit(event: Record<string, unknown>): void {
    if (!this.onTrace) return;
    this.onTrace({ type: String(event.type ?? 'sync'), scopeId: this.scopeId, ...event });
  }

  private pathKey(path: string): string {
    return process.platform === 'win32' ? path.toLowerCase() : path;
  }

  private runtimeFile(relpath: string): boolean {
    if (!this.runtimePaths.size) return false;
    const path = resolve(this.repoRoot, relpath);
    for (const link of this.pendingRuntimeLinks) {
      try {
        this.runtimePaths.add(this.pathKey(realpathSync.native(link)));
        this.pendingRuntimeLinks.delete(link);
      } catch { /* Recheck after the first write. */ }
    }
    if (this.runtimePaths.has(this.pathKey(path))) return true;
    try {
      return this.runtimePaths.has(this.pathKey(realpathSync.native(path)));
    } catch {
      return false;
    }
  }

  excludes(relpath: string): boolean {
    return isIgnoredPath(relpath, this.ignore) || this.runtimeFile(relpath);
  }

  private gitState(): {
    head: string;
    shortHead: string;
    status: GitStatusEntry[];
    changedPaths: Set<string>;
    dirtyPaths: Set<string>;
    workspaceDirty: boolean;
  } {
    let head = 'UNBORN';
    let shortHead = 'unborn';
    try {
      const revisions = runGit(this.repoRoot, ['rev-parse', 'HEAD', '--short', 'HEAD']).trim().split(/\r?\n/);
      head = revisions[0] || 'UNBORN';
      shortHead = revisions[1] || 'unborn';
    } catch {
      head = 'UNBORN';
      shortHead = 'unborn';
    }

    let status: GitStatusEntry[] = [];
    try {
      status = parsePorcelainZ(runGit(this.repoRoot, ['status', '--porcelain', '-z']));
    } catch {
      status = [];
    }

    const changedPaths = new Set<string>();
    const dirtyPaths = new Set<string>();
    for (const entry of status) {
      dirtyPaths.add(entry.path);
      if (entry.origPath) dirtyPaths.add(entry.origPath);
      if (!entry.code.includes('D')) changedPaths.add(entry.path);
    }

    // Also consult git diff (working+index relative HEAD) for completeness.
    try {
      for (const entry of parseNameStatusZ(runGit(this.repoRoot, ['diff', '--name-status', '-z', '-M', 'HEAD']))) {
        if (entry.status.startsWith('D')) continue;
        if (!entry.status.startsWith('R') && !entry.status.startsWith('C')) {
          dirtyPaths.add(entry.path);
        }
        changedPaths.add(entry.path);
      }
    } catch {
      // Repository may have no HEAD yet; status already covers untracked changes.
    }

    if (this.lastHead && this.lastHead !== head) {
      try {
        for (const entry of parseNameStatusZ(
          runGit(this.repoRoot, ['diff', '--name-status', '-z', '-M', this.lastHead, head]),
        )) {
          if (!entry.status.startsWith('D')) changedPaths.add(entry.path);
        }
      } catch {
        // Previous head may be unreachable (rebase/reset); tracked sources still resolve.
      }
    }

    return { head, shortHead, status, changedPaths, dirtyPaths, workspaceDirty: status.length > 0 };
  }

  private resolveParsed(parsed: ParsedSourceId): ResolvedSource | null {
    const resolver = this.resolvers.find((candidate) => candidate.supports(parsed));
    if (!resolver) return null;
    return resolver.resolve(parsed, { repoRoot: this.repoRoot, ignore: this.ignore });
  }

  private versionFor(relpath: string, dirtyPaths: ReadonlySet<string>, shortHead: string): string {
    if (!dirtyPaths.has(relpath)) return `git:${shortHead}`;
    let mtimeMs = 0;
    try {
      mtimeMs = Math.floor(statSync(resolveRepoPath(this.repoRoot, relpath)).mtimeMs);
    } catch {
      mtimeMs = 0;
    }
    return `dirty:${shortHead}:${mtimeMs}`;
  }

  private existingSources(): Map<string, ExistingSource> {
    const rows = this.store.db.prepare(`
      SELECT id, content, source_version, source_digest, invalidated_at
      FROM sources WHERE scope_id = ?
    `).all(this.scopeId) as Array<Record<string, unknown>>;
    const map = new Map<string, ExistingSource>();
    for (const row of rows) {
      if (typeof row.id !== 'string') continue;
      map.set(row.id, {
        id: row.id,
        content: typeof row.content === 'string' ? row.content : '',
        sourceVersion: typeof row.source_version === 'string' ? row.source_version : '',
        sourceDigest: typeof row.source_digest === 'string' ? row.source_digest : '',
        invalidatedAt: typeof row.invalidated_at === 'string' ? row.invalidated_at : null,
      });
    }
    return map;
  }

  private claimReferencedSourceIds(): Set<string> {
    const ids = new Set<string>();
    const rows = this.store.db.prepare('SELECT source_refs_json FROM claims WHERE scope_id = ?').all(this.scopeId) as
      Array<{ source_refs_json?: unknown }>;
    for (const row of rows) {
      if (typeof row.source_refs_json !== 'string') continue;
      try {
        const refs: unknown = JSON.parse(row.source_refs_json);
        if (!Array.isArray(refs)) continue;
        for (const ref of refs) {
          if (ref !== null && typeof ref === 'object' && !Array.isArray(ref)) {
            const sourceId = (ref as { sourceId?: unknown }).sourceId;
            if (typeof sourceId === 'string' && sourceId) ids.add(sourceId);
          }
        }
      } catch {
        // Malformed historical refs remain fail-closed in the core; skip here.
      }
    }
    return ids;
  }

  private discoverForFile(relpath: string): string[] {
    if (this.excludes(relpath)) return [];
    let fullPath: string;
    try {
      fullPath = resolveRepoPath(this.repoRoot, relpath);
      if (!statSync(fullPath).isFile()) return [];
    } catch {
      return [];
    }
    if (this.provenanceGranularity === 'file') return [buildFileSourceId(relpath)];
    let content: string;
    try {
      content = readFileSync(fullPath, 'utf8').replace(/\r\n?/g, '\n');
    } catch {
      return [];
    }
    const isMarkdown = /\.(?:md|markdown)$/i.test(relpath);
    if (this.provenanceGranularity === 'section') {
      if (isMarkdown) return listSectionSourceIds(relpath, content);
      return [buildFileSourceId(relpath)];
    }
    if (isJavaScriptLike(relpath) || isPythonLike(relpath)) {
      return listSymbolSourceIds(relpath, content);
    }
    if (isMarkdown) return listSectionSourceIds(relpath, content);
    return [buildFileSourceId(relpath)];
  }

  /** Alias for `trackSource`. */
  registerSource(sourceId: string, options: { now?: string | Date } = {}): SyncedSource | null {
    return this.trackSource(sourceId, options);
  }

  /**
   * Re-resolve every source from disk. Unchanged digests keep their original
   * version, so a batch only needs Git metadata when a digest is new.
   */
  private observeBatch(ids: readonly string[], existing: Map<string, ExistingSource>, trackHead: boolean) {
    let git: ReturnType<GitWorkspaceSyncer['gitState']> | undefined;
    return ids.map(id => {
      const parsed = parseSourceId(id);
      if (this.excludes(parsed.relpath)) return null;
      const resolved = this.resolveParsed(parsed);
      if (!resolved) return null;
      const prior = existing.get(parsed.raw);
      let sourceVersion: string;
      if (prior?.sourceDigest === resolved.digest) {
        sourceVersion = prior.sourceVersion;
      } else {
        git ??= this.gitState();
        if (trackHead && this.lastHead === null && git.head !== 'UNBORN') this.lastHead = git.head;
        sourceVersion = this.versionFor(parsed.relpath, git.dirtyPaths, git.shortHead);
      }
      return { ...resolved, sourceDigest: resolved.digest, sourceVersion };
    });
  }

  /** Observe the same version as tracking without modifying the stored projection. */
  observeSources(ids: readonly string[]): Array<SyncedSource | null> {
    return this.observeBatch(ids, this.existingSources(), false);
  }

  /** Resolve and store/update one explicit source URI; returns null when missing. */
  trackSource(sourceId: string, options: { now?: string | Date } = {}): SyncedSource | null {
    return this.trackSources([sourceId], options)[0]!;
  }

  /** One Git observation and at most one atomic source write per proposal. */
  trackSources(ids: readonly string[], options: { now?: string | Date } = {}): Array<SyncedSource | null> {
    this.store.ensureScope(this.scopeId);
    const existing = this.existingSources();
    const observed = this.observeBatch(ids, existing, true);
    const changed = new Map<string, SyncedSource>();
    for (const source of observed) {
      if (!source) continue;
      const prior = existing.get(source.sourceId);
      if (prior?.sourceDigest !== source.digest || prior.invalidatedAt !== null) {
        changed.set(source.sourceId, source);
      }
    }
    if (changed.size) {
      this.store.applySourceSync(this.scopeId, Array.from(changed.values(), source => ({
        id: source.sourceId,
        content: source.content,
        sourceVersion: source.sourceVersion,
        sourceDigest: source.digest,
        invalidatedAt: null,
      })), [], resolveSyncNow(options.now));
      for (const source of changed.values()) {
        this.emit({
          type: 'source-tracked', sourceId: source.sourceId, relpath: source.relpath,
          digestChanged: existing.get(source.sourceId)?.sourceDigest !== source.digest,
        });
      }
    }
    return observed;
  }

  sync(options: SyncOptions = {}): SyncSummary {
    const started = performance.now();
    const nowIso = resolveSyncNow(options.now);
    this.store.ensureScope(this.scopeId);
    let traceEvents = 0;
    const trace = (event: Record<string, unknown>): void => {
      traceEvents += 1;
      this.emit(event);
    };

    const git = this.gitState();
    trace({ type: 'sync-start', head: git.shortHead, workspaceDirty: git.workspaceDirty });

    const existingMap = this.existingSources();
    const tracked = new Set<string>();
    for (const id of existingMap.keys()) tracked.add(id);
    for (const id of this.claimReferencedSourceIds()) tracked.add(id);
    const explicit = options.sources ?? [];
    for (const id of explicit) tracked.add(id);

    // Discover sources in changed (and optionally all) repository files.
    const discoveryPaths = new Set<string>(git.changedPaths);
    if (options.scanAll) {
      try {
        const listed = runGit(this.repoRoot, ['ls-files', '-z']).split('\0').filter(Boolean);
        for (const relpath of listed) discoveryPaths.add(relpath);
      } catch {
        // ignore discovery failure; tracked sources still resolve
      }
    }
    for (const relpath of discoveryPaths) {
      for (const sourceId of this.discoverForFile(relpath)) {
        tracked.add(sourceId);
      }
    }

    const scannedFiles = new Set<string>();
    const upserts: SourceSyncEntry[] = [];
    const invalidations: string[] = [];
    const changedSourceIds = new Set<string>();
    let updatedSources = 0;
    let removedSources = 0;
    let skippedSources = 0;

    for (const sourceId of tracked) {
      let parsed: ParsedSourceId;
      try {
        parsed = parseSourceId(sourceId);
      } catch {
        skippedSources += 1;
        trace({ type: 'source-skipped', sourceId, reason: 'invalid-uri' });
        continue;
      }
      if (this.excludes(parsed.relpath)) {
        const old = existingMap.get(parsed.raw);
        if (old && old.invalidatedAt === null && this.runtimeFile(parsed.relpath)) {
          invalidations.push(parsed.raw);
          removedSources++;
          changedSourceIds.add(parsed.raw);
        }
        skippedSources += 1;
        trace({ type: 'source-skipped', sourceId: parsed.raw, relpath: parsed.relpath, reason: 'ignored-path' });
        continue;
      }

      scannedFiles.add(parsed.relpath);
      const existing = existingMap.get(parsed.raw);
      const resolved = this.resolveParsed(parsed);

      if (resolved) {
        if (existing && existing.sourceDigest === resolved.digest && existing.invalidatedAt === null) {
          skippedSources += 1;
          continue;
        }
        let sourceVersion: string;
        if (existing && existing.sourceDigest === resolved.digest) {
          sourceVersion = existing.sourceVersion; // reactivation keeps the historical version
        } else {
          sourceVersion = this.versionFor(parsed.relpath, git.dirtyPaths, git.shortHead);
        }
        upserts.push({
          id: parsed.raw,
          content: resolved.content,
          sourceVersion,
          sourceDigest: resolved.digest,
          invalidatedAt: null,
        });
        updatedSources += 1;
        changedSourceIds.add(parsed.raw);
        trace({
          type: existing ? 'source-updated' : 'source-added',
          sourceId: parsed.raw,
          relpath: parsed.relpath,
          digestChanged: !existing || existing.sourceDigest !== resolved.digest,
        });
      } else if (existing && existing.invalidatedAt === null) {
        invalidations.push(parsed.raw);
        removedSources += 1;
        changedSourceIds.add(parsed.raw);
        trace({ type: 'source-invalidated', sourceId: parsed.raw, relpath: parsed.relpath });
      } else {
        skippedSources += 1;
      }
    }

    if (upserts.length || invalidations.length) {
      this.store.applySourceSync(this.scopeId, upserts, invalidations, nowIso);
    }

    // Determine which visible claims are now blocked because of changed/removed sources.
    const driftedClaimIds: string[] = [];
    if (changedSourceIds.size) {
      try {
        const snapshot: MemorySnapshotLike = this.store.readLocalSnapshot(this.scopeId);
        const affected = snapshot.claims.filter((claim) =>
          claim.sources.some((ref) => changedSourceIds.has(ref.sourceId)));
        if (affected.length) {
          const decisions = explainMemoryEligibilityBatch(snapshot, {
            scopeId: this.scopeId,
            now: nowIso,
            claimIds: affected.map((claim) => claim.id),
          });
          for (const claim of affected) {
            const decision = decisions.get(claim.id);
            if (decision && !decision.eligible && decision.blockers.some((blocker) => blocker.code.startsWith('source-'))) {
              driftedClaimIds.push(claim.id);
            }
          }
        }
      } catch {
        // Projection may be unavailable if caller corrupted storage; sync summary still reports changes.
      }
    }
    driftedClaimIds.sort((a, b) => a.localeCompare(b, 'en'));

    this.lastHead = git.head === 'UNBORN' ? null : git.head;
    const summary: SyncSummary = {
      scannedFiles: scannedFiles.size,
      updatedSources,
      removedSources,
      driftedClaimIds,
      durationMs: Number((performance.now() - started).toFixed(3)),
      trackedSources: tracked.size,
      skippedSources,
      head: git.shortHead,
      workspaceDirty: git.workspaceDirty,
      traceEvents,
    };
    trace({
      type: 'sync-complete',
      scannedFiles: summary.scannedFiles,
      updatedSources,
      removedSources,
      driftedClaimIds: driftedClaimIds.length,
      durationMs: summary.durationMs,
    });
    summary.traceEvents = traceEvents;
    return summary;
  }
}

export { normalizeGranularity };

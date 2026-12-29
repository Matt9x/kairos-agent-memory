import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import type { ParsedSourceId, ResolveContext, ResolvedSource, SourceResolver } from './types.js';
import { resolveRepoPath } from './sourceUri.js';

export function sha256Hex(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex');
}

export function normalizeLineEndings(content: string): string {
  return content.replace(/\r\n?/g, '\n');
}

export function resolveFileSource(parsed: ParsedSourceId, context: ResolveContext): ResolvedSource | null {
  if (parsed.level !== 'file') return null;
  try {
    const fullPath = resolveRepoPath(context.repoRoot, parsed.relpath);
    const stats = statSync(fullPath);
    if (!stats.isFile()) return null;
    const content = normalizeLineEndings(readFileSync(fullPath, 'utf8'));
    // Empty / whitespace-only files (e.g. __init__.py, .gitkeep) cannot satisfy
    // the canonical source invariant requiring non-empty content.
    if (!content.trim()) return null;
    return {
      sourceId: parsed.raw,
      level: 'file',
      relpath: parsed.relpath,
      content,
      digest: sha256Hex(content),
    };
  } catch {
    return null;
  }
}

export const fileResolver: SourceResolver = {
  level: 'file',
  supports(parsed: ParsedSourceId): boolean {
    return parsed.level === 'file';
  },
  resolve: resolveFileSource,
};

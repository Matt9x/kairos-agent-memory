import { realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, relative, resolve } from 'node:path';
import type { ParsedSourceId, SourceLevel } from './types.js';

export class SourceUriError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SourceUriError';
  }
}

const DEFAULT_IGNORED_SEGMENTS = new Set([
  '.git', '.kairos', 'node_modules', 'dist', 'dist-test', 'build', 'coverage', '.next', '.cache', 'tmp', 'temp',
]);

const SLUG_SEGMENT = /^[\p{L}\p{N}_-]+$/u;
const SYMBOL_SEGMENT = /^[A-Za-z_$\p{L}][\w$\p{L}\p{N}]*$/u;

function assertSafeRawPath(pathPart: string): string {
  if (!pathPart) throw new SourceUriError('Source URI path is empty');
  if (pathPart.includes('\\')) throw new SourceUriError('Source URI path must use POSIX separators');
  if (/[\u0000-\u001f\u007f]/.test(pathPart)) throw new SourceUriError('Source URI path contains control characters');
  if (pathPart.startsWith('/')) throw new SourceUriError('Source URI path must be repository-relative');
  if (/^[A-Za-z]:/.test(pathPart)) throw new SourceUriError('Absolute drive paths are not allowed');
  if (pathPart.includes('#') || pathPart.includes('?')) {
    throw new SourceUriError('Source URI path contains a reserved delimiter');
  }
  const segments = pathPart.split('/');
  for (const segment of segments) {
    if (!segment || segment === '.' || segment === '..') {
      throw new SourceUriError('Source URI path must be a normalized repository-relative path');
    }
    if (segment !== segment.trim()) throw new SourceUriError('Source URI path segment has surrounding whitespace');
  }
  return segments.join('/');
}

export function normalizeRepoRelpath(pathPart: string): string {
  return assertSafeRawPath(pathPart);
}

export function parseHeadingFragment(fragment: string): string[] {
  if (!fragment) throw new SourceUriError('Section heading fragment is empty');
  const segments = fragment.split('/');
  for (const segment of segments) {
    if (!segment || segment === '.' || segment === '..' || !SLUG_SEGMENT.test(segment)) {
      throw new SourceUriError(`Invalid heading fragment: ${fragment}`);
    }
  }
  return segments;
}

export function parseSymbolFragment(fragment: string): string {
  if (!fragment) throw new SourceUriError('Symbol fragment is empty');
  if (/\s/.test(fragment)) throw new SourceUriError('Symbol fragment must not contain whitespace');
  const segments = fragment.split('.');
  for (const segment of segments) {
    if (!segment || !SYMBOL_SEGMENT.test(segment)) {
      throw new SourceUriError(`Invalid symbol path: ${fragment}`);
    }
  }
  return fragment;
}

export function parseSourceId(raw: string): ParsedSourceId {
  if (typeof raw !== 'string' || !raw.length) throw new SourceUriError('Source URI must be a non-empty string');
  const colon = raw.indexOf(':');
  if (colon <= 0) throw new SourceUriError('Source URI is missing a scheme');
  const scheme = raw.slice(0, colon);
  if (scheme !== 'file' && scheme !== 'section' && scheme !== 'symbol') {
    throw new SourceUriError(`Unsupported source URI scheme: ${scheme}`);
  }
  const rest = raw.slice(colon + 1);
  if (!rest) throw new SourceUriError('Source URI has no path');
  if (/^[A-Za-z]:/.test(rest)) throw new SourceUriError('Absolute drive paths are not allowed');

  if (scheme === 'file') {
    if (rest.includes('#')) throw new SourceUriError('File source URIs must not contain a fragment');
    const relpath = assertSafeRawPath(rest);
    return { raw: `file:${relpath}`, level: 'file', scheme: 'file', relpath };
  }

  const hash = rest.indexOf('#');
  if (hash < 0) throw new SourceUriError(`${scheme} source URI requires a #fragment`);
  const pathPart = rest.slice(0, hash);
  const fragment = rest.slice(hash + 1);
  if (fragment.includes('#')) throw new SourceUriError('Source URI fragment contains an extra #');
  const relpath = assertSafeRawPath(pathPart);

  if (scheme === 'section') {
    const headingPath = parseHeadingFragment(fragment);
    const canonical = headingPath.join('/');
    return {
      raw: `section:${relpath}#${canonical}`,
      level: 'section',
      scheme: 'section',
      relpath,
      fragment: canonical,
      headingPath,
    };
  }

  const symbolPath = parseSymbolFragment(fragment);
  return {
    raw: `symbol:${relpath}#${symbolPath}`,
    level: 'symbol',
    scheme: 'symbol',
    relpath,
    fragment: symbolPath,
    symbolPath,
  };
}

export function tryParseSourceId(raw: string): ParsedSourceId | null {
  try {
    return parseSourceId(raw);
  } catch {
    return null;
  }
}

export function buildFileSourceId(relpath: string): string {
  return `file:${normalizeRepoRelpath(relpath)}`;
}

export function buildSectionSourceId(relpath: string, headingPath: readonly string[] | string): string {
  const pathValue = normalizeRepoRelpath(relpath);
  const joined = typeof headingPath === 'string' ? headingPath : headingPath.join('/');
  return `section:${pathValue}#${parseHeadingFragment(joined).join('/')}`;
}

export function buildSymbolSourceId(relpath: string, symbolPath: string): string {
  return `symbol:${normalizeRepoRelpath(relpath)}#${parseSymbolFragment(symbolPath)}`;
}

export function sourceIdToString(parsed: ParsedSourceId): string {
  return parsed.raw;
}

function realpathWithMissingSuffix(candidate: string): string {
  let existing = candidate;
  const suffix: string[] = [];
  for (;;) {
    try {
      const real = realpathSync(existing);
      return suffix.length ? resolve(real, ...suffix.reverse()) : real;
    } catch {
      const parent = dirname(existing);
      if (parent === existing) throw new SourceUriError('Path cannot be resolved inside repository root');
      suffix.push(basename(existing));
      existing = parent;
    }
  }
}

/**
 * Resolve a validated repo-relative POSIX path inside repoRoot; throws on any
 * lexical or symlink escape. Missing files are allowed as long as every existing
 * ancestor still resolves inside the real repository root.
 */
export function resolveRepoPath(repoRoot: string, relpath: string): string {
  const normalized = normalizeRepoRelpath(relpath);
  const root = resolve(repoRoot);
  const candidate = resolve(root, ...normalized.split('/'));
  const rel = relative(root, candidate);
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) {
    throw new SourceUriError(`Path escapes repository root: ${relpath}`);
  }
  let realRoot: string;
  let realCandidate: string;
  try {
    realRoot = realpathSync(root);
    realCandidate = realpathWithMissingSuffix(candidate);
  } catch (error) {
    if (error instanceof SourceUriError) throw error;
    throw new SourceUriError(`Path cannot be resolved inside repository root: ${relpath}`);
  }
  const realRel = relative(realRoot, realCandidate);
  if (realRel === '' || realRel.startsWith('..') || isAbsolute(realRel)) {
    throw new SourceUriError(`Path escapes repository root through a symlink: ${relpath}`);
  }
  return candidate;
}

export function isIgnoredPath(relpath: string, ignore: readonly string[] = []): boolean {
  const normalized = relpath.replace(/\\/g, '/');
  const segments = normalized.split('/');
  if (segments.some((segment) => DEFAULT_IGNORED_SEGMENTS.has(segment))) return true;
  for (const entry of ignore) {
    const clean = entry.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    if (!clean) continue;
    if (normalized === clean || normalized.startsWith(`${clean}/`)) return true;
    if (!clean.includes('/') && segments.includes(clean)) return true;
  }
  return false;
}

export const sourceLevels: readonly SourceLevel[] = Object.freeze(['file', 'section', 'symbol']);

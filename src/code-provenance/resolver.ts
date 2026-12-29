import type { ParsedSourceId, ResolveContext, ResolvedSource, SourceResolver } from './types.js';
import { parseSourceId } from './sourceUri.js';
import { fileResolver } from './fileResolver.js';
import { markdownResolver } from './markdownResolver.js';
import { symbolResolver } from './symbolResolver.js';

export const defaultSourceResolvers: readonly SourceResolver[] = Object.freeze([
  fileResolver,
  markdownResolver,
  symbolResolver,
]);

export function resolveParsedSource(
  parsed: ParsedSourceId,
  context: ResolveContext,
  resolvers: readonly SourceResolver[] = defaultSourceResolvers,
): ResolvedSource | null {
  const resolver = resolvers.find((candidate) => candidate.supports(parsed));
  if (!resolver) return null;
  return resolver.resolve(parsed, context);
}

export function resolveSource(
  sourceId: string | ParsedSourceId,
  context: ResolveContext,
  resolvers: readonly SourceResolver[] = defaultSourceResolvers,
): ResolvedSource | null {
  const parsed = typeof sourceId === 'string' ? parseSourceId(sourceId) : sourceId;
  return resolveParsedSource(parsed, context, resolvers);
}

// Only the arms and admissibility check import the product. Labels live in contract.mjs.
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ROOT, hash, hashFile, key } from './contract.mjs';

const load = name => import(pathToFileURL(resolve(ROOT, 'dist-test', name + '.js')));
const { resolveSource } = await load('src/code-provenance/resolver');
const { builtinSymbolExtractor, BUILTIN_SYMBOL_NORMALIZATION_VERSION } = await load('src/code-provenance/symbolResolver');
const { tryParseSourceId } = await load('src/code-provenance/sourceUri');
const { suggestSourceDependencies } = await load('src/code-provenance/sourceSuggestions');
const { createCompilerAdvisor } = await load('examples/compiler-suggestions');
const { applyMemoryCommand, explainMemoryEligibility } = await load('src/core/memoryCore');
export const normalization = BUILTIN_SYMBOL_NORMALIZATION_VERSION;
export const arms = ['file', 'symbol', 'builtin', 'compiler', 'reference'];
const base = { scopeId: 'm6-release', now: '2026-12-30T00:00:00.000Z', claimId: 'fixed' };
const targets = [
  'src/core/memoryCore', 'src/core/lifecycle', 'src/core/provenance',
  ...['resolver', 'fileResolver', 'markdownResolver', 'sourceSuggestions', 'symbolResolver', 'sourceUri']
    .map(n => 'src/code-provenance/' + n),
  'examples/compiler-suggestions',
];

export function codeHashes() {
  const files = ['package-lock.json', ...targets.map(n => n + '.ts'), ...targets.map(n => 'dist-test/' + n + '.js'),
    'node_modules/typescript/lib/typescript.js'];
  return Object.fromEntries(files.map(p => [p, hashFile(resolve(ROOT, p))]));
}

// Check both boundaries, so an accidental match to an overload, a class member
// or a truncated body is not scored as detecting a stale claim.
export function resolver(repoRoot, path, text, parsed) {
  const descriptors = new Map(builtinSymbolExtractor.extractSymbols(path, text).map(d => [d.symbolPath, d]));
  const memo = new Map();
  function inspect(id) {
    const uri = tryParseSourceId(id);
    if (!uri || uri.relpath !== path) return { status: 'invalid-id' };
    const value = resolveSource(id, { repoRoot });
    if (uri.level === 'file') return value && value.content === text ? { status: 'present', value } : { status: 'unresolved-file' };
    if (uri.level !== 'symbol') return { status: 'invalid-id' };
    const decl = parsed.fns.get(uri.symbolPath);
    if (decl === null) return { status: 'ambiguous' };
    if (!decl) return value ? { status: 'different-kind' } : { status: 'absent', value: null };
    const desc = descriptors.get(uri.symbolPath);
    if (!value || !desc) return { status: 'unresolved-symbol' };
    if (desc.kind !== 'function' || decl.start !== desc.startIndex || decl.end !== desc.endIndex ||
        value.startLine !== decl.position.line || value.endLine !== decl.endLine) return { status: 'wrong-span' };
    return { status: 'present', value };
  }
  return id => {
    if (!memo.has(id)) memo.set(id, inspect(id));
    return memo.get(id);
  };
}

export function oldAdvisor(path, text) {
  const optional = createCompilerAdvisor();
  const cache = new Map();
  return unit => {
    const target = 'symbol:' + path + '#' + unit.caller;
    if (!cache.has(target)) {
      const result = { builtin: suggestSourceDependencies(target, text), compiler: optional(target, text) };
      cache.set(target, result);
    }
    const advice = cache.get(target);
    const ref = unit.helper == null ? [] : ['symbol:' + path + '#' + unit.helper];
    const append = ids => [...new Set([target, ...ids])];
    const sources = { file: ['file:' + path], symbol: [target],
      builtin: append(advice.builtin.suggestedSourceIds), compiler: append(advice.compiler.suggestedSourceIds),
      reference: append(ref) };
    const suggestions = {};
    for (const [name, item] of Object.entries(advice)) {
      suggestions[name] = { status: item.status, reason: item.reason ?? null, count: item.suggestedSourceIds.length,
        includesClaimHelper: ref.length ? item.suggestedSourceIds.includes(ref[0]) : null };
    }
    return { sources, suggestions };
  };
}

function grounded(id, statement, sources) {
  const state = {
    scopes: [{ id: base.scopeId, state: 'active' }], claims: [],
    sources: sources.map(src => ({
      scopeId: base.scopeId, id: src.sourceId, content: src.content, sourceDigest: src.digest,
      sourceVersion: 'old', visibility: 'active',
    })),
  };
  const original = applyMemoryCommand(state, {
    ...base, kind: 'propose_claim', statement, confirmationPolicy: 'grounded',
    sourceVersion: 'old', sourceDigest: null,
    sources: state.sources.map(({ id, sourceVersion, sourceDigest }) => ({ sourceId: id, sourceVersion, sourceDigest })),
  });
  assert.ok(explainMemoryEligibility(original, base).eligible, 'Original candidate was not eligible ' + id);
  return original;
}

export function prepareArms(unit, advise, old) {
  const { sources, suggestions } = advise(unit);
  const plan = { id: unit.id, suggestions, anchors: {} };
  const states = {};
  const statement = JSON.stringify({ caller: unit.caller, directCall: unit.helper, parameterShape: unit.expected });
  for (const arm of arms) {
    const stamps = sources[arm].map(id => {
      const src = old(id);
      return { key: key('anchor', unit.slot, id), status: src.status, digest: src.value?.digest ?? null };
    });
    plan.anchors[arm] = { count: stamps.length, stamp: hash(JSON.stringify(stamps)) };
    const invalid = stamps.find(item => item.status !== 'present');
    if (invalid) plan.excluded ??= 'old-' + invalid.status;
    else states[arm] = grounded(unit.id, statement, sources[arm].map(id => old(id).value));
  }
  return { plan, states };
}

function replay(original, next) {
  let updated = original;
  for (const prev of original.sources) {
    const current = next(prev.id).value;
    if (current?.digest === prev.sourceDigest) continue;
    updated = applyMemoryCommand(updated, {
      kind: 'upsert_source', scopeId: base.scopeId, now: base.now,
      source: { id: prev.id, content: current?.content ?? prev.content,
        sourceVersion: current ? 'next' : 'old', sourceDigest: current?.digest ?? prev.sourceDigest,
        invalidatedAt: current ? null : base.now },
    });
  }
  const outcome = explainMemoryEligibility(updated, base);
  assert.ok(outcome.blockers.every(b => ['source-invalidated', 'source-version-mismatch', 'source-digest-mismatch'].includes(b.code)));
  return outcome.eligible;
}

export function evaluate(states, next) {
  const allowed = {};
  for (const arm of arms) {
    for (const src of states[arm].sources) {
      const { status } = next(src.id);
      if (!['present', 'absent'].includes(status)) return { excluded: 'next-' + status };
    }
    allowed[arm] = replay(states[arm], next);
  }
  return { allowed };
}

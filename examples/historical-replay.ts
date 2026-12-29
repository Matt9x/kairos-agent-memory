import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { resolveSource } from '../src/code-provenance/resolver.js';
import { buildFileSourceId, resolveRepoPath, tryParseSourceId } from '../src/code-provenance/sourceUri.js';
import { suggestSourceDependencies } from '../src/code-provenance/sourceSuggestions.js';
import { BUILTIN_SYMBOL_NORMALIZATION_VERSION } from '../src/code-provenance/symbolResolver.js';
import { applyMemoryCommand, explainMemoryEligibility } from '../src/core/memoryCore.js';
import type { MemorySnapshot } from '../src/core/types.js';

type Input = { path: string; blob: string; sha256: string } | { path: string; excluded: 'upstream-404' };
type Revision = { tag: string; commit: string; license?: string; inputs: Input[] };
type Sample = { repo: string; license: string; versions: [Revision, Revision] };
type Functions = Map<string, ts.FunctionDeclaration | null>;
const base = { scopeId: 'replay', now: '2026-12-29T00:00:00.000Z', claimId: 'fixed' };
export interface HistoricalReplayOptions {
  cohort?: 'development' | 'holdout';
  suggest?: typeof suggestSourceDependencies;
}

// Syntax trees only. Do not import, transpile, execute, or type-check the supplied projects.
function declarations(path: string, text: string): Functions | null {
  const tree = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, false,
    path.endsWith('.js') ? ts.ScriptKind.JS : ts.ScriptKind.TS);
  const diagnostics = (tree as ts.SourceFile & { parseDiagnostics?: readonly unknown[] }).parseDiagnostics;
  if (!diagnostics || diagnostics.length) return null;
  const functions: Functions = new Map();
  for (const node of tree.statements) {
    if (!ts.isFunctionDeclaration(node) || !node.name) continue;
    const name = node.name.text;
    functions.set(name, functions.has(name) || !node.body ? null : node);
  }
  return functions;
}

function header(fn: ts.FunctionDeclaration) {
  const modifiers = ts.getModifiers(fn) ?? [];
  return [
    fn.parameters.length,
    modifiers.some(m => m.kind === ts.SyntaxKind.ExportKeyword),
    modifiers.some(m => m.kind === ts.SyntaxKind.DefaultKeyword),
  ].join('/');
}

// This reference includes only syntactic calls. Lexical shadowing, aliasing
// and the effects of dynamic dispatch are deliberately outside the label.
function syntacticCalls(fn: ts.FunctionDeclaration, functions: Functions, path: string) {
  const calls = new Set<string>();
  function visit(node: ts.Node) {
    if (ts.isFunctionLike(node)) return;
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
      const name = node.expression.text;
      if (name !== fn.name?.text && functions.get(name)) calls.add('symbol:' + path + '#' + name);
    }
    ts.forEachChild(node, visit);
  }
  visit(fn.body!);
  return calls;
}

function resolvePair(id: string, oldRoot: string, newRoot: string) {
  return { old: resolveSource(id, { repoRoot: oldRoot }), next: resolveSource(id, { repoRoot: newRoot }) };
}

// Mirror the tracked-source rule: a stable digest preserves the version,
// a changed digest bumps it, a missing target invalidates the old source.
function allowed(pairs: ReturnType<typeof resolvePair>[]) {
  const state: MemorySnapshot = {
    scopes: [{ id: base.scopeId, state: 'active' }],
    claims: [],
    sources: pairs.map(({ old }) => ({
      scopeId: base.scopeId, id: old!.sourceId, visibility: 'active',
      content: old!.content, sourceVersion: 'old', sourceDigest: old!.digest,
    })),
  };
  const original = applyMemoryCommand(state, {
    ...base, kind: 'propose_claim', confirmationPolicy: 'grounded',
    statement: 'This declaration retains its name, parameter count and export modifiers.',
    sourceVersion: 'old', sourceDigest: null,
    sources: state.sources.map(({ id, sourceVersion, sourceDigest }) => ({ sourceId: id, sourceVersion, sourceDigest })),
  });
  assert.ok(explainMemoryEligibility(original, base).eligible);
  let updated = original;
  for (const { old, next } of pairs) {
    if (next?.digest === old!.digest) continue;
    updated = applyMemoryCommand(updated, {
      kind: 'upsert_source', scopeId: base.scopeId, now: base.now,
      source: {
        id: old!.sourceId, content: next?.content ?? old!.content,
        sourceVersion: next ? 'new' : 'old', sourceDigest: next?.digest ?? old!.digest,
        invalidatedAt: next ? null : base.now,
      },
    });
  }
  const result = explainMemoryEligibility(updated, base);
  assert.ok(result.blockers.every(b => ['source-invalidated', 'source-version-mismatch', 'source-digest-mismatch'].includes(b.code)));
  return result.eligible;
}

function counters() {
  return {
    excludedOldNames: 0, cohort: 0, unbound: 0, unknownNew: 0, unresolvedCurrent: 0,
    stillTrue: 0, flipped: 0, suggested: 0, none: 0, abstained: 0,
    abstentions: {} as Record<string, number>,
    referenceEdges: 0, proposedEdges: 0, sharedEdges: 0,
    file: { stalePass: 0, extraReview: 0 },
    symbol: { stalePass: 0, extraReview: 0 },
    accepted: { stalePass: 0, extraReview: 0 },
  };
}

export function compareHistoricalFiles(
  oldRoot: string, newRoot: string, path: string, suggest = suggestSourceDependencies,
) {
  const file = resolvePair(buildFileSourceId(path), oldRoot, newRoot);
  if (!file.old || !file.next) return { excluded: 'missing-file' } as const;
  const old = declarations(path, file.old.content);
  const next = declarations(path, file.next.content);
  if (!old || !next) return { excluded: 'syntax-diagnostics' } as const;
  const counts = counters();
  const cache = new Map<string, ReturnType<typeof resolvePair>>();
  const pair = (id: string) => {
    if (!cache.has(id)) cache.set(id, resolvePair(id, oldRoot, newRoot));
    return cache.get(id)!;
  };
  for (const [name, fn] of old) {
    if (!fn) { counts.excludedOldNames++; continue; }
    counts.cohort++;
    const target = 'symbol:' + path + '#' + name;
    const edges = syntacticCalls(fn, old, path);
    const advice = suggest(target, file.old.content);
    const proposed = [...new Set(advice.suggestedSourceIds)];
    counts[advice.status]++;
    if (advice.status === 'abstained') {
      counts.abstentions[advice.reason] = (counts.abstentions[advice.reason] ?? 0) + 1;
    }
    counts.referenceEdges += edges.size;
    counts.proposedEdges += proposed.length;
    counts.sharedEdges += proposed.filter(id => edges.has(id)).length;

    // Keep all three arms on the same denominator, including when the
    // suggestion model abstains and the accepted arm uses only the target.
    const ids = [target, ...proposed];
    if (ids.some(id => !tryParseSourceId(id) || !pair(id).old)) { counts.unbound++; continue; }
    const names = ids.map(id => tryParseSourceId(id)!.symbolPath!);
    if (names.some(n => next.get(n) === null)) { counts.unknownNew++; continue; }
    if (ids.some((id, i) => next.has(names[i]!) && !pair(id).next)) { counts.unresolvedCurrent++; continue; }
    const current = next.get(name);
    const stillTrue = !!current && header(current) === header(fn);
    counts[stillTrue ? 'stillTrue' : 'flipped']++;
    const single = allowed([pair(target)]);
    const outcomes = {
      file: allowed([file]),
      symbol: single,
      accepted: proposed.length ? allowed(ids.map(pair)) : single,
    };
    for (const arm of ['file', 'symbol', 'accepted'] as const) {
      if (!stillTrue && outcomes[arm]) counts[arm].stalePass++;
      if (stillTrue && !outcomes[arm]) counts[arm].extraReview++;
    }
  }
  return { counts };
}

const ratio = (n: number, d: number) => ({ numerator: n, denominator: d, rate: d ? n / d : null });

export function summarizeHistorical(rows: ReturnType<typeof counters>[]) {
  const totals = counters();
  for (const row of rows) {
    for (const key of Object.keys(row) as (keyof typeof row)[]) {
      if (key === 'file' || key === 'symbol' || key === 'accepted') {
        totals[key].stalePass += row[key].stalePass;
        totals[key].extraReview += row[key].extraReview;
      } else if (key === 'abstentions') {
        for (const [reason, n] of Object.entries(row[key])) {
          totals.abstentions[reason] = (totals.abstentions[reason] ?? 0) + n;
        }
      } else totals[key] += row[key];
    }
  }
  const { cohort, stillTrue, flipped, excludedOldNames, unbound, unknownNew, unresolvedCurrent,
    suggested, abstained, none, referenceEdges, proposedEdges, sharedEdges } = totals;
  assert.equal(stillTrue + flipped + unbound + unknownNew + unresolvedCurrent, cohort);
  assert.equal(suggested + abstained + none, cohort);
  const outcomes = (arm: typeof totals.file) => ({
    stalePass: ratio(arm.stalePass, flipped), extraReview: ratio(arm.extraReview, stillTrue),
  });
  return {
    excludedOldNames, cohort, paired: ratio(stillTrue + flipped, cohort), unbound, unknownNew, unresolvedCurrent,
    stillTrue, flipped, file: outcomes(totals.file), symbol: outcomes(totals.symbol), accepted: outcomes(totals.accepted),
    suggestions: {
      suggested, abstained, none, abstentions: totals.abstentions, matchedProposals: ratio(sharedEdges, proposedEdges),
      coveredSyntacticEdges: ratio(sharedEdges, referenceEdges),
    },
  };
}

export function verifiedFile(root: string, path: string, sha256: string) {
  const bytes = readFileSync(resolveRepoPath(root, path));
  if (createHash('sha256').update(bytes).digest('hex') !== sha256) throw new Error('Input hash mismatch');
  return bytes;
}

export function runHistoricalReplay(root: string, options: HistoricalReplayOptions = {}) {
  const cohort = options.cohort ?? 'development';
  if (cohort !== 'development' && cohort !== 'holdout') throw new Error('Unknown replay cohort');
  const filename = cohort === 'holdout' ? 'historical-replay.holdout.json' : 'historical-replay.manifest.json';
  const manifest = new URL('../../examples/' + filename, import.meta.url);
  const samples: Sample[] = JSON.parse(readFileSync(manifest, 'utf8'));
  const totals: ReturnType<typeof counters>[] = [];
  const rows = [];
  for (const { repo, versions, license } of samples) {
    for (const { commit, inputs, license: override } of versions) {
      const permission = inputs.find(file => file.path === (override ?? license));
      assert.ok(permission && 'sha256' in permission, 'Missing pinned license');
      for (const input of inputs) {
        if ('excluded' in input) continue;
        const bytes = verifiedFile(root, commit + '/' + input.path, input.sha256);
        if (input === permission) {
          const notice = bytes.toString('utf8').replace(/\s+/g, ' ');
          // Some upstream MIT notices have no heading. The exact pinned bytes
          // are authoritative, the markers only catch a misplaced manifest path.
          if (!/permission is hereby granted/i.test(notice) || !/without warranty/i.test(notice)) {
            throw new Error('Unexpected license');
          }
        }
      }
    }
    const [old, next] = versions;
    for (const input of old.inputs) {
      const path = input.path;
      if (path === (old.license ?? license)) continue;
      const current = next.inputs.find(v => v.path === path);
      assert.ok(current, 'Cohort path missing from manifest');
      const result = 'excluded' in input || 'excluded' in current
        ? { excluded: 'upstream-404' }
        : compareHistoricalFiles(resolveRepoPath(root, old.commit), resolveRepoPath(root, next.commit), path, options.suggest);
      rows.push({ repo, path, from: old.commit, to: next.commit, ...result });
      if ('counts' in result && result.counts) totals.push(result.counts);
    }
  }
  return {
    schema: 'historical-replay-v1', evidence: 'structural-only', cohort, typescript: ts.version,
    suggestionMode: options.suggest ? 'injected' : 'builtin',
    normalization: BUILTIN_SYMBOL_NORMALIZATION_VERSION, filePairs: ratio(totals.length, rows.length),
    summary: summarizeHistorical(totals), rows,
  };
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length < 3 || process.argv.length > 4) throw new Error('Expected input directory');
    const cohort = process.argv[3] ?? 'development';
    if (cohort !== 'development' && cohort !== 'holdout') throw new Error('Expected cohort');
    console.log(JSON.stringify(runHistoricalReplay(process.argv[2]!, { cohort }), null, 2));
  } catch {
    console.error('Historical replay failed. Verify the frozen manifest, input directory and file hashes.');
    process.exitCode = 1;
  }
}

import assert from 'node:assert/strict';
import { mkdtempSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import ts from 'typescript';
import { sha256Hex } from '../src/code-provenance/fileResolver.js';
import {
  BUILTIN_JS_CALLABLE_BOUNDARY_VERSION, BUILTIN_SYMBOL_NORMALIZATION_VERSION, builtinSymbolExtractor, normalizeJsCode,
} from '../src/code-provenance/symbolResolver.js';
import { WorkspaceMemoryService } from '../src/workspace/memoryService.js';

function slice(text: string, key = 'select') {
  const d = builtinSymbolExtractor.extractSymbols('demo.ts', text).find(item => item.symbolPath === key);
  return d && text.slice(d.startIndex, d.endIndex);
}

const prefix = 'export function select(input = {}): {} {\n  const memo = {}';
const body = (n: number) => prefix + ';\n  return { score: ' + n + ' };\n}';
const neighbor = 'function beside() { return 7; }';

test('an object return annotation must not truncate a function at its first initializer', () => {
  const original = body(1);
  assert.equal(slice(original), original);
  assert.notEqual(normalizeJsCode(slice(original)!), normalizeJsCode(slice(body(2))!));
  assert.equal(slice(original + '\n' + neighbor, 'beside'), neighbor);
  assert.equal(slice('function select(): {} { return 1; }'), 'function select(): {} { return 1; }');
});

test('match compiler spans across parameter defaults, generic function types, and nested return shapes', () => {
  for (const signature of [
    '(input = {})',
    '({ nested: { value = 0 } = {} } = {}): { value: number }',
    '<T extends () => string>(input: T, opts = {}): { run: T }',
    '<T extends { run(): { n: number } }>(input: T, opts = {}): T',
    '<U extends Map<string, { n: number }>>(input: U): Promise<{ values: U[] }>',
    '(fn = () => ({ a: {} })): { run: { count: number } } | null',
    '(fn: (a: {}) => {}): ReadonlyArray<{ item: {} }> & { total: number }',
    '(a = [{}]): { [K in "top" | "bottom"]?: number }',
    '(): () => { value: number }',
    '(): ({ value: number } | null)[]',
    '(): { value: string }[]',
    '<T>(sample: T): T extends {} ? { sample: T } : null',
  ]) {
    const source = 'export function select' + signature + ' {\r\n  if (true) { return {}; }\r\n  return { tail: 1 };\r\n}';
    const text = source + '\r\n' + neighbor;
    const tree = ts.createSourceFile('demo.ts', text, ts.ScriptTarget.Latest, false);
    const fn = tree.statements[0]!;
    assert.ok(ts.isFunctionDeclaration(fn) && fn.body);
    const actual = builtinSymbolExtractor.extractSymbols('demo.ts', text).find(s => s.symbolPath === 'select');
    assert.ok(actual, signature);
    assert.deepEqual([actual.startIndex, actual.endIndex, actual.endLine],
      [fn.getStart(tree), fn.end, tree.getLineAndCharacterOfPosition(fn.end - 1).line + 1], signature);
    assert.equal(slice(text), source);
    assert.equal(slice(text, 'beside'), neighbor);
  }
});

test('methods and plain JS do not consume the next member or a subsequent standalone block', () => {
  const method = 'select<T extends () => void>(call: T, meta = {}): Promise<{ done: boolean }> { return call(); }';
  const second = 'beside() { return 7; }';
  const source = 'class Menus { ' + method + ' ' + second + ' }';
  assert.equal(slice(source, 'Menus.select'), method);
  assert.equal(slice(source, 'Menus.beside'), second);
  const typedClass = 'class Menus<T extends { config: {} }> extends createBase({ defaults: {} }) { ' + method + ' }';
  assert.equal(slice(typedClass, 'Menus'), typedClass);
  assert.equal(slice(typedClass, 'Menus.select'), method);
  const plain = 'function select(opts = { nested: {} }) { return 4; }';
  assert.equal(slice(plain + '\n{ const next = {}; }'), plain);
  assert.equal(slice(plain + '\n{ let value = 1; }'), plain);
});

test('unbalanced or crossing groups cannot supply a parameter or body boundary', () => {
  for (const source of [
    'function select(data = {): {} { return 1; }',
    'function select(data = [1, 2): {} { return 1; }',
    'function select(data = { bad: [1, 2 }]): {} { return 1; }',
    'function select(data = {}): {} { const object = [; return 1; }',
  ]) assert.equal(slice(source), undefined, source);
});

test('incomplete annotations, signature-only declarations and conflicting definitions cannot supply a body', () => {
  for (const source of [
    'function select(): {};',
    'declare function select(): { key: number };',
    'function select(): { key: number }\n' + neighbor,
    'function select(arg = {}): { key: number } { const result = {};',
    'function select<T extends () => number(input = {}) { return 1; }',
    'function select(): Promise<{ key: number } { return 1; }',
    'function select(): number; function select() { return 2; }',
    'function select(): {}; function select() { return {}; }',
    'function select() { return 1; } function select() { return 2; }',
  ]) assert.equal(slice(source), undefined, source);
  assert.equal(slice('class Menus { select(): {}; select() { return {}; } }', 'Menus.select'), undefined);
});

test('boundary correction preserves normalization, sibling slices and the Python policy', () => {
  assert.equal(BUILTIN_JS_CALLABLE_BOUNDARY_VERSION, 'kairos-js-callable-v5');
  assert.equal(BUILTIN_SYMBOL_NORMALIZATION_VERSION, 'kairos-lexical-v2');
  assert.equal(normalizeJsCode('function stable() { sink(); }'), 'function stable ( ) { sink ( ) ; }');
  assert.equal(slice(neighbor, 'beside'), neighbor);
  const py = 'def select(input={}):\n    return {"value": 3}\n';
  const desc = builtinSymbolExtractor.extractSymbols('demo.py', py);
  assert.equal(desc.length, 1);
  assert.equal(py.slice(desc[0]!.startIndex, desc[0]!.endIndex), py);
  assert.equal(builtinSymbolExtractor.normalizeSymbol(py, 'demo.py'), py.trimEnd());
});

test('a stored partial slice needs explicit review; rollback cannot silently confirm the new evidence', async () => {
  const root = mkdtempSync(join(tmpdir(), 'kairos-body-boundary-'));
  const file = join(root, 'demo.ts');
  const now = '2026-01-01T00:00:00.000Z';
  const service = new WorkspaceMemoryService({ repoRoot: root, dbPath: ':memory:', requireReview: true, now: () => now });
  const { store, adapter, scopeId } = service;
  const id = 'symbol:demo.ts#select';
  const content = normalizeJsCode(prefix);
  const legacy = { id, content, sourceDigest: sha256Hex(content), sourceVersion: 'legacy-partial', invalidatedAt: null };
  const ref = { sourceId: id, sourceVersion: legacy.sourceVersion, sourceDigest: legacy.sourceDigest };
  const proposal = { claimId: 'selection', statement: 'Selected score is 1' };
  const search = () => store.searchMemory({ scopeId, now, query: 'score' });
  try {
    writeFileSync(file, body(1) + '\n' + neighbor);
    store.applySourceSync(scopeId, [legacy], [], now);
    await adapter.execute({ ...proposal, kind: 'propose_claim', commandId: 'seed', scopeId, now,
      sourceVersion: ref.sourceVersion, sourceDigest: ref.sourceDigest, sources: [ref], confirmationPolicy: 'grounded' });
    assert.equal(search().hits.length, 1);
    assert.deepEqual(service.syncer.sync({ now }).driftedClaimIds, [proposal.claimId]);
    assert.equal(service.syncer.sync({ now }).updatedSources, 0);
    assert.equal(search().hits.length, 0);
    assert.deepEqual(service.inspect(proposal.claimId).claim?.sources, [ref]);
    await assert.rejects(service.reconcile({ mode: 'refresh', ...proposal }), { code: 'REVIEW_REQUIRED' });
    const review = await service.reconcile({ mode: 'review', ...proposal });
    writeFileSync(file, body(2));
    await assert.rejects(service.reconcile({ mode: 'refresh', ...proposal, reviewId: review.reviewId }), { code: 'REVIEW_CHANGED' });
    assert.equal(store.readClaimReviews(scopeId, proposal.claimId).length, 0);
    const replacement = { ...proposal, statement: 'Selected score is 2' };
    const fresh = await service.reconcile({ mode: 'review', ...replacement });
    const confirmed = await service.reconcile({ mode: 'refresh', ...replacement, reviewId: fresh.reviewId });
    assert.equal(confirmed.eligible, true);
    const revision = service.inspect(proposal.claimId, { history: true });
    assert.deepEqual(revision.reviews?.[0]?.before.sources, [ref]);
    assert.equal(revision.claim?.sources[0]?.sourceDigest, sha256Hex(normalizeJsCode(body(2))));
    // Re-observe the older behavior, then rehearse a legacy reader's saved
    // projection. Neither is evidence for the newly reviewed statement.
    writeFileSync(file, body(1));
    assert.deepEqual(service.syncer.sync({ now }).driftedClaimIds, [proposal.claimId]);
    assert.equal(search().hits.length, 0);
    store.applySourceSync(scopeId, [legacy], [], now);
    assert.equal(search().hits.length, 0);
    assert.deepEqual(service.inspect(proposal.claimId).claim?.sources, revision.claim?.sources);
    assert.equal(store.readClaimReviews(scopeId, proposal.claimId).length, 1);
  } finally {
    service.close();
    unlinkSync(file);
    rmdirSync(root);
  }
});

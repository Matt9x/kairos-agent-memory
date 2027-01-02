import assert from 'node:assert/strict';
import { mkdtempSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import ts from 'typescript';
import { sha256Hex } from '../src/code-provenance/fileResolver.js';
import { builtinSymbolExtractor, normalizeJsCode } from '../src/code-provenance/symbolResolver.js';
import { WorkspaceMemoryService } from '../src/workspace/memoryService.js';

function anchor(source: string, name: string) {
  const desc = builtinSymbolExtractor.extractSymbols('fixture.ts', source).find(d => d.symbolPath === name);
  return desc && source.slice(desc.startIndex, desc.endIndex);
}

test('accessor introducers never identify a method or add an implicit property source', () => {
  for (const member of [
    'get count() { return 1; }',
    'set count(v: number) { this.total = v; }',
    'static get /* note */ count(): number { return 1; }',
    'protected set count(v: number) { this.total = v; }',
    'get [key]() { return 0; }',
    'get "count"() { return 0; }',
    'get 2() { return 0; }',
    'get #count() { return 0; }',
  ]) {
    const source = 'class Table { ' + member + ' size() { return 8; } }';
    for (const key of ['Table.get', 'Table.set', 'Table.count']) assert.equal(anchor(source, key), undefined, member);
    assert.equal(anchor(source, 'Table'), source);
    assert.equal(anchor(source, 'Table.size'), 'size() { return 8; }');
  }
});

test('ordinary get and set methods, generics and arrow fields retain existing anchors', () => {
  for (const method of ['get() { return 1; }', 'set(x: number) { return x; }',
    'get<T>(x: T) { return x; }', 'static set<T>(x: T) { return x; }',
    'get = () => 4;', 'set = (x: number) => x;', '"get"() { return 1; }']) {
    const source = 'class Table { ' + method + ' }';
    assert.equal(anchor(source, method.includes('get') ? 'Table.get' : 'Table.set'), method);
  }
  // Never silently transfer a previously ambiguous keyword URI to another member.
  for (const source of [
    'class Table { get count() { return 1; } get() { return 4; } }',
    'class Table { set(x: number) {} set count(v: number) {} }',
  ]) assert.equal(anchor(source, source.includes(' get') ? 'Table.get' : 'Table.set'), undefined);
});

test('a suspected second statement suppresses the variable instead of binding the prefix or tail', () => {
  for (const eol of ['\n', '\r\n', '\r', '\u2028', '\u2029', '/*\n*/']) {
    for (const [source, next] of [
      ['const walk = () => 1', 'paint();'],
      ['let walk = function () { return 7; }', 'walk.color = 2;'],
      ['var walk = once(() => 3)', 'use(walk);'],
      ['const walk = { show() { return 1; } }', 'paint(() => 3);'],
      ['let walk = 1', 'paint(() => 3);'],
      ['const walk = () => total', 'more();'],
      ['const walk = () => total', '++ticks;'],
      ['const walk = () => "ok"', 'console.log(walk);'],
    ]) {
      const file = source + eol + next + '\nfunction beside() { return 5; }';
      assert.equal(anchor(file, 'walk'), undefined, source);
      assert.equal(anchor(file, 'beside'), 'function beside() { return 5; }');
    }
  }
});

test('accepted multi-line initializers include every token in the compiler declaration', () => {
  for (const source of [
    'const walk = () => 1;\npaint();',
    'const walk = () => 1\nfunction beside() { return 4; }',
    'const walk = () => data\n  .filter(x => x)\n  .map(x => x + 2);',
    'const walk = () => read\n(1, 2);',
    'const walk = () => data\n[0];',
    'const walk = (n: number) => n\n + 2;',
    'const walk = () => a\n ? b\n : c;',
    'const walk = () => data\n instanceof Map;',
    'const walk = () => 1\n in table;',
    'const walk = () => typeof\n value;',
    'const walk = () => new\n Table();',
    'const walk = async () => await\n getValue();',
    'const walk = function\n named()\n{ const offset = 1;\n return offset; };',
    'const walk = () => (value as\n number);',
    'const walk = (n = {}) => ({ value: n,\n note: "ok" });',
  ]) {
    const tree = ts.createSourceFile('fixture.ts', source, ts.ScriptTarget.Latest, false);
    assert.equal((tree as ts.SourceFile & { parseDiagnostics: readonly unknown[] }).parseDiagnostics.length, 0, source);
    const first = tree.statements[0]!;
    assert.ok(ts.isVariableStatement(first));
    assert.equal(anchor(source, 'walk'), source.slice(first.getStart(tree), first.end), source);
  }
});

test('a declaration keyword continuing an expression cannot truncate the initializer or escape its scope', () => {
  for (const expression of [
    'const walk = () => 1 as\n const;',
    'const walk = () => typeof\n function nested() {};',
    'const walk = () => new\n class Hidden { value = 1 };',
    'const walk = () => void\n async function nested() {};',
  ]) {
    const source = expression + '\nfunction beside() { return 5; }';
    const tree = ts.createSourceFile('fixture.ts', source, ts.ScriptTarget.Latest, false);
    assert.equal((tree as ts.SourceFile & { parseDiagnostics: readonly unknown[] }).parseDiagnostics.length, 0);
    assert.equal(tree.statements.length, 2);
    assert.deepEqual(builtinSymbolExtractor.listSymbols('fixture.ts', source), ['beside']);
  }
});

test('sync invalidates both legacy mistakes, keeps the neighbor and rejects silent renewal', async () => {
  const root = mkdtempSync(join(tmpdir(), 'kairos-declaration-guard-'));
  const file = join(root, 'demo.ts');
  const now = '2026-01-01T00:00:00.000Z';
  const s = new WorkspaceMemoryService({ repoRoot: root, dbPath: ':memory:', requireReview: true, now: () => now });
  const old = [
    { key: 'Table.get', text: 'get count() { return 1; }' },
    { key: 'walk', text: 'const walk = () => 1\npaint();' },
    { key: 'beside', text: 'function beside() { return 5; }' },
  ];
  const snapshot = old.map(item => {
    const content = normalizeJsCode(item.text);
    return { id: 'symbol:demo.ts#' + item.key, content, sourceVersion: 'legacy', sourceDigest: sha256Hex(content),
      invalidatedAt: null };
  });
  try {
    writeFileSync(file, 'class Table { ' + old[0]!.text + ' }\n' + old[1]!.text + '\n' + old[2]!.text);
    s.store.applySourceSync(s.scopeId, snapshot, [], now);
    for (const [index, source] of snapshot.entries()) {
      const ref = { sourceId: source.id, sourceVersion: source.sourceVersion, sourceDigest: source.sourceDigest };
      await s.adapter.execute({ kind: 'propose_claim', scopeId: s.scopeId, commandId: 'seed-' + index,
        claimId: 'entry-' + index, statement: 'Previously recorded behavior ' + index,
        sourceVersion: ref.sourceVersion, sourceDigest: ref.sourceDigest, sources: [ref], confirmationPolicy: 'grounded', now });
    }
    const original = s.store.readLocalSnapshot(s.scopeId).claims;
    const search = () => s.store.searchMemory({ scopeId: s.scopeId, query: 'recorded', now });
    assert.equal(search().hits.length, 3);
    const sync = s.syncer.sync({ now });
    assert.deepEqual(sync.driftedClaimIds, ['entry-0', 'entry-1']);
    assert.equal(sync.removedSources, 2);
    assert.deepEqual(search().hits.map(hit => hit.claimId), ['entry-2']);
    assert.equal(s.syncer.sync({ now }).removedSources, 0);
    assert.deepEqual(s.store.readLocalSnapshot(s.scopeId).claims, original);
    writeFileSync(file, 'class Table { get() { return 1; } }\nconst walk = () => 1;\npaint();\n' + old[2]!.text);
    s.syncer.sync({ now });
    assert.deepEqual(search().hits.map(hit => hit.claimId), ['entry-2']);
    assert.deepEqual(s.store.readLocalSnapshot(s.scopeId).claims, original);
    const proposal = { claimId: 'entry-1', statement: 'Updated recorded behavior' };
    await assert.rejects(s.reconcile({ mode: 'refresh', ...proposal }), { code: 'REVIEW_REQUIRED' });
    const review = await s.reconcile({ mode: 'review', ...proposal });
    assert.equal((await s.reconcile({ mode: 'refresh', ...proposal, reviewId: review.reviewId })).eligible, true);
    writeFileSync(file, 'class Table { ' + old[0]!.text + ' }\n' + old[1]!.text + '\n' + old[2]!.text);
    // Both newly recognizable sources disappear again on source rollback.
    assert.deepEqual(s.syncer.sync({ now }).driftedClaimIds, ['entry-0', 'entry-1']);
    assert.deepEqual(search().hits.map(hit => hit.claimId), ['entry-2']);
    assert.equal(s.store.readClaimReviews(s.scopeId, 'entry-1').length, 1);
  } finally {
    s.close();
    unlinkSync(file);
    rmdirSync(root);
  }
});

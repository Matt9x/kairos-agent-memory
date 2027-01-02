import assert from 'node:assert/strict';
import { mkdtempSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import ts from 'typescript';
import { builtinSymbolExtractor } from '../src/code-provenance/symbolResolver.js';
import { WorkspaceMemoryService } from '../src/workspace/memoryService.js';

function slices(text: string) {
  const tree = ts.createSourceFile('policy.ts', text, ts.ScriptTarget.Latest, true);
  assert.equal((tree as ts.SourceFile & { parseDiagnostics: readonly unknown[] }).parseDiagnostics.length, 0, text);
  return new Map(builtinSymbolExtractor.extractSymbols('policy.ts', text)
    .map(s => [s.symbolPath, text.slice(s.startIndex, s.endIndex)]));
}

const original = 'var quota = () => 3;';
const neighbor = 'function beside() { return 7; }';
const method = 'quota() { return 3; }';
const neighborMethod = 'beside() { return 7; }';

test('a missing first initializer cannot hide later declarators or borrow an arrow', () => {
  for (const statement of [
    'var spare, quota = () => 5;',
    'var spare, unused, quota = other;',
    'var spare: number, quota: () => number = () => 5;',
    'var spare: Map<string, number>, quota = other;',
    'var spare,\n quota = function () { return 5; };',
  ]) {
    for (const first of [original, 'function quota() { return 3; }']) {
      const found = slices([first, statement, neighbor].join('\n'));
      assert.equal(found.get('quota'), undefined, statement);
      assert.equal(found.get('spare'), undefined, statement);
      assert.equal(found.get('beside'), neighbor, statement);
    }
  }
});

test('binding patterns invalidate the bound names only, including aliases and defaults', () => {
  for (const declaration of [
    'var { quota } = options;',
    'var { limit: quota } = options;',
    'var { nested: { limit: quota = other } } = options;',
    'var [{ limit: quota } = {}] = options;',
    'var { [key]: [ , quota ] } = options;',
    'var [ , ...quota ] = options;',
    'var { limit, ...quota } = options;',
    'var spare = 1, { limit: quota } = options;',
    'var [spare] = list, quota = other;',
    'var {a = [1,2], b = {x: true}, quota} = options;',
    'var {quota}: Options = options;',
  ]) {
    for (const sequence of [[original, declaration], [declaration, original]]) {
      const found = slices([...sequence, neighbor].join('\n'));
      assert.equal(found.get('quota'), undefined, declaration);
      assert.equal(found.get('beside'), neighbor, declaration);
    }
  }
  for (const declaration of [
    'var {quota: local} = options;',
    'var {x: [y = quota()]} = options;',
    'var {[quota()]: alias = quota} = options;',
    'var [, local = {quota}] = options;',
    'var {x}: {quota: number, x: string} = options;',
    'var {x} = options, local = quota();',
    'var spare: Pair<typeof quota, number>;',
    'var {f = <T, quota = string>(v:T) => v} = options;',
    'var {f = build<T, quota>()} = options;',
    'var {f = build<T, quota, U>()} = options;',
  ]) {
    const found = slices([original, declaration, neighbor].join('\n'));
    assert.equal(found.get('quota'), original, declaration);
    assert.equal(found.get('beside'), neighbor, declaration);
  }
});

test('semicolon-free fields are declarations even immediately before a closing brace', () => {
  for (const field of ['quota', '"quota"', 'quota?', 'quota!: number', 'quota: number', 'static quota',
    'quota: {value: number}', 'quota: {fn: () => number} = {fn: () => 5}', '["quota"] = other',
    'get ["quota"]() { return 5; }']) {
    const found = slices('class A { ' + method + '\n' + field + '\n}\n' + neighbor);
    assert.equal(found.get('A.quota'), undefined, field);
    assert.equal(found.get('beside'), neighbor);
  }
});

test('a bare or annotated field cannot absorb the following method or arrow under its own name', () => {
  for (const field of [
    'spare', 'private spare?', 'spare!: number', 'spare: number[]', 'spare: Pair<X, Y>',
    'spare: readonly\n Thing[]', 'async', 'readonly', '#spare', 'spare: {name:string}',
  ]) {
    for (const next of [method, 'quota = () => 3;', '*quota() { yield 3; }']) {
      for (const sep of ['\n', '\r\n', '\u2028', '\u2029', '/*\n*/']) {
        const source = 'class A { ' + field + sep + next + ' ' + neighborMethod + ' }';
        const found = slices(source);
        assert.equal(found.get('A.spare'), undefined, source);
        assert.equal(found.get('A.quota'), next, source);
        assert.equal(found.get('A.beside'), neighborMethod, source);
      }
    }
  }
});

test('private names never redirect a public anchor, and a key inside an object is not a member', () => {
  for (const property of ['#quota() { return 3; }', '#quota = () => 3;',
    'spare\n[key]() {return 3;}', 'spare: number\n["quota"]() {return 3;}',
    'spare: {quota: () => number} = {quota() {return 3;}};']) {
    const found = slices('class A { ' + property + ' ' + neighborMethod + ' }');
    assert.equal(found.get('A.quota'), undefined, property);
    assert.equal(found.get('A.spare'), undefined, property);
    assert.equal(found.get('A.beside'), neighborMethod, property);
  }
});

test('a loop binding may replace a previous callable without an equals sign', () => {
  for (const header of ['var quota of values', 'var quota in values', 'var {value:quota} of values']) {
    const found = slices([original, 'for (' + header + ') {}', neighbor].join('\n'));
    assert.equal(found.get('quota'), undefined, header);
    assert.equal(found.get('beside'), neighbor, header);
  }
  const local = slices([original, 'for (const quota of values) {}', neighbor].join('\n'));
  assert.equal(local.get('quota'), original);
});

test('ordinary control blocks share var bindings but local declarations do not', () => {
  for (const code of [
    'if (active) { var quota = () => 5; }',
    'if (active) { { var spare, quota = () => 5 } }',
    '{ var {quota} = options; }',
    'for (const x of xs) { var {value: quota} = x; }',
    'try { noop(); } catch { var quota = fallback; }',
    'var {f = a < b, quota = c > (d)} = options;',
  ]) {
    const found = slices([original, code, neighbor].join('\n'));
    assert.equal(found.get('quota'), undefined, code);
    assert.equal(found.get('spare'), undefined, code);
    assert.equal(found.get('beside'), neighbor, code);
  }
  for (const code of [
    'if (active) { const quota = () => 5; }',
    'if (active) { function local(){ var quota = () => 5; } }',
    '(function () { var quota = () => 5; })();',
    'if (active) { var local = () => 5; }',
    'for (let quota = 0; quota < 1; quota++) {}',
  ]) {
    const found = slices([original, code, neighbor].join('\n'));
    assert.equal(found.get('quota'), original, code);
    assert.equal(found.get('local'), undefined, code);
    assert.equal(found.get('beside'), neighbor, code);
  }
});

test('a semicolon-free initializer leaves control statements visible to the binding scan', () => {
  for (const statement of [
    '{ var quota = () => 5; }',
    'if (active) { var quota = () => 5; }',
    'while (active) { var spare, quota = other; break; }',
    'for (var quota of values) {}',
    'switch (active) { case true: var {quota} = options; }',
    'do { var quota = other; } while (false);',
    'try { noop(); } catch { var quota = fallback; }',
  ]) {
    for (const gap of ['\n', '\r', '\r\n', '\u2028', '\u2029', '/*\n*/']) {
      const found = slices([original, 'const active = true' + gap + statement, neighbor].join('\n'));
      assert.equal(found.has('quota'), false, statement);
      assert.equal(found.has('active'), false, statement);
      assert.equal(found.get('beside'), neighbor);
    }
  }
  for (const statement of [
    '{ const quota = other; }',
    'if (active) { let quota = other; }',
    'if (active) { function local() { var quota = other; } }',
    'for (const quota of values) {}',
  ]) {
    const found = slices([original, 'const active = true', statement, neighbor].join('\n'));
    assert.equal(found.get('quota'), original);
    assert.equal(found.get('beside'), neighbor);
  }
  const property = 'const read = () => obj.\nif();';
  assert.equal(slices(property).get('read'), property);
});

test('a bare block after a simple assignment shares var, a callable body keeps its own scope', () => {
  for (const declaration of ['const flag: boolean = true', 'let flag = selected', 'var flag = 42']) {
    const found = slices([original, declaration, '{ var {quota} = options; }', neighbor].join('\n'));
    assert.equal(found.has('quota'), false, declaration);
    assert.equal(found.get('beside'), neighbor);
  }
  for (const local of [
    'const f = () =>\n{ var quota = () => 5; };',
    'const f = function(): true\n{ var quota = () => 5; return true; };',
    'const f = class\n{ static { var quota = () => 5; } };',
    'const f = typeof\n{ method() { var quota = () => 5; } };',
  ]) {
    const found = slices([original, local, neighbor].join('\n'));
    assert.equal(found.get('quota'), original, local);
    assert.equal(found.get('f'), local, local);
    assert.equal(found.get('beside'), neighbor);
  }
});

test('field continuations, declaration generics and initialized neighbors keep exact spans', () => {
  for (const next of ['quota\n() { return 3; }', 'quota\n= () => 3;', 'quota:\n number = () => 3;',
    'static\nquota() { return 3; }', 'quota<T,\n U = string>(a:T, b?:U) { return a; }']) {
    const found = slices('class A { ' + next + ' ' + neighborMethod + ' }');
    assert.equal(found.get('A.quota'), next);
    assert.equal(found.get('A.beside'), neighborMethod);
  }
  for (const next of [
    'const pick = <T, quota = string>(x:T, y?:quota) => x;',
    'const pick: <T, quota = string>(x:T, y?:quota) => T = x => x;',
    'const pick: (a: Pair<X,Y>) => string = (a) => a.name;',
    'const pick = function <T, quota = () => string>(x:T) { return x; };',
  ]) {
    const found = slices([original, next, neighbor].join('\n'));
    assert.equal(found.get('quota'), original, next);
    assert.equal(found.get('pick'), next, next);
    assert.equal(found.get('beside'), neighbor, next);
  }
});

test('synchronized recall and protected review reject takeovers, preserving the stable neighbor', async () => {
  const root = mkdtempSync(join(tmpdir(), 'kairos-js-takeover-'));
  const file = join(root, 'policy.js');
  const base = [original, 'class A { ' + method + ' }', neighbor].join('\n');
  writeFileSync(file, base);
  const service = new WorkspaceMemoryService({ repoRoot: root, dbPath: ':memory:', requireReview: true });
  try {
    const claims = ['quota', 'A.quota', 'beside'].map(key => ({
      claimId: key, statement: 'guardexample ' + key + ' is callable', sources: ['symbol:policy.js#' + key],
    }));
    const reviews = [];
    for (const claim of claims) {
      await service.remember(claim);
      reviews.push(await service.reconcile({ ...claim, mode: 'review' }));
    }
    assert.equal((await service.recall({ query: 'guardexample' })).hits.length, 3);
    writeFileSync(file, [original, 'var spare, {quota} = options;', 'class A { ' + method + '\nquota }', neighbor].join('\n'));
    const current = await service.recall({ query: 'guardexample' });
    assert.deepEqual(current.hits.map(hit => hit.claimId), ['beside']);
    for (const [i, claim] of claims.slice(0, 2).entries()) {
      await assert.rejects(service.reconcile({ ...claim, mode: 'refresh', reviewId: reviews[i]!.reviewId }),
        { code: 'SOURCE_UNAVAILABLE' });
      assert.equal(service.store.readClaimReviews(service.scopeId, claim.claimId).length, 0);
    }
  } finally {
    service.close();
    unlinkSync(file);
    rmdirSync(root);
  }
});

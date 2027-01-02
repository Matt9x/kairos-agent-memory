import assert from 'node:assert/strict';
import { mkdtempSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { sha256Hex } from '../src/code-provenance/fileResolver.js';
import {
  BUILTIN_SYMBOL_NORMALIZATION_VERSION,
  builtinSymbolExtractor,
  normalizeJsCode,
  normalizePythonCode,
} from '../src/code-provenance/symbolResolver.js';
import { createWorkspaceMemory } from '../src/code-provenance/workspaceMemory.js';

test('Python anchors include full decorator statements without absorbing neighboring definitions', () => {
  for (const eol of ['\n', '\r\n']) {
    const code = [
      'class Loader:',
      '    def before(self): pass',
      '    @staticmethod',
      '    # separate decorators',
      '    @cache(',
      '        key=")",  # embedded delimiters',
      '        options={"maxsize": 10},',
      '    )',
      '',
      '    async def load(x): return x',
      '    def after(self): pass',
    ].join(eol);
    const slice = (input: string, name: string) => {
      const descriptor = builtinSymbolExtractor.extractSymbols('app.py', input).find(s => s.symbolPath === name);
      assert.ok(descriptor);
      return input.slice(descriptor.startIndex, descriptor.endIndex);
    };
    const method = slice(code, 'Loader.load');
    const withBom = '\uFEFF@cache(maxsize=10)' + eol + 'def load(x): return x';
    assert.equal(slice(withBom, 'load'), withBom);
    assert.equal(method, code.slice(code.indexOf('    @staticmethod'), code.indexOf('    def after')));
    const changed = code.replace('10', '20');
    assert.notEqual(normalizePythonCode(method), normalizePythonCode(slice(changed, 'Loader.load')));
    for (const neighbor of ['Loader.before', 'Loader.after']) {
      assert.equal(slice(code, neighbor), slice(changed, neighbor));
    }
    assert.equal(normalizePythonCode(method), normalizePythonCode(slice(code.replace('embedded', 'other'), 'Loader.load')));
  }
});

test('JS keeps restricted line terminators, including those hidden in comments', () => {
  const normalize = (body: string) => normalizeJsCode('function quota() { ' + body + ' }');
  const inline = normalize('return 1;');
  const split = normalize('return\n1;');
  assert.notEqual(inline, split);
  for (const eol of ['\n', '\r', '\r\n', '\u2028', '\u2029']) {
    assert.equal(normalize('return' + eol + ' 1;'), split);
    assert.equal(normalize('return /*note' + eol + 'more*/ 1;'), split);
    assert.equal(normalize('return //note' + eol + ' 1;'), split);
  }
  assert.equal(normalize('return /* note */ 1;'), inline);
  assert.equal(normalize('\n// note\nreturn    1;\n'), inline);
  assert.equal(normalize('return;'), normalize('return\n;'));
  assert.equal(normalize('return (\n1\n);'), normalize('return (1);'));
  assert.equal(normalize('obj.return(1);'), normalize('obj.return\n(1);'));
  assert.notEqual(normalize('return /[{}]/;'), normalize('return\n/[{}]/;'));
  assert.notEqual(normalize('return "x // 1";'), normalize('return "x // 2";'));
  assert.equal(normalize('return "/* */";'), normalize('return /* */ "/* */";'));
});

test('JS distinguishes labels, yield, async declarations and prefix vs postfix updates', () => {
  for (const [before, after] of [
    ['outer: while (x) { break outer; }', 'outer: while (x) { break\nouter; }'],
    ['outer: while (x) { continue outer; }', 'outer: while (x) { continue\nouter; }'],
    ['function *f() { yield 1; }', 'function *f() { yield\n1; }'],
    ['async function f() {}', 'async\nfunction f() {}'],
    ['x++\ny;', 'x\n++y;'],
    ['x--\ny;', 'x\n--y;'],
    ['x++ +y;', 'x + ++y;'],
    ['x-- -y;', 'x - --y;'],
  ]) {
    assert.notEqual(normalizeJsCode(before), normalizeJsCode(after), before);
  }
  assert.equal(normalizeJsCode('x+++y;'), normalizeJsCode('x++ + y;'));
  assert.equal(normalizeJsCode('x; ++y;'), normalizeJsCode('x;\n++y;'));
  assert.equal(normalizeJsCode('let x = 1 +\n2;'), normalizeJsCode('let x=1+2;'));
});

test('TS preserves both sides of an asserted update and withdraws ambiguous v2 text', () => {
  for (const sign of ['++', '--']) {
    for (const target of ['x', 'array[i]', '(obj.x)']) {
      const inline = normalizeJsCode(target + '!!' + sign + '\ny;');
      const split = normalizeJsCode(target + '!!\n' + sign + 'y;');
      assert.notEqual(inline, split);
      for (const gap of ['\n', '\r', '\r\n', '\u2028', '\u2029', '/*\n*/']) {
        assert.equal(normalizeJsCode(target + '!!' + gap + sign + 'y;'), split);
        assert.notEqual(normalizeJsCode(target + gap + '!!' + sign + 'y;'), inline);
        assert.notEqual(normalizeJsCode(target + '!' + gap + '!' + sign + 'y;'), inline);
      }
      assert.equal(normalizeJsCode(target + '!! /* inline */ ' + sign + '\ny;'), inline);
    }
    const legacy = '\nx ! ' + sign + ' y ;';
    assert.notEqual(normalizeJsCode('x!' + sign + '\ny;'), legacy);
    assert.notEqual(normalizeJsCode('x!\n' + sign + 'y;'), legacy);
    assert.equal(normalizeJsCode('x' + sign + '\ny;'), '\nx ' + sign + ' y ;');
  }
});

test('JS line continuations and template contents keep descriptor offsets in the original input', () => {
  for (const eol of ['\n', '\r', '\r\n', '\u2028', '\u2029']) {
    for (const literal of ['"start\\' + eol + 'end"', '`start' + eol + 'end`']) {
      const next = 'function g(){return 0;}';
      const file = 'function f(){return ' + literal + ';}\n' + next;
      const [first, second] = builtinSymbolExtractor.extractSymbols('demo.js', file);
      assert.equal(first?.endLine, 2);
      assert.equal(second?.startLine, 3);
      assert.equal(file.slice(second!.startIndex, second!.endIndex), next);
    }
  }
});

test('Python preserves literal data and suite structure while ignoring ordinary comment edits', () => {
  const normalize = (expr: string) => normalizePythonCode('def f():\n    return ' + expr);
  const plain = normalize('"""x\ny"""');
  for (const expr of ['"""x\n\ny"""', '"""x  \ny"""', '"""x\n \ny"""', '"""x\n# y"""']) {
    assert.notEqual(normalize(expr), plain, expr);
  }
  assert.notEqual(normalize('"""x\n\ty"""'), normalize('"""x\n    y"""'));
  assert.notEqual(normalize('"a\\\n# x"'), normalize('"a\\\n# y"'));
  assert.notEqual(normalize('"""a\\"""# x\nb"""'), normalize('"""a\\"""# y\nb"""'));
  assert.equal(normalize('"""x\ny""" # ignored'), plain);
  assert.equal(normalize('"""x\r\ny"""'), plain);
  assert.equal(normalize('"# literal" # one'), normalize('"# literal" # two'));
  assert.notEqual(
    normalizePythonCode('def f(x):\n    if x:\n        y = 1\n    return 2'),
    normalizePythonCode('def f(x):\n    if x:\n        y = 1\n        return 2'),
  );
  const raw = 'def f():\n    return """a\\"""\ndef fake(): pass\n"""\n\ndef real(): pass';
  assert.deepEqual(builtinSymbolExtractor.listSymbols('demo.py', raw), ['f', 'real']);
});

test('legacy migration is selective and blocks both sides of ambiguous v1 text', () => {
  assert.equal(BUILTIN_SYMBOL_NORMALIZATION_VERSION, 'kairos-lexical-v3');
  const legacyJs = 'function f ( ) { return 1 ; }';
  for (const raw of ['function f(){return 1;}', 'function f(){return\n1;}']) {
    assert.notEqual(normalizeJsCode(raw), legacyJs);
  }
  const legacyPython = 'def f():\n    return """x\ny"""';
  for (const raw of [legacyPython, legacyPython.replace('x\n', 'x\n\n')]) {
    assert.notEqual(normalizePythonCode(raw), legacyPython);
  }
  assert.equal(normalizeJsCode('function f(){ log(); }'), 'function f ( ) { log ( ) ; }');
  assert.equal(normalizeJsCode('const f = () => 1;'), 'const f = ( ) = > 1 ;');
  assert.equal(normalizePythonCode('def f():\n    return 1 # ok'), 'def f():\n    return 1');
});

test('Python uses eight-column tab stops for mixed suite nesting and preserves CRLF offsets', () => {
  // Both are valid programs. In the mixed form the two returns align in
  // column 9. With four spaces per tab the second return leaves the if suite.
  const mixed = 'def f(x):\n     \tif x:\n       \t return 1\n         return 2';
  const spaces = mixed.replaceAll('\t', '    ');
  assert.notEqual(normalizePythonCode(mixed), normalizePythonCode(spaces));
  assert.notEqual(normalizePythonCode(spaces), spaces, 'v1 cannot distinguish the two source texts');
  assert.equal(normalizePythonCode(mixed), normalizePythonCode(mixed.replaceAll('\n', '\r\n')));
  const file = 'def foo():\r\n    pass\r\n\r\ndef bar():\r\n    return 2\r\n';
  const bar = builtinSymbolExtractor.extractSymbols('src/demo.py', file).find((item) => item.symbolPath === 'bar');
  assert.ok(bar);
  assert.equal(file.slice(bar.startIndex, bar.endIndex), 'def bar():\r\n    return 2\r\n');
});

test('a v1 source sync requires review without rewriting history, even on reverse drift', async () => {
  const repoRoot = mkdtempSync(join(tmpdir(), 'kairos-legacy-lexical-'));
  const path = join(repoRoot, 'demo.ts');
  const scopeId = 'migration';
  const workspace = createWorkspaceMemory({ repoRoot, scopeId });
  const { store, adapter } = workspace;
  const now = '2026-01-01T00:00:00.000Z';
  try {
    writeFileSync(path, 'function quota(){return 1;}');
    // Both v1 forms had exactly this projection, including the split return.
    const source = {
      id: 'symbol:demo.ts#quota',
      content: 'function quota ( ) { return 1 ; }',
      sourceVersion: 'legacy',
    };
    const ref = { sourceId: source.id, sourceDigest: sha256Hex(source.content), sourceVersion: source.sourceVersion };
    store.applySourceSync(scopeId, [{ ...source, sourceDigest: ref.sourceDigest, invalidatedAt: null }], [], now);
    await adapter.execute({
      kind: 'propose_claim', scopeId, now, commandId: 'seed', claimId: 'old',
      statement: 'quota returned undefined', sourceVersion: ref.sourceVersion,
      sourceDigest: ref.sourceDigest, sources: [ref], confirmationPolicy: 'grounded',
    });
    const search = () => store.searchMemory({ scopeId, now, query: 'quota' });
    assert.equal(search().hits.length, 1);
    assert.deepEqual(workspace.sync({ now }).driftedClaimIds, ['old']);
    assert.equal(search().hits.length, 0);
    assert.deepEqual(search().staleHints.map((hint) => hint.claimId), ['old']);
    writeFileSync(path, 'function quota(){return /* comment */ 1;}');
    assert.equal(workspace.sync({ now }).updatedSources, 0);
    writeFileSync(path, 'function quota(){return\n1;}');
    assert.deepEqual(workspace.sync({ now }).driftedClaimIds, ['old']);
    assert.equal(search().hits.length, 0);
    assert.deepEqual(store.readLocalSnapshot(scopeId).claims[0]!.sources, [ref]);
  } finally {
    store.close();
    unlinkSync(path);
    rmdirSync(repoRoot);
  }
});

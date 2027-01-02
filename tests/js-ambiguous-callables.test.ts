import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, unlinkSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import ts from 'typescript';
import { builtinSymbolExtractor } from '../src/code-provenance/symbolResolver.js';
import { WorkspaceMemoryService } from '../src/workspace/memoryService.js';

function span(input: string, name: string) {
  const tree = ts.createSourceFile('policy.ts', input, ts.ScriptTarget.Latest, true);
  assert.equal((tree as ts.SourceFile & {parseDiagnostics: readonly unknown[]}).parseDiagnostics.length, 0);
  const anchor = builtinSymbolExtractor.extractSymbols('policy.ts', input).find(d => d.symbolPath === name);
  return anchor ? input.slice(anchor.startIndex, anchor.endIndex) : undefined;
}

const neighbor = 'export function neighbor() { return 7; }';

test('contextual declaration starters cannot truncate a top-level operand', () => {
  for (const eol of ['\n','\r','\r\n','\u2028','\u2029','/*\n*/']) {
    for (const expression of ['typeof' + eol + 'type', 'void' + eol + 'module',
      'new' + eol + 'namespace()', '~' + eol + 'type', 'value as' + eol + 'type']) {
      const source = 'const limit = () => ' + expression + ';\n' + neighbor;
      assert.equal(span(source, 'limit'), undefined, expression);
      assert.equal(span(source, 'neighbor'), neighbor);
    }
  }
});

test('continuations of a class field never become truncated callable anchors', () => {
  for (const code of [
    'typeof\ntrue', 'typeof\nundefined', 'typeof /*\n*/ type',
    'void\nresult', 'delete\nentry.label', 'new\nDate()', '~\nflag',
    'flag\nin source', 'record\ninstanceof Row', 'record as\nEntry',
    'record satisfies\nEntry', 'value as\ntype',
  ]) {
    const source = 'class A { limit = () => ' + code + '; ok() { return 1; } }\n' + neighbor;
    assert.equal(span(source, 'A.limit'), undefined, code);
    assert.equal(span(source, 'A.ok'), 'ok() { return 1; }', code);
    assert.equal(span(source, 'neighbor'), neighbor);
  }
});

test('withdraw an ambiguous name across function declarations, variables and class fields', () => {
  for (const code of [
    'var quota=()=>3; var quota=()=>4;',
    'var quota=()=>3; var quota=other;',
    'var quota=other; function quota(){return 3;}',
    'function quota(){return 3;} var quota=()=>4;',
    'function quota(){return 3;} var other=0, quota=()=>4;',
    'var alias = 1, quota = () => 3; var quota = () => 5;',
  ]) {
    assert.equal(span(code + '\n' + neighbor, 'quota'), undefined, code);
    assert.equal(span(code + '\n' + neighbor, 'neighbor'), neighbor);
  }
  for (const code of [
    'quota = () => 3; quota = () => 4;', 'quota() { return 3; } quota = other;',
    'quota = other; quota() { return 3; }', 'quota() { return 3; } quota;',
    'quota() { return 3; } get quota() { return 5; }',
    'static quota = () => 3; quota = () => 5;',
  ]) {
    const source = 'class A { ' + code + ' stable(){ return 7; } }';
    assert.equal(span(source, 'A.quota'), undefined, code);
    assert.equal(span(source, 'A.stable'), 'stable(){ return 7; }');
  }
});

test('retain complete unambiguous multiline functions and neighboring class fields', () => {
  const snippets = [
    'const quota = () => typeof\n x;',
    'const quota = <T,U>(x: T, y: U) => [x, y];',
    'const quota = () => obj.type;',
    'const quota = (a: number, b: number) => a > b ? a : b;',
    'const quota = () => ({ a: 1, b: 2 });',
    'const quota = () => Math.max(4, 5);',
  ];
  for (const code of snippets) assert.equal(span(code + '\n' + neighbor, 'quota'), code, code);
  const body = 'quota = () => this.type';
  assert.equal(span('class A { ' + body + '\n next = () => 5 }','A.quota'), body);
  assert.equal(span('class A { quota = () => 3;\n ok() {} }','A.quota'),'quota = () => 3;');
  for (const name of ['as', 'satisfies']) {
    const body = 'class A { quota = () => 3\n' + name + '() {} }';
    assert.equal(span(body,'A.quota'),'quota = () => 3');
    assert.equal(span(body,'A.'+name),name+'() {}');
  }
});

test('a generic default in an initializer is not a second variable declaration', () => {
  for (const pick of [
    'const pick = <T, U = string>(a:T, b?:U) => a;',
    'const pick = async <T, U = string>(a:T, b?:U) => a;',
    'const pick = <T, U extends string = "x">(a:T, b?:U) => a;',
    'const pick = function <T, U = { value: T }>(a:T, b?:U) { return a; };',
    'const pick = function choose<T, U = () => number>(a:T, b?:U) { return a; };',
  ]) {
    for (const beside of ['function U(){ return 2; }','const U = () => 2;']) {
      for (const code of [[beside,pick],[pick,beside]]) {
        const text=code.join('\n')+'\n'+neighbor;
        assert.equal(span(text,'pick'),pick);
        assert.equal(span(text,'U'),beside);
        assert.equal(span(text,'neighbor'),neighbor);
      }
    }
  }
  // The brackets of comparisons straddling the comma cannot hide an assignment.
  const multi='function U(){return 2;}\nvar left = a < b, U = c > (d);';
  assert.equal(span(multi,'U'),undefined);
});

test('synchronized recall withdraws a previously unique callable if a second definition takes over', async () => {
  const repoRoot=mkdtempSync(join(tmpdir(),'kairos-callable-repeat-'));
  const file=join(repoRoot,'policy.js');
  const policy='var quota = () => 3;';
  writeFileSync(file,policy+'\n'+neighbor);
  const service=new WorkspaceMemoryService({repoRoot,dbPath:':memory:',requireReview:true});
  try {
    const claim={claimId:'count',statement:'counter quota returns three',sources:['symbol:policy.js#quota']};
    await service.remember(claim);
    await service.remember({claimId:'beside',statement:'neighbortest returns seven',sources:['symbol:policy.js#neighbor']});
    const stamp=await service.reconcile({...claim,mode:'review'});
    writeFileSync(file, policy+'\nvar quota = () => 5;\n'+neighbor);
    const recall=await service.recall({query:'counter'});
    assert.equal(recall.hits.length,0);
    assert.equal((await service.recall({query:'neighbortest'})).hits.length,1);
    await assert.rejects(service.reconcile({...claim,mode:'refresh',reviewId:stamp.reviewId,commandId:'reject'}));
    assert.equal(service.store.readClaimReviews(service.scopeId,'count').length,0);
  } finally { service.close(); unlinkSync(file); rmdirSync(repoRoot); }
});

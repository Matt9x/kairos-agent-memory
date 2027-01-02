import assert from 'node:assert/strict';
import { mkdtempSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { builtinSymbolExtractor } from '../src/code-provenance/symbolResolver.js';
import { WorkspaceMemoryService } from '../src/workspace/memoryService.js';

function anchors(text: string, filename='policy.js') {
  const tree = ts.createSourceFile(filename, text, ts.ScriptTarget.Latest, true);
  assert.equal((tree as ts.SourceFile & {parseDiagnostics: readonly ts.Diagnostic[]}).parseDiagnostics.length, 0);
  return new Map(builtinSymbolExtractor.extractSymbols(filename, text).map(d => [
    d.symbolPath, text.slice(d.startIndex,d.endIndex),
  ]));
}

const method='quota(){return 3;}';
const stable='beside(){return 7;}';
const updates=['n++','n--','box.left ++','box["n"]--','(box.left)++','box.typeof++','n /* gap */ --'];
const breaks=['\n','\r\n','\r','\u2028','\u2029',' /*\n*/ '];

test('a new class field after a postfix operation belongs to its own declaration', () => {
  for (const expr of updates) for (const gap of breaks) {
    const source='class A { '+method+' count = '+expr+gap+'quota = () => 5; '+stable+' }';
    const map=anchors(source);
    assert.equal(map.get('A.quota'),undefined,source);
    assert.equal(map.get('A.count'),undefined,source);
    assert.equal(map.get('A.beside'),stable,source);
    const separate=anchors(source.replace(method,''));
    assert.equal(separate.get('A.quota'),'quota = () => 5;',source);
  }
});

test('postfix non-null assertions and contextual property names end a complete initializer', () => {
  for (const expr of ['n!', 'n!!', 'n!++', '(obj.item)!', 'box[n]!--', 'of++', 'box.return--']) {
    for (const gap of breaks) {
      const body='class A { '+method+' count = '+expr+gap+'quota = () => 5; '+stable+' }';
      const map=anchors(body,'policy.ts');
      assert.equal(map.has('A.quota'),false,expr);
      assert.equal(map.has('A.count'),false,expr);
      assert.equal(map.get('A.beside'),stable,expr);
    }
  }
});

test('an updated variable cannot absorb an adjacent declaration or following call', () => {
  for (const expr of ['n++','n--','box.left++','box["n"]--']) {
    const source='var quota = () => 3;\nvar count = '+expr+'\nvar quota = () => 5;\nfunction stable(){}';
    const found=anchors(source);
    assert.equal(found.has('quota'),false);
    assert.equal(found.has('count'),false);
    assert.equal(found.get('stable'),'function stable(){}');
    const tail=anchors('const step = () => '+expr+'\nconsume();').get('step');
    assert.ok(tail===undefined || tail==='const step = () => '+expr);
  }
});

test('a prefix update or binary sign can still take the operand on the following line', () => {
  for (const expression of ['++','--','typeof ++','void --','!++','!','!!','typeof !','n +','n -','n+ +','n- -',
      'n+++','n---','n + ++','n - --','n ? ++']) {
    const end=expression==='n ? ++'?' : n;':';';
    const field='step = () => '+expression+'\nquota'+end;
    const map=anchors('class A { '+method+' '+field+' '+stable+' }');
    assert.equal(map.get('A.quota'),method,expression);
    assert.equal(map.get('A.step'),field,expression);
    assert.equal(map.get('A.beside'),stable,expression);
  }
});

test('synchronization blocks an old method after a subsequent field changes the result', async () => {
  // Evaluate only the two complete, constant test strings created here.
  const before='let n=0;\nclass A { '+method+' '+stable+' count = n++\n}';
  const after=before.slice(0,-1)+'quota = () => 5;\n}';
  for (const [text,n] of [[before,3],[after,5]] as const) {
    assert.equal(runInNewContext(text+'\nnew A().quota()',{}, {timeout:1000}),n);
  }
  const dir=mkdtempSync(join(tmpdir(),'kairos-postfix-'));
  const file=join(dir,'policy.js');
  const open=()=>new WorkspaceMemoryService({repoRoot:dir,dbPath:':memory:',requireReview:true});
  const service=open();
  try {
    writeFileSync(file,before);
    const item={claimId:'limit',statement:'boundpostfix quota equals three',sources:['symbol:policy.js#A.quota']};
    await service.remember(item);
    await service.remember({claimId:'stable',statement:'boundpostfix stable',sources:['symbol:policy.js#A.beside']});
    const stamp=await service.reconcile({...item,mode:'review'});
    writeFileSync(file,after);
    const recalled=await service.recall({query:'boundpostfix'});
    assert.deepEqual(recalled.hits.map(h=>h.claimId),['stable']);
    await assert.rejects(service.reconcile({...item,mode:'refresh',reviewId:stamp.reviewId}),
      {code:'SOURCE_UNAVAILABLE'});
    assert.equal(service.store.readClaimReviews(service.scopeId,'limit').length,0);
  } finally {
    service.close();
    unlinkSync(file);
    rmdirSync(dir);
  }
});

// Evaluate only the synthetic, fixed strings in this file. Never run archive or user code.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runInNewContext } from 'node:vm';
import { tmpdir } from 'node:os';
assert.equal(process.argv.length,4,'V6_ROOT V7_ROOT');
const pins=[
  'f5d2195be3f2922b2cf7909b754403e6f26e5a22200fe3cc4d82511c580d3e12',
  'dc427d5648cabe2d1bc03f7da55b942e0f19d3ac23581d64f13a2c18209f07ff',
];
const versions=[];
for(const [i,root] of process.argv.slice(2).entries()) {
  const file=resolve(root,'dist/code-provenance/symbolResolver.js');
  assert.equal(createHash('sha256').update(readFileSync(file,'utf8').replaceAll('\r\n','\n')).digest('hex'),pins[i]);
  const {WorkspaceMemoryService}=await import(pathToFileURL(resolve(root,'dist/workspace/memoryService.js')));
  versions.push(WorkspaceMemoryService);
}
const home=mkdtempSync(join(tmpdir(),'kairos-postfix-study-'));
const prefix='function nearby(){ return 7; }\nlet n=0;\n';
const rows=[];
for(const [label,expression,separator] of [
  ['increment','n++','\n'], ['decrement','n--','\r\n'], ['block-comment','n++',' /*\n */ '],
  ['unicode','n--','\u2028'],
]) for(const member of [true,false]) {
  const before=prefix+(member?'class A { quota(){return 3;} count='+expression+' }':'var quota=()=>3;\nvar count='+expression);
  const after=(member?before.slice(0,-2):before)+separator+(member?'quota=()=>5; }':'var quota=()=>5;');
  const value=src=>runInNewContext(src+'\n'+(member?'new A().quota()':'quota()'),{}, {timeout:1000});
  assert.equal(value(before),3);
  assert.equal(value(after),5);
  for(const [from,to] of [[0,0],[0,1],[1,1]]) {
    const folder=join(home,String(rows.length));
    const repoRoot=join(folder,'fixture');
    const file=join(repoRoot,'policy.js');
    mkdirSync(repoRoot,{recursive:true});
    const open=v=>new versions[v]({repoRoot,dbPath:join(folder,'test.db'),requireReview:true});
    writeFileSync(file,before);
    const item={claimId:'quota',statement:'turnoverexample quota yields three',
      sources:['symbol:policy.js#'+(member?'A.quota':'quota')]};
    let service=open(from);
    let ticket;
    try {
      await service.remember(item);
      await service.remember({claimId:'nearby',statement:'turnoverexample nearby yields seven',sources:['symbol:policy.js#nearby']});
      ticket=await service.reconcile({...item,mode:'review'});
    } finally {service.close();}
    writeFileSync(file,after);
    service=open(to);
    try {
      const result=await service.recall({query:'turnoverexample'});
      const hits=result.hits.map(h=>h.claimId);
      let refresh='accepted';
      try {
        const actual=await service.reconcile({...item,mode:'refresh',reviewId:ticket.reviewId,commandId:'postfix'});
        assert.ok(actual.reviewBound);
      } catch(e) {
        if(e.code!=='SOURCE_UNAVAILABLE')throw e;
        refresh=e.code;
      }
      const reviews=service.store.readClaimReviews(service.scopeId,'quota').length;
      rows.push({label,member,from:from+6,to:to+6,oldValue:3,currentValue:5,
        stale:hits.includes('quota'),neighbor:hits.includes('nearby'),refresh,reviews});
      assert.ok(hits.includes('nearby'));
      if(to===1)assert.ok(!hits.includes('quota') && refresh==='SOURCE_UNAVAILABLE' && reviews===0);
    } finally {service.close();}
  }
}
console.log(JSON.stringify({pins,rows},null,2));

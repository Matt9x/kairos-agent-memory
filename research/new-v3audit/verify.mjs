// Only public, redacted evidence is required. No compiler, sample archives, Git, or writes.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {existsSync,readFileSync} from 'node:fs';
import {dirname,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
const here=dirname(fileURLToPath(import.meta.url));
const base=resolve(here,existsSync(resolve(here,'../../src/code-provenance'))?'..':'../qualified/research');
const sha=buf=>createHash('sha256').update(buf).digest('hex');
function input(name,checksum) {
  const buf=readFileSync(resolve(base,name));
  assert.equal(sha(buf),checksum,name);
  return JSON.parse(buf);
}
const result=JSON.parse(readFileSync(resolve(here,'result.json'),'utf8'));
const a=input('new-regression/evidence/decisions.json','b69e21fb49b87192b4c5914dd0aa9c9fab11eb9d8c5f7b4f5ea1c7946b94ce0e');
const b=input('new-integrated/evidence/decisions.json','e8a4a048063ae2da623d3b5fd6cac1b03529e1c646e205fbb72c46653ebc68f1');
const labels=input('new-semantic/evidence/holdout/observations.json',
  '13d5557e2fb1b5550e4e4ce8ea9e018dfbd1578841184eb3777afab50c16f6f1').results;
assert.equal(result.commit,'9557eb99c9753b10fe842ca6cc7aaa04e6657068');
assert.equal(result.boundary,'kairos-js-callable-v3');
assert.equal(result.firstRows,sha(JSON.stringify(a.records)));
assert.equal(result.secondRows,sha(JSON.stringify(b.results)));
assert.equal(result.firstRestored,sha(JSON.stringify(a.restored)));
const pairs1=a.records.filter(r=>r.revised);
const pairs2=b.results.filter((r,i)=>{
  assert.equal(r.id,labels[i].id);
  return !r.mask.includes('-') && ['true','false'].includes(labels[i].value);
});
const report=(n,paired,unknown)=>({n,paired,unknown,otherExclusions:n-paired-unknown,changed:[]});
assert.deepEqual(result.first,report(a.records.length,pairs1.length,a.records.filter(r=>r.truth.startsWith('unknown-')).length));
assert.deepEqual(result.second,report(b.results.length,pairs2.length,labels.filter(r=>r.value.startsWith('unknown-')).length));
assert.ok(pairs1.every(r=>Object.keys(r.revised).length===6));
assert.ok(pairs2.every(r=>/^[01]{6}$/.test(r.mask)));
const residual=input('new-regression/evidence/residual.json',
  '47848292d198af5d0d4b9746ae1f0d9123d3db154fd62b7ec1322bb4c258bba4');
assert.deepEqual(result.anchors.known,{accessors:{dropped:residual.retainedAccessors.length},
  variables:{dropped:residual.variables.length}});
for(const entry of Object.values(result.anchors.counts))assert.equal(entry.rebound+entry.added,0);
const drops=JSON.parse(readFileSync(resolve(here,'drops.json'),'utf8'));
assert.deepEqual(drops.map(d=>[d.id,d.era]),result.anchors.unexpected.map(d=>[d.id,d.era]));
assert.equal(drops.length,Object.values(result.anchors.counts).reduce((n,c)=>n+c.dropped,0)
  -residual.retainedAccessors.length-residual.variables.length);
assert.ok(drops.every(d=>d.type==='variable'?d.overflow===272 && d.sameName:
  ['get','set'].includes(d.type) && !d.sameName && d.overflow===0));
console.log(JSON.stringify({first:result.first,second:result.second,armDecisions:(pairs1.length+pairs2.length)*6}));

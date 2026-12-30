import assert from 'node:assert/strict';
import {resolve} from 'node:path';
import {isDeepStrictEqual as equal} from 'node:util';

export async function check(o) {
  const {one,two,now,old,pinned,save,hash,read,here}=o;
  const a0=JSON.parse(pinned('new-regression/evidence/decisions.json',
    'b69e21fb49b87192b4c5914dd0aa9c9fab11eb9d8c5f7b4f5ea1c7946b94ce0e'));
  const b0=JSON.parse(pinned('new-integrated/evidence/decisions.json',
    'e8a4a048063ae2da623d3b5fd6cac1b03529e1c646e205fbb72c46653ebc68f1'));
  const labels=JSON.parse(pinned('new-semantic/evidence/holdout/observations.json',
    '13d5557e2fb1b5550e4e4ce8ea9e018dfbd1578841184eb3777afab50c16f6f1')).results;
  const prior=JSON.parse(pinned('new-integrated/evidence/engine.json',
    '259f901a3a6a2ac7d9620a02ef279d92c8022d565bafbbb8b930ce3830cf877b'));
  const a=read(resolve(one,'evidence/decisions.json')),b=read(resolve(two,'evidence/decisions.json'));
  const x=read(resolve(one,'evidence/builds.json')).builds.after,y=read(resolve(two,'evidence/engine.json'));
  assert.equal(x.commit,now);assert.equal(y.commit,now);assert.equal(prior.commit,old);
  assert.equal(x.boundary,'kairos-js-callable-v3');assert.equal(y.boundary,x.boundary);
  for(const [key,value] of Object.entries(x.manifest)) {
    assert.equal(y.files[key],value,key);
    assert.equal(prior.files[key]!==value,key.includes('symbolResolver.'),key);
  }
  assert.deepEqual(b0.arms,b.arms);
  const diff=(before,after,truth)=>{
    assert.equal(before.length,after.length);
    const changes=[];
    let paired=0,unknown=0;
    for(const [i,row] of before.entries()) {
      const n=after[i];
      assert.equal(n.id,row.id);
      const label=truth?.[i]??row;
      assert.equal(label.id,row.id);
      if((row.truth??label.value).startsWith('unknown-'))unknown++;
      else if(row.revised || (row.mask && !row.mask.includes('-')))paired++;
      if(!equal(n,row))changes.push({id:row.id,slot:label.slot,fields:[...new Set([...Object.keys(row),...Object.keys(n)])].filter(k=>!equal(n[k],row[k]))});
    }
    return {n:before.length,paired,unknown,otherExclusions:before.length-paired-unknown,changed:changes};
  };
  const first=diff(a0.records,a.records),second=diff(b0.results,b.results,labels);
  for(const key of ['restored','changes','losses'])if(!equal(a0[key],a[key]))first[key]=a[key];
  console.log(JSON.stringify({first,second}).slice(0,1000));
  const {anchors}=await import('./anchors.mjs');
  const summary={scope:'previously seen, regression only',previous:old,commit:now,boundary:y.boundary,
    symbolResolver:y.files['src/code-provenance/symbolResolver.ts'],compiled:y.files['dist-test/src/code-provenance/symbolResolver.js'],
    first,second,firstRows:hash(JSON.stringify(a.records)),secondRows:hash(JSON.stringify(b.results)),
    firstRestored:hash(JSON.stringify(a.restored)),anchors:await anchors(o)};
  save(resolve(here,'result.json'),JSON.stringify(summary,null,2)+'\n');
}

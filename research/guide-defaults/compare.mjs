// Compare the two opt-in traces on the same extraction policy and old files.
// Only import project-owned, locally built modules. No sample is executable.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { constants, setPriority } from 'node:os';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parse, checked, hash, hashFile, json } from '../new-probes/contract.mjs';

const [before,after,a,b]=process.argv.slice(2);
assert.ok(process.argv.length===6,'BEFORE_ROOT AFTER_ROOT A_CACHE B_CACHE');
setPriority(0,constants.priority.PRIORITY_BELOW_NORMAL);
const norm=file=>hash(readFileSync(file,'utf8').replaceAll('\r\n','\n'));
const manifest=(root,file)=>resolve(root,'dist-test',file+'.js');
function trace(root,digest) {
  const module=manifest(root,'examples/compiler-suggestions');
  assert.equal(norm(module),digest);
  return import(pathToFileURL(module));
}
const old=(await trace(before,'99d3f0161a1ce742cc6439590b2368978d84aceecadb6ba805238b3233dfd760')).createCompilerInspection();
const next=(await trace(after,'16468804474c6c192a06bbf73aaa9664ab8c9b5d1b18285e21c953c5462dafab')).createCompilerInspection();
for(const mod of ['sourceUri','resolver','symbolResolver','fileResolver','markdownResolver']){
  const name='src/code-provenance/'+mod;
  assert.equal(norm(manifest(before,name)),norm(manifest(after,name)));
}
const result={extractor:norm(manifest(before,'src/code-provenance/symbolResolver')),panels:[]};
for(const [name,cache,unitHash,indexHash] of [
 ['new-probes',a,'dadf03f66e30181298420bb1fb75dcea831168eb5f4fcacc164f6c932a15e86b','cf4a7bb0f1704bd980ef22bcd09fcba1dd8673664119a52ba210f0d1d46368a9'],
 ['new-semantic',b,'a21edaf032e285544a31dc4fbaa10a7f219590f59cd0a1fe60d40bad65a6384d','87f4d04dad8b4325b9c9d0a3077fe9c5e4bdc14d6558237a2fcfe4dc613f673c']
]){
  const folder=fileURLToPath(new URL('../'+name+'/evidence/holdout/',import.meta.url));
  const index=resolve(folder,'old.json'),roster=resolve(folder,'blind.json');
  assert.equal(hashFile(index),indexHash);assert.equal(hashFile(roster),unitHash);
  const units=json(roster).units,rows=json(index).rows;
  const files=new Map(units.map(u=>[[u.slot,u.path].join('/'),[u.slot,u.path,u.sha256??u.fileSha256]]));
  const counts={name,files:files.size,uniqueDefinitions:0,anchors:0,priorEdges:0,additionalEdges:0,
    lostEdges:0,changedSites:0,addedPartialFlags:0,lostPartialFlags:0,changed:[]};
  for(const [slot,path,sha] of files.values()){
    const file=rows.find(r=>r.slot===slot).files.find(f=>f.path===path);
    assert.equal(file.sha256,sha);
    const text=checked(resolve(cache,'old',String(slot)),file);
    const tree=parse(path,text);
    assert.ok(tree);
    for(const [fn,def] of tree.fns){
      if(!def)continue;
      counts.uniqueDefinitions++;
      const id='symbol:'+path+'#'+fn;
      const x=old(id,text),y=next(id,text);
      const edges=r=>new Map((r.calls??[]).map(c=>[c.sourceId,c.callLines]));
      const prev=edges(x),cur=edges(y);
      counts.anchors+=Number(Array.isArray(x.calls));
      counts.priorEdges+=prev.size;
      const gain=[...cur.keys()].filter(k=>!prev.has(k)).length;
      const loss=[...prev.keys()].filter(k=>!cur.has(k)).length;
      const moved=[...prev].filter(([k,v])=>cur.has(k)&&cur.get(k).join()!==v.join()).length;
      const flag=Number(!!y.skipped)-Number(!!x.skipped);
      counts.additionalEdges+=gain;counts.lostEdges+=loss;counts.changedSites+=moved;
      counts.addedPartialFlags+=Number(flag>0);counts.lostPartialFlags+=Number(flag<0);
      if(gain||loss||moved||flag)counts.changed.push({slot,sha,definition:hash(id),gain,loss,moved,flag});
    }
  }
  result.panels.push(counts);
}
console.log(JSON.stringify(result,null,2));

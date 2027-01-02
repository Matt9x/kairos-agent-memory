// Compare the v2/v3 descriptors on identical bytes, including the original diagnosed locations.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

export async function anchors({repo,research,cache,one,old,env,pinned,save,hash,read}) {
  const root=resolve(one,'cache/build/after');
  const load=file=>import(pathToFileURL(resolve(root,file)).href);
  const {default:ts}=await load('../node_modules/typescript/lib/typescript.js');
  const path='src/code-provenance/symbolResolver';
  const source=execFileSync('git',['--no-optional-locks','--no-replace-objects','-C',repo,
    '-c','protocol.allow=never','show',old+':'+path+'.ts'],{env,windowsHide:true,encoding:'utf8'});
  const body=ts.transpileModule(source,{fileName:path+'.ts',compilerOptions:{
    target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,sourceMap:true,newLine:ts.NewLineKind.LineFeed}}).outputText;
  assert.equal(hash(body),'12f9fdeb2e9eac1d74afe083b6bb804d1158ba5f700b36d1079f0414d946b5aa');
  save(resolve(root,'dist-test/'+path+'.v2.js'),body);
  const prev=(await load('dist-test/'+path+'.v2.js')).builtinSymbolExtractor;
  const curr=(await load('dist-test/'+path+'.js')).builtinSymbolExtractor;
  const {checked,key}=await load('research/new-probes/contract.mjs');
  const details=JSON.parse(pinned('new-regression/evidence/residual.json',
    '47848292d198af5d0d4b9746ae1f0d9123d3db154fd62b7ec1322bb4c258bba4'));
  const known=new Map([...details.retainedAccessors.map(r=>[r.anchorId,'accessors']),
                        ...details.variables.map(r=>[r.anchorId,'variables'])]);
  const found=new Set(),counts={},at={},unexpected=[];
  const bump=(obj,k)=>{obj[k]=(obj[k]??0)+1;};
  function map(api,file,text) {
    const out=new Map();
    for(const d of api.extractSymbols(file,text)) {
      assert.ok(!out.has(d.symbolPath));
      const normalized=api.normalizeSymbol(text.slice(d.startIndex,d.endIndex),file);
      out.set(d.symbolPath,{stamp:hash(JSON.stringify([d.kind,d.startIndex,d.endIndex,d.startLine,d.endLine,normalized])),
                            line:d.startLine});
    }
    return out;
  }
  for(const [i,folder] of ['new-probes','new-semantic'].entries()) {
    const prefix=i?'second':'first';
    const dir=resolve(research,folder,'evidence/holdout');
    const units=read(resolve(dir,'blind.json')).units;
    const slots=new Set(units.map(u=>u.slot)), files=new Set(units.map(u=>u.slot+'|'+u.path));
    for(const era of ['old','next']) {
      const summary=counts[prefix+'-'+era]={files:0,same:0,dropped:0,added:0,rebound:0};
      for(const row of read(resolve(dir,era+'.json')).rows) {
        const slot=row.slot;
        if(!slots.has(slot)||row.excluded)continue;
        for(const f of row.files) {
          const enrolled=files.has(slot+'|'+f.path);
          if(!enrolled && (i || era!=='old'))continue;
          const text=checked(resolve(cache[i],era,String(slot)),f);
          const a=map(prev,f.path,text),b=map(curr,f.path,text);
          summary.files++;
          for(const name of new Set([...a.keys(),...b.keys()])) {
            const id=key('anchor',slot,'symbol:'+f.path+'#'+name);
            const x=a.get(name),y=b.get(name);
            const delta=!x?'added':!y?'dropped':x.stamp!==y.stamp?'rebound':'same';
            bump(summary,delta);
            if(!i && era==='old' && known.has(id)) {
              found.add(id);
              bump(at[known.get(id)]??={},delta);
            }
            if(delta==='rebound' || delta==='added' || (delta==='dropped' && (i || era!=='old' || !known.has(id))))
              unexpected.push({prefix,era,slot,enrolled,id,source:f.sha256,delta,oldLine:x?.line,newLine:y?.line});
          }
        }
      }
    }
  }
  assert.equal(found.size,known.size);
  return {counts,known:at,unexpected};
}

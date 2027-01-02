// Not part of the private review folder. This code has no mechanism to create responses.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { oldIndex, pairFor, parse, safeFile, compiler, study, project, here, sha, save } from './old.mjs';

const treatments = ['file','symbol','builtin','compiler','reference','directed'];
const base = {scopeId:'old-facts',claimId:'evidence',now:'2026-12-30T00:00:00.000Z'};
const rate = (n,d) => d ? n/d : null;

export async function engine(ts) {
  const config = JSON.parse(safeFile(study,'evidence/engine.json','d91e544b1ee3eb09b82bac3d950eb38773ce6d37b221dbc090e4bdd15fb8882c'));
  assert.equal(config.candidate,'7c42fd3c2212ae55397fdfb1916e30d24aeed652');
  // Compile only the pinned Kairos modules from the trusted local Git history.
  // Never import from the study's source cache or from the reviewer folder.
  const dir = resolve(here,'cache/local-kairos');
  save(resolve(dir,'package.json'),{type:'module',private:true});
  for(const name of ['core/memoryCore','core/lifecycle','core/provenance','code-provenance/resolver',
    'code-provenance/fileResolver','code-provenance/markdownResolver','code-provenance/symbolResolver','code-provenance/sourceUri']) {
    const path='src/'+name+'.ts', js=name+'.js';
    const raw=execFileSync('git',['--no-optional-locks','--no-replace-objects','-C',project,
      '-c','protocol.allow=never','cat-file','blob',config.candidate+':'+path],{
      windowsHide:true,env:{...process.env,GIT_NO_LAZY_FETCH:'1',GIT_TERMINAL_PROMPT:'0'},
    });
    assert.equal(sha(raw),config.files[path]);
    const code=ts.transpileModule(raw.toString('utf8'),{fileName:path,compilerOptions:{
      target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,sourceMap:true,
    }}).outputText;
    assert.equal(sha(code),config.files['dist-test/src/'+js]);
    save(resolve(dir,js),code);
  }
  const load=name=>import(pathToFileURL(resolve(dir,name+'.js')));
  const {applyMemoryCommand,explainMemoryEligibility}=await load('core/memoryCore');
  const {resolveSource}=await load('code-provenance/resolver');
  const {builtinSymbolExtractor}=await load('code-provenance/symbolResolver');
  return {applyMemoryCommand,explainMemoryEligibility,resolveSource,builtinSymbolExtractor};
}

export function resolver(engine, dir, path, model) {
  const descriptors=new Map(engine.builtinSymbolExtractor.extractSymbols(path,model.text).map(d=>[d.symbolPath,d]));
  const memo=new Map();
  return name=>{
    if(memo.has(name))return memo.get(name);
    const id=name==null?'file:'+path:'symbol:'+path+'#'+name;
    const value=engine.resolveSource(id,{repoRoot:dir});
    let status;
    if(name==null)status=value?.content===model.text?'present':'unresolved';
    else {
      const fn=model.declarations.find(d=>d.name===name), d=descriptors.get(name);
      if(!fn)status=value||model.ambiguous.has(name)?'unresolved':'absent';
      else status=value && d?.kind==='function' && d.startIndex===fn.node.getStart(model.tree) && d.endIndex===fn.node.end &&
        value.startLine===fn.line && value.endLine===model.tree.getLineAndCharacterOfPosition(fn.node.end-1).line+1?'present':'unresolved';
    }
    const item={status,value};memo.set(name,item);return item;
  };
}

export function replay(engine, item, pair, names, old, next) {
  const sources=[];
  for(const name of names) {
    const src=old(name);
    if(src.status!=='present')return {reason:'old-selection-unresolved'};
    sources.push({id:src.value.sourceId,scopeId:base.scopeId,visibility:'active',content:src.value.content,
      sourceDigest:src.value.digest,sourceVersion:'old'});
  }
  const facts={caller:pair.caller.name,helper:pair.subject.name,kind:'lexical',fact:item.u.expected};
  let state=engine.applyMemoryCommand({scopes:[{id:base.scopeId,state:'active'}],claims:[],sources},{
    ...base,kind:'propose_claim',confirmationPolicy:'grounded',statement:JSON.stringify(facts),
    sourceVersion:'old',sourceDigest:null,sources:sources.map(s=>({sourceId:s.id,sourceVersion:s.sourceVersion,sourceDigest:s.sourceDigest})),
  });
  assert.ok(engine.explainMemoryEligibility(state,base).eligible);
  for(const [i,name] of names.entries()) {
    const current=next(name), prior=sources[i];
    if(current.status==='unresolved')return {reason:'current-selection-unresolved'};
    const v=current.value;
    if(v?.digest===prior.sourceDigest)continue;
    state=engine.applyMemoryCommand(state,{scopeId:base.scopeId,now:base.now,kind:'upsert_source',
      source:{id:prior.id,content:v?.content??prior.content,sourceDigest:v?.digest??prior.sourceDigest,
        sourceVersion:v?'next':'old',invalidatedAt:v?null:base.now}});
  }
  const decision=engine.explainMemoryEligibility(state,base);
  assert.ok(decision.blockers.every(b=>['source-invalidated','source-version-mismatch','source-digest-mismatch'].includes(b.code)));
  return {allowed:decision.eligible};
}

function differences(pairs, stable) {
  const group=pairs.filter(r=>r.stable===stable);
  const selected=group.filter(r=>r.selected!==stable).length;
  const arms={};
  for (const name of treatments) {
    const errors=group.filter(r=>r.observed[name]!==stable).length;
    arms[name]={errors,rate:rate(errors,group.length),armMinusSelectedPP:rate(100*(errors-selected),group.length),
      armOnly:group.filter(r=>r.observed[name]!==stable&&r.selected===stable).length,
      selectedOnly:group.filter(r=>r.observed[name]===stable&&r.selected!==stable).length};
  }
  return {cases:group.length,owners:new Set(group.map(r=>r.slot)).size,selectedErrors:selected,
    selectedRate:rate(selected,group.length),arms};
}

export async function compare(rows,cache) {
  const {items}=oldIndex();
  const originals=new Map(items.map(item=>[item.id,item]));
  const valid=[], counts={};
  const skip=reason=>{counts[reason]=(counts[reason]??0)+1;};
  for(const row of rows) {
    const item=originals.get(row.id);
    assert.ok(item);
    if(row.direct===null)skip('unreviewed');
    else if(row.direct==='unknown')skip('uncertain');
    else if(!row.direct || row.occurrences!==item.u.expected.count)skip('old-disagreement');
    else if(row.selection==='abstain')skip('abstained');
    else valid.push({item,row});
  }
  if(!valid.length)return {screening:counts,paired:0};
  const ts=await compiler(), runtime=await engine(ts);
  const nextFiles=JSON.parse(safeFile(study,'evidence/holdout/next.json',
    '0909fdcd43cfc34532e2a4d1d424d2e1cdd8cf8cfe538397fd716e30be785193')).rows;
  const observations=JSON.parse(safeFile(study,'evidence/holdout/observations.json',
    '13d5557e2fb1b5550e4e4ce8ea9e018dfbd1578841184eb3777afab50c16f6f1'));
  assert.equal(observations.sealHash,'2e49b0b017db3fdc4ebb6f67faee681f85a757e650e707902e4c5e695fb03e7d');
  const baseScores=new Map(observations.results.map(r=>[r.id,r]));
  const pairs=[];
  let old, next, priorKey;
  function view(stage, item, record) {
    const {slot,path}=item.u, dir=resolve(cache,stage,String(slot));
    safeFile(cache,stage+'/'+slot+'/'+record.notice.path,record.notice.sha256);
    const bytes=safeFile(cache,stage+'/'+slot+'/'+path,record.sha256);
    const model=parse(ts,path,bytes);
    return {model,resolve:resolver(runtime,dir,path,model)};
  }
  for(const {item,row} of valid) {
    const {u}=item;
    const observed=baseScores.get(u.id);
    assert.ok(observed.kind==='lexical' && observed.slot===u.slot && observed.edge===u.edge);
    if(observed.status!=='retained'||!['true','false'].includes(observed.value)||
      !treatments.every(name=>typeof observed.allowed?.[name]==='boolean')) {skip('outside-original-main');continue;}
    const identity=u.slot+'\0'+u.path;
    if(identity!==priorKey) {
      old=view('old',item,{notice:item.notice,sha256:u.fileSha256});
      const other=nextFiles.find(r=>r.slot===u.slot);
      const file=other.files.find(f=>f.path===u.path);
      next=view('next',item,{notice:other.notice,sha256:file.sha256});
      priorKey=identity;
    }
    const pair=pairFor(item,old.model);
    const names=row.selection==='file'?[null]:row.anchors.map(([line,col])=>{
      const found=old.model.declarations.filter(d=>d.line===line && d.column===col);
      if (found.length!==1) throw new Error('Submitted location does not identify one old top-level declaration. Check question '+row.id);
      return found[0].name;
    });
    const selected=replay(runtime,item,pair,names,old.resolve,next.resolve);
    if(selected.reason){skip(selected.reason);continue;}
    pairs.push({slot:u.slot,stable:observed.value==='true',selected:selected.allowed,observed:observed.allowed});
  }
  assert.equal(Object.values(counts).reduce((n,c)=>n+c,pairs.length),rows.length);
  return {paired:pairs.length,owners:new Set(pairs.map(r=>r.slot)).size,screening:counts,
    basis:'old-source-selection-on-frozen-structural-labels',stale:differences(pairs,false),extra:differences(pairs,true)};
}

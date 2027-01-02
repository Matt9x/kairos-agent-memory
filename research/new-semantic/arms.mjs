import assert from 'node:assert/strict';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {RUN,EVIDENCE,read,digest,key,hash} from './common.mjs';

assert.equal(digest(resolve(EVIDENCE,'engine.json')),
  'd91e544b1ee3eb09b82bac3d950eb38773ce6d37b221dbc090e4bdd15fb8882c');
const engine=read(resolve(EVIDENCE,'engine.json'));
for(const [file,expected] of Object.entries(engine.files)) {
  assert.ok(/^[a-zA-Z0-9_./-]+$/.test(file) && !file.split('/').includes('..'));
  assert.equal(digest(resolve(RUN,file)),expected);
}
assert.equal(engine.files['guide/examples/review-guide.js'],
  '3fae02edf8a3a044e6cd2d56a7edd50fe3dc794247e1cb59005d4adab67e8418');
assert.equal(engine.files['guide/examples/compiler-suggestions.js'],
  '99d3f0161a1ce742cc6439590b2368978d84aceecadb6ba805238b3233dfd760');
const load=file=>import(pathToFileURL(resolve(RUN,file)));
const {oldAdvisor,resolver,normalization}=await load('research/new-probes/gate.mjs');
const {createDirectReviewAdvisor}=await load('guide/examples/review-guide.js');
const {applyMemoryCommand,explainMemoryEligibility}=await load('dist-test/src/core/memoryCore.js');
export {resolver,normalization};
export const arms=['file','symbol','builtin','compiler','reference','directed'];
const base={scopeId:'old-facts',claimId:'evidence',now:'2026-12-30T00:00:00.000Z'};

function ground(unit,values) {
  const state={scopes:[{id:base.scopeId,state:'active'}],claims:[],
    sources:values.map(source=>({scopeId:base.scopeId,id:source.sourceId,content:source.content,
      sourceDigest:source.digest,sourceVersion:'old',visibility:'active'}))};
  const statement=JSON.stringify({caller:unit.caller,helper:unit.helper,kind:unit.kind,fact:unit.expected});
  const old=applyMemoryCommand(state,{...base,kind:'propose_claim',statement,confirmationPolicy:'grounded',
    sourceVersion:'old',sourceDigest:null,
    sources:state.sources.map(s=>({sourceId:s.id,sourceDigest:s.sourceDigest,sourceVersion:s.sourceVersion}))});
  assert.ok(explainMemoryEligibility(old,base).eligible);
  return old;
}

export function prepare(root,path,text,tree) {
  const advise=oldAdvisor(path,text);
  const directed=createDirectReviewAdvisor();
  const old=resolver(root,path,text,tree.parsed);
  const memo=new Map();
  return unit=>{
    if(!memo.has(unit.edge)) {
      const {sources,suggestions}=advise(unit);
      const focus=unit.helper?directed(sources.symbol[0],text,unit.helper)
        :{status:'abstained',reason:'no-question-helper',suggestedSourceIds:[]};
      if(focus.suggestedSourceIds.length) {
        assert.ok(unit.helper);
        assert.deepEqual(focus.suggestedSourceIds,sources.reference.slice(1));
      }
      const picked=focus.suggestedSourceIds.filter(id=>sources.compiler.includes(id));
      sources.directed=[...sources.symbol,...picked];
      suggestions.directed={status:picked.length?'suggested':'abstained',count:picked.length,
        reason:focus.suggestedSourceIds.length && !picked.length?'baseline-compiler-miss':focus.reason,
        includesClaimHelper:unit.helper?!!picked.length:null};
      const anchors={}, invalid={}, values={};
      for(const arm of arms) {
        const ids=sources[arm];
        const records=ids.map(id=>old(id));
        const stamps=records.map((rec,i)=>[key('source',unit.slot,ids[i]),rec.status,rec.value?.digest??null]);
        anchors[arm]={count:ids.length,stamp:hash(JSON.stringify(stamps))};
        const bad=records.find(rec=>rec.status!=='present');
        if(bad)invalid[arm]='old-'+bad.status;
        else values[arm]=records.map(rec=>rec.value);
      }
      memo.set(unit.edge,{anchors,suggestions,invalid,values});
    }
    const {anchors,suggestions,invalid,values}=memo.get(unit.edge);
    const plan={id:unit.id,anchors,suggestions,invalid};
    const states={};
    for(const arm of arms)if(values[arm])states[arm]=ground(unit,values[arm]);
    return {plan,states};
  };
}

function replay(old,resolveNext) {
  let state=old;
  for(const src of old.sources) {
    const current=resolveNext(src.id).value;
    if(current?.digest===src.sourceDigest)continue;
    state=applyMemoryCommand(state,{kind:'upsert_source',scopeId:base.scopeId,now:base.now,
      source:{id:src.id,content:current?.content??src.content,sourceDigest:current?.digest??src.sourceDigest,
        sourceVersion:current?'next':'old',invalidatedAt:current?null:base.now}});
  }
  const result=explainMemoryEligibility(state,base);
  assert.ok(result.blockers.every(b=>['source-invalidated','source-version-mismatch','source-digest-mismatch'].includes(b.code)));
  return result.eligible;
}

export function evaluate({plan,states},next) {
  const invalid={...plan.invalid}, allowed={};
  for(const arm of arms) {
    if(!states[arm])continue;
    const bad=states[arm].sources.map(s=>next(s.id)).find(rec=>!['present','absent'].includes(rec.status));
    if(bad)invalid[arm]='next-'+bad.status;
    else allowed[arm]=replay(states[arm],next);
  }
  if('directed' in allowed) {
    const same=plan.suggestions.directed.count?'reference':'symbol';
    assert.equal(allowed.directed,allowed[same]);
  }
  return {allowed,invalid};
}

import assert from 'node:assert/strict';
import {existsSync,readFileSync,writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {HERE,reconstruct,key,digest,pins} from './old.mjs';
import {siteInfo} from './probe.mjs';
import {fixed,contrast} from './guard.mjs';

const all=new Map();
const metadata=reconstruct((e,original,materialized)=>{
  const id=key('unique-helper',e.slot,e.file.path,e.helper);
  if(!all.has(id)) {
    const verdict=fixed(e.h,e.checker);
    all.set(id,{id,slot:e.slot,fileSha256:e.file.sha256,offset:e.h.getStart(),edges:[],verdict});
  }
  const h=all.get(id);
  h.edges.push({edge:key('id',e.slot,e.file.path,e.caller,e.helper).slice(0,24),original,materialized,
    arityMatch:siteInfo(e.sites,h.verdict.arity).compatible});
});
const order=(a,b)=>a<b?-1:a>b?1:0;
const rows=[],totals={helpers:all.size,originalCandidates:0,firstChangedByGate:0,unsupported:0,
  explicitTypeConflict:0,scopeRejected:0,guardedReturns:0,gridCombinations:0,lostHelpers:0};
for(const h of all.values()) {
  const {verdict:v,...descriptor}=h;
  totals.gridCombinations+=v.attempted;
  totals.unsupported+=v.unsupported;
  totals.explicitTypeConflict+=v.domainConflict;
  totals.scopeRejected+=v.rejectedByBinding;
  totals.guardedReturns+=v.safe.length;
  if(v.preliminary)totals.originalCandidates++;
  if(!v.safe.length){if(v.preliminary)totals.lostHelpers++;continue;}
  const edges=h.edges.sort((a,b)=>order(a.edge,b.edge));
  const compatible=edges.filter(e=>e.arityMatch);
  const first=v.safe[0];
  const pair=v.closed && compatible.length?contrast(v.safe):null;
  rows.push({...descriptor,representativeEdge:(compatible[0]??edges[0]).edge,
    wholeBodyClosed:v.closed,hasMemberOrCallElsewhere:v.dynamicStructure,
    guardedInputs:v.safe.length,outputsVary:new Set(v.safe.map(t=>t.outputDigest)).size>1,
    first,contrast:pair});
}
rows.sort((a,b)=>a.slot-b.slot||order(a.id,b.id));
const initial=JSON.parse(readFileSync(resolve(HERE,'summary.json'),'utf8'));
assert.equal(totals.gridCombinations,initial.primary.input.attempted);
assert.equal(totals.originalCandidates,initial.primary.accept.any.helpers);
assert.equal(totals.guardedReturns+totals.scopeRejected+totals.explicitTypeConflict,initial.primary.input.successful);
delete totals.firstChangedByGate;
const coverage=items=>({helpers:items.length,edges:items.reduce((n,h)=>n+h.edges.length,0),
  matchingArityEdges:items.reduce((n,h)=>n+h.edges.filter(e=>e.arityMatch).length,0),
  owners:new Set(items.map(h=>h.slot)).size});
const subsets={
  any:coverage(rows),closed:coverage(rows.filter(r=>r.wholeBodyClosed)),
  varies:coverage(rows.filter(r=>r.outputsVary)),closedContrast:coverage(rows.filter(r=>r.contrast)),
  firstExplicitType:coverage(rows.filter(r=>r.first.domain==='primitive-annotation')),
  firstUnresolvedAnnotation:coverage(rows.filter(r=>r.first.domain==='unresolved-annotation')),
  firstUnannotated:coverage(rows.filter(r=>r.first.domain==='unannotated')),
  firstWithNull:coverage(rows.filter(r=>r.first.input.includes(null))),
  allTwelveSupported:coverage(rows.filter(r=>r.guardedInputs===12)),
};
const record={schema:'kairos-helper-old-witness/1',metadata,oldManifest:pins['old.json'],
  originalInterpreter:pins['pure.mjs'],method:Object.fromEntries(['guard.mjs','witness.mjs','probe.mjs','old.mjs']
    .map(name=>[name,digest(readFileSync(resolve(HERE,name)))])),totals,subsets,rows};
const file=resolve(HERE,'witnesses.json'),body=JSON.stringify(record,null,2)+'\n';
if(existsSync(file))assert.equal(digest(readFileSync(file)),digest(body),'frozen probe drift');
else writeFileSync(file,body,{flag:'wx'});
console.log(JSON.stringify({totals,subsets,sha256:digest(body)}));

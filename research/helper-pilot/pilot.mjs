import assert from 'node:assert/strict';
import {existsSync,readFileSync,writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {HERE,pins,reconstruct,key,ts,digest} from './old.mjs';
import {measure,assess,siteInfo,gridSizes} from './probe.mjs';

const helpers=new Map(),edges=[];
const meta=reconstruct((e,original,materialized)=>{
  const slot=e.slot;
  const id=key('unique-helper',slot,e.file.path,e.helper);
  if(!helpers.has(id)) {
    const h=measure(e.h,e.checker);
    const primary=assess(h,false),extended=assess(h,true);
    const fileKey=key('same-file',slot,e.file.sha256,e.h.getStart(),e.h.end);
    const bodyKey=key('same-implementation',slot,digest(e.h.getText()));
    helpers.set(id,{slot,id,fileKey,bodyKey,h,primary,extended});
  }
  const target=helpers.get(id);
  edges.push({slot,target,original,materialized,site:siteInfo(e.sites,target.h.arity)});
});

const all=[...helpers.values()],size=xs=>new Set(xs).size;
const count=(rows,field)=>size(rows.map(r=>r[field]));
const older=edges.filter(e=>e.original);
const originalTargets=new Set(older.map(e=>e.target.id));
const buckets=xs=>{
  const out={};
  for(const x of xs)out[x]=(out[x]??0)+1;
  return Object.fromEntries(Object.entries(out).sort());
};
function cover(list) {
  const group=[...new Set(list.map(e=>e.target))];
  const byOwner=new Map();
  for(const item of group)byOwner.set(item.slot,(byOwner.get(item.slot)??0)+1);
  const density=[...byOwner.values()];
  return {edges:list.length,helpers:group.length,distinctFilePositions:count(group,'fileKey'),
    ownerDedupedDeclarationTexts:count(group,'bodyKey'),owners:byOwner.size,
    ownersWithThreeOrMore:density.filter(n=>n>=3).length,largestOwnerHelperCount:Math.max(0,...density)};
}
function covered(set,mode,feature) {
  return cover(set.filter(e=>e.target[mode][feature]));
}
function method(mode) {
  const eligible=edges.filter(e=>e.target[mode].any);
  const excluded=all.filter(e=>!e[mode].any),rejected=excluded.filter(e=>!e.h.declined.length);
  const signatures=excluded.filter(e=>e.h.declined.length);
  const extra=eligible.filter(e=>!e.original);
  const classes=['empty','number','string','boolean','null','mixed'];
  const groups={};
  const inputs=all.flatMap(item=>item[mode].attempted);
  const outputs=inputs.filter(t=>t.ok);
  for(const type of classes) {
    const attempted=inputs.filter(t=>t.category===type);
    const success=attempted.filter(t=>t.ok);
    const match=edges.filter(e=>e.target[mode].ok.some(t=>t.category===type));
    groups[type]={attempted:attempted.length,accepted:success.length,...cover(match),
      returnType:buckets(success.map(x=>x.kind)),explicitMismatch:success.filter(x=>x.mismatch).length};
  }
  const features=['any','varies','closedAny','closedVaries','withinDomain','usable','domainSensitive',
    'homogeneous','typed','noNull','allSuccess','unsupportedOnly','onlyNull','onlyMismatch','onlyEcho'];
  const accept=Object.fromEntries(features.map(f=>[f,covered(edges,mode,f)]));
  const witness=eligible.filter(e=>e.target[mode].ok.some(t=>e.site.observed.has(t.id)));
  const reason=h=>{
    if(h.declined.length)return 'signature';
    if(!h.flags.length)return 'noSuccessfulInputDespiteClosedStructure';
    for(const tag of ['callOrConstructor','memberAccess','loop','mutableOrAssignment','complexBinding',
                      'aggregate','nonlocalReference','otherOperator','throwOrTry','switch','otherSyntax'])
      if(h.flags.includes(tag))return tag;
    return 'otherStructure';
  };
  const primaryReason=buckets(excluded.map(t=>reason(t.h)));
  assert.equal(Object.values(primaryReason).reduce((a,b)=>a+b,0),excluded.length);
  return {accept,overlap:{
    alsoOriginal:cover(eligible.filter(e=>e.original)),newEdges:cover(extra),
    newTargets:cover(extra.filter(e=>!originalTargets.has(e.target.id))),
    originalOnly:cover(older.filter(e=>!e.target[mode].any)),
    union:cover(edges.filter(e=>e.original||e.target[mode].any)),
    notMaterializedInOldTable:cover(eligible.filter(e=>!e.materialized)),
    gainedOverPrimary:cover(eligible.filter(e=>!e.target.primary.any)),
  },calls:{
    compatibleArity:cover(eligible.filter(e=>e.site.compatible)),
    witnessedLiteral:cover(witness),witnessedLiteralPositiveArity:cover(witness.filter(e=>e.target.h.arity)),
    closedWithinDomainArity:cover(eligible.filter(e=>e.site.compatible&&e.target[mode].usable)),
    closedWithinDomainByDeclaredType:cover(eligible.filter(e=>e.site.compatible&&e.target[mode].usable&&e.target[mode].typed)),
    homogeneousArity:cover(eligible.filter(e=>e.site.compatible&&e.target[mode].homogeneous)),
  },input:{attempted:inputs.length,successful:outputs.length,groups,
    acceptedTypes:buckets(outputs.map(t=>t.kind)),acceptedArities:buckets(all.filter(t=>t[mode].any).map(t=>t.h.arity)),
    typeChecked:outputs.filter(t=>t.checked).length,explicitMismatch:outputs.filter(t=>t.mismatch).length,
    hasNull:outputs.filter(t=>t.containsNull).length},
    rejection:{uniqueHelpers:excluded.length,signature:signatures.length,afterSignature:rejected.length,
      signatureFeatures:buckets(signatures.flatMap(t=>t.h.declined)),
      structuralFeaturesAfterSignature:buckets(rejected.flatMap(t=>t.h.flags)),
      structuralFeaturesAccepted:buckets(all.filter(t=>t[mode].any).flatMap(t=>t.h.flags)),
      firstByDiagnosticPriority:primaryReason}};
}
const report={
  schema:'kairos-old-only-helper-feasibility/1',node:process.version,typescript:ts.version,
  pins,methods:Object.fromEntries(['DESIGN.zh-CN.md','old.mjs','probe.mjs','pilot.mjs']
    .map(f=>[f,digest(readFileSync(resolve(HERE,f)))])),
  gridSizes,selection:meta,denominator:cover(edges),oldBaseline:cover(older),
  signatureEligible:cover(edges.filter(e=>!e.target.h.declined.length)),
  structurallyClosed:cover(edges.filter(e=>e.target.h.closed)),
  materialized:cover(edges.filter(e=>e.materialized)),
  callSites:{matchingArity:cover(edges.filter(e=>e.site.compatible)),
    allPrimitiveLiterals:cover(edges.filter(e=>e.site.observed.size)),
    literalAndPositiveArity:cover(edges.filter(e=>e.target.h.arity&&e.site.observed.size))},
  primary:method('primary'),extended:method('extended'),
};
assert.equal(report.denominator.owners,69);
assert.equal(report.denominator.helpers,917);
assert.equal(report.denominator.edges,1187);
assert.ok(report.extended.accept.any.helpers>=report.primary.accept.any.helpers);
const dest=resolve(HERE,'summary.json'),content=JSON.stringify(report,null,2)+'\n';
if(existsSync(dest))assert.equal(digest(readFileSync(dest)),digest(content),'summary drift');
else writeFileSync(dest,content,{flag:'wx'});
console.log(JSON.stringify({hash:digest(content),denominator:report.denominator,baseline:report.oldBaseline,
   primary:report.primary.accept.any,extended:report.extended.accept.any,
   strict:report.extended.calls.closedWithinDomainArity}));

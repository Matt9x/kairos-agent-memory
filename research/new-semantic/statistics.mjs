import assert from 'node:assert/strict';
import {resolve} from 'node:path';
import {DIR,EVIDENCE,HERE,inc,design,digest,read,lock} from './common.mjs';
const names=['file','symbol','builtin','compiler','reference','directed'];
const measures=['stale','extra'];
const baseline={stale:'symbol',extra:'file'};
const p=(n,d)=>d?n/d:null;
const armObject=fn=>Object.fromEntries(names.map(a=>[a,fn(a)]));
const metricObject=fn=>Object.fromEntries(measures.map(m=>[m,fn(m)]));
const valid=r=>r.value==='false'||r.value==='true';
const comparable=r=>valid(r) && names.every(a=>typeof r.allowed?.[a]==='boolean');
const retained=r=>r.status==='retained';
const err=(r,a)=>r.value==='false'?r.allowed[a]:!r.allowed[a];
const owners=rows=>new Set(rows.map(r=>r.slot)).size;
function countBy(rows,field) {
  const counts={};
  for(const r of rows)inc(counts,r[field]);
  return counts;
}
function tally(rows) {
  const tally={denominator:metricObject(()=>0),errors:metricObject(()=>armObject(()=>0))};
  for(const r of rows) {
    const metric=r.value==='false'?'stale':'extra';
    tally.denominator[metric]++;
    for(const arm of names)if(err(r,arm))tally.errors[metric][arm]++;
  }
  return tally;
}
function cluster(rows) {
  const groups=new Map();
  for(const row of rows) {
    if(!groups.has(row.slot))groups.set(row.slot,[]);
    groups.get(row.slot).push(row);
  }
  return [...groups.entries()].map(([slot,group])=>({slot,...tally(group)}));
}
function stats(t,m,a) {
  const e=t.errors[m], n=t.denominator[m], b=e[baseline[m]];
  return {rate:p(e[a],n),absoluteGainPP:p(100*(b-e[a]),n),
    relativeReduction:p(b-e[a],b),gapToReferencePP:p(100*(e[a]-e.reference),n)};
}
function percentile(sorted,f) {
  if(!sorted.length)return null;
  const i=f*(sorted.length-1), j=Math.floor(i);
  return sorted[j]+(i-j)*(sorted[Math.ceil(i)]-sorted[j]);
}
function bounds(ns) {
  ns.sort((a,b)=>a-b);
  return {lo:percentile(ns,.025),hi:percentile(ns,.975),valid:ns.length};
}

export function bootstrap(clusters,rounds=design.bootstrap.replicates) {
  let state=design.bootstrap.seed>>>0;
  const random=()=>{
    state^=state<<13;state^=state>>>17;state^=state<<5;
    return (state>>>0)/4294967296;
  };
  const draws=metricObject(()=>armObject(()=>({rate:[],absoluteGainPP:[],relativeReduction:[],gapToReferencePP:[]})));
  if(clusters.length)for(let b=0;b<rounds;b++) {
    const sample=tally([]);
    for(let i=0;i<clusters.length;i++) {
      const c=clusters[Math.floor(random()*clusters.length)];
      for(const m of measures) {
        sample.denominator[m]+=c.denominator[m];
        for(const a of names)sample.errors[m][a]+=c.errors[m][a];
      }
    }
    for(const m of measures)for(const a of names) {
      const point=stats(sample,m,a);
      for(const k in point)if(point[k]!=null)draws[m][a][k].push(point[k]);
    }
  }
  for(const m of measures)for(const a of names)for(const k in draws[m][a])
    draws[m][a][k]=bounds(draws[m][a][k]);
  return draws;
}

export function summary(rows,rounds=design.bootstrap.replicates) {
  assert.ok(rows.every(comparable));
  const t=tally(rows), groups=cluster(rows),ci=bootstrap(groups,rounds);
  return {n:rows.length,owners:groups.length,metrics:metricObject(m=>({
    denominator:t.denominator[m],owners:groups.filter(g=>g.denominator[m]).length,
    baselineErrorOwners:groups.filter(g=>g.errors[m][baseline[m]]).length,
    arms:armObject(a=>({errors:t.errors[m][a],...stats(t,m,a),ci:ci[m][a]})),
  }))};
}

function aggregateEdges(rows) {
  const grouped=new Map();
  for(const row of rows) {
    const prev=grouped.get(row.edge);
    if(prev) {
      assert.deepEqual(prev.allowed,row.allowed,'all facts on an edge must use identical anchors');
      if(row.value==='false')prev.value='false';
    } else grouped.set(row.edge,{...row});
  }
  return [...grouped.values()];
}

function audit(rows) {
  const input=rows.filter(valid);
  const paired=rows.filter(comparable);
  const missing=rows.length-paired.length;
  const t=tally(paired);
  return {frozen:rows.length,owners:owners(rows),status:countBy(rows,'status'),value:countBy(rows,'value'),
    known:input.length,paired:paired.length,pairedRate:p(paired.length,rows.length),unpaired:missing,
    knownButUnpaired:input.length-paired.length,
    invalid:armObject(a=>{
      const bad={};
      for(const r of rows)if(r.invalid?.[a])inc(bad,r.invalid[a]);
      return bad;
    }),
    separateArmCoverage:armObject(a=>{
      const rows=input.filter(row=>typeof row.allowed?.[a]==='boolean');
      const yes=rows.filter(r=>r.value==='true'),no=rows.filter(r=>r.value==='false');
      return {known:rows.length,flipped:no.length,stale:no.filter(r=>err(r,a)).length,
        stillTrue:yes.length,extra:yes.filter(r=>err(r,a)).length};
    }),
    // Add every unknown and failed pair to either denominator, separately.
    // Correlations and known partial information can only narrow these outer bands.
    extremeBounds:metricObject(m=>armObject(a=>{
      const n=t.denominator[m],e=t.errors[m][a],b=t.errors[m][baseline[m]];
      return {rate:[p(e,n+missing),p(e+missing,n+missing)],
        relativeReduction:a===baseline[m]?[b?0:null,b?0:null]:
          [p(b-e-missing,b),p(b+missing-e,b+missing)]};
    }))};
}

function regression(rows) {
  return armObject(a=>{
    const out={addedStale:0,addedExtra:0,preventedStale:0,preventedExtra:0};
    for(const row of rows) {
      if(err(row,a)===err(row,'symbol'))continue;
      const key=(err(row,a)?'added':'prevented')+(row.value==='true'?'Extra':'Stale');
      out[key]++;
    }
    return out;
  });
}

function assess(main,extended,neighbors,attrition) {
  return armObject(a=>{
    const stops=[];
    if(main.owners<design.registeredMinimum.sampledHoldoutRepos)stops.push('owner-count');
    for(const m of measures) {
      const target=m==='stale'?design.registeredMinimum.staleReduction:design.registeredMinimum.extraReduction;
      const row=main.metrics[m],arm=row.arms[a];
      if(row.baselineErrorOwners<5)stops.push(m+'-concentrated-baseline');
      if(arm.relativeReduction==null || arm.relativeReduction<target)stops.push(m+'-point');
      if(arm.ci.relativeReduction.lo==null || arm.ci.relativeReduction.lo<target)stops.push(m+'-interval');
      const sensitivity=extended.metrics[m].arms[a].relativeReduction;
      if(sensitivity==null || sensitivity<target)stops.push(m+'-deletion-sensitivity');
      const adverse=attrition.extremeBounds[m][a].relativeReduction[0];
      if(adverse==null || adverse<target)stops.push(m+'-attrition-bound');
    }
    if(neighbors[a].addedStale || neighbors[a].addedExtra)stops.push('neighbor-regression');
    return {stops,lexicalThresholdsOnly:stops.length===0};
  });
}

export function report(rows,plan,rounds=design.bootstrap.replicates) {
  const plans=new Map(plan.plans.map(p=>[p.id,p]));
  assert.deepEqual(rows.map(r=>r.id),[...plans.keys()]);
  const lexical=rows.filter(r=>r.kind==='lexical'), main=lexical.filter(r=>retained(r)&&comparable(r));
  const extended=lexical.filter(comparable), behavior=rows.filter(r=>r.kind==='behavior');
  const neighbors=rows.filter(r=>r.kind==='neighbor'), near=neighbors.filter(comparable);
  const aggregate=aggregateEdges(main);
  const result={
    screening:plan.selection.reduce((o,item)=>{
      if(item.excluded)inc(o,'archiveExcluded');
      else for(const [k,v] of Object.entries(item.counts))inc(o,k,v);
      return o;
    },{}),
    coverage:{lexical:audit(lexical),behavior:audit(behavior),neighbor:audit(neighbors)},
    main:summary(main,rounds),unchangedCaller:summary(main.filter(r=>r.callerUnchanged),rounds),
    byEdge:summary(aggregate,rounds),includingDeletion:summary(extended,rounds),
    byType:Object.fromEntries(['member','call','guard','return'].map(kind=>
      [kind,summary(main.filter(r=>r.type===kind),rounds)])),
    behavior:summary(behavior.filter(r=>retained(r)&&comparable(r)),rounds),
    behaviorWithDeletion:summary(behavior.filter(comparable),rounds),
    neighbor:summary(near,rounds),neighborVsSymbol:regression(near),
    ownerCounts:cluster(main),
    suggestionsByPairedEdge:Object.fromEntries(['builtin','compiler','directed'].map(name=>{
      const values=aggregate.map(r=>plans.get(r.id).suggestions[name]);
      return [name,{total:values.length,includesTarget:values.filter(item=>item.includesClaimHelper).length,
        suggestedSources:values.reduce((n,item)=>n+item.count,0),statuses:countBy(values,'status')}];
    })),
  };
  result.decision=assess(result.main,result.includingDeletion,result.neighborVsSymbol,result.coverage.lexical);
  return result;
}

if(process.argv[1] && resolve(process.argv[1])===resolve(HERE,'statistics.mjs')) {
  const sealFile=resolve(DIR,'seal.json'), obsFile=resolve(DIR,'observations.json');
  const obs=read(obsFile),seal=read(sealFile),planFile=resolve(DIR,'plans.json');
  assert.equal(obs.sealHash,digest(sealFile));
  assert.equal(seal.additional['statistics.mjs'],digest(resolve(HERE,'statistics.mjs')));
  assert.equal(seal.planHash,digest(planFile));
  const outcome=report(obs.results,read(planFile));
  const finalHash=lock(resolve(EVIDENCE,'summary.json'),{
    schema:'kairos/m6-helper-facts-report/1',observationsHash:digest(obsFile),bootstrap:design.bootstrap,...outcome});
  console.log('summary',finalHash);
  for(const name of ['main','unchangedCaller','byEdge','includingDeletion','behavior','neighbor']) {
    const s=outcome[name];
    console.log(name,'owners',s.owners,'n',s.n,'flips',s.metrics.stale.denominator,
      'false allowed',names.map(a=>s.metrics.stale.arms[a].errors).join('/'),
      'true blocked',names.map(a=>s.metrics.extra.arms[a].errors).join('/'));
  }
}

import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,unlinkSync,rmdirSync} from 'node:fs';
import {resolve} from 'node:path';
import {CACHE,hash,key} from './common.mjs';
import {select,model,relation,truth} from './facts.mjs';
import {runPure} from './pure.mjs';
import {prepare,evaluate,resolver,arms} from './arms.mjs';
import {report,summary} from './statistics.mjs';

const file='fixture.ts';
const before=[
  'function limit(x) { if (x === 0) return 2; return x + 1; }',
  'function quota(n) { return limit(n); }',
  'function tag(v) { return v.title; }',
  'function alias(a) { return tag(a); }',
  'function color() { return "red"; }',
].join('\n');
const old=model(file,before);
function withFile(text,fn) {
  const dir=mkdtempSync(resolve(CACHE,'case-'));
  const p=resolve(dir,file);
  writeFileSync(p,text,{flag:'wx'});
  try{return fn(dir);}finally{unlinkSync(p);rmdirSync(dir);}
}
const units=withFile(before,dir=>select(0,[{path:file,sha256:hash(before)}],dir).units);
assert.equal(units.filter(u=>u.kind==='neighbor').length,1);
const lexical=units.find(u=>u.expected.type==='return' && u.helper==='limit');
const branch=units.find(u=>u.expected.type==='guard');
const member=units.find(u=>u.expected.type==='member');
const behavior=units.find(u=>u.kind==='behavior');
assert.ok(lexical && member && branch && behavior);
for(const unit of units)assert.equal(truth(old,unit).value,'true');
const change=before.replace('return 2','return 3');
assert.equal(truth(model(file,change),lexical).value,'false');
assert.equal(truth(model(file,change),behavior).value,'false');
assert.equal(truth(model(file,change),branch).value,'true');
assert.equal(truth(model(file,before.replace('v.title','v.caption')),member).value,'false');
assert.equal(truth(model(file,before.replace('v.title','v["title"]')),member).value,'true');
assert.equal(truth(model(file,before.replace('v.title','v.title + v.title')),member).value,'false');
assert.equal(truth(model(file,before.replace('v.title','v.title /* v.title */')),member).value,'true');
assert.equal(truth(model(file,before.replace('return v.title;','function i(){return v.title;} return 0;')),member).value,'false');
assert.equal(truth(model(file,before.replace('=== 0','!== 0')),branch).value,'false');
assert.equal(truth(model(file,before.replace('return 2','return 1+1')),behavior).value,'true');
assert.equal(truth(model(file,before.replace('return 2','return imported(x)')),behavior).value,'unknown-outside-interpreter');
assert.equal(truth(model(file,before.replace('return limit(n)','return 3')),lexical).status,'missing-edge');
assert.equal(truth(model(file,before.replace('quota(n)','quota(n,limit)')),lexical).status,'missing-edge');
assert.equal(truth(model(file,before.replace('return limit(n)','return () => limit(n)')),lexical).status,'missing-edge');
assert.equal(truth(model(file,before.replace('limit(n)','limit?.(n)')),lexical).status,'missing-edge');
assert.equal(truth(model(file,before.replace('function limit','function other')),lexical).status,'missing-helper');
assert.equal(truth(model(file,before+'\nfunction limit(n){return 0;}'),lexical).value,'unknown-ambiguous');
assert.equal(truth(model(file,'function ( '),lexical).value,'unknown-parse');
assert.equal(relation(old,'alias','tag'),'retained');

for(const value of ['new Date()','x.trim()','Math.abs(x)','window.x','{a:x}','[x]',
      '1/0','x++','x=3','x[0]','function(){return 1;}','limit(x)']) {
  const t=model(file,before.replace('return 2','return '+value));
  assert.equal(runPure(t.declarations.get('quota'),t.declarations.get('limit'),[0],t.checker),null);
}
const marker=key('constant',0);
assert.notEqual(marker,key('constant',1));
const prepared=withFile(before,dir=>prepare(dir,file,before,old)(lexical));
assert.deepEqual(prepared.plan.invalid,{});
assert.equal(prepared.plan.suggestions.directed.count,1);
function replay(text) {
  return withFile(text,dir=>evaluate(prepared,resolver(dir,file,text,model(file,text).parsed)).allowed);
}
assert.ok(Object.values(replay(before)).every(Boolean));
assert.deepEqual(replay(change),{file:false,symbol:true,builtin:false,compiler:false,reference:false,directed:false});
assert.deepEqual(replay(before.replace('red','blue')),
  {file:false,symbol:true,builtin:true,compiler:true,reference:true,directed:true});
assert.deepEqual(evaluate(prepared,()=>({status:'absent',value:null})).allowed,
  Object.fromEntries(arms.map(arm=>[arm,false])));
assert.equal(Object.keys(evaluate(prepared,()=>({status:'wrong-span'})).invalid).length,arms.length);
console.log('Synthetic structural, interpreter and six-arm fixture checks passed');

const a=replay(change), b=replay(before.replace('red','blue'));
const artificial=[
  {id:'a',edge:'1',slot:10,kind:'lexical',type:'guard',status:'retained',value:'false',allowed:a},
  {id:'b',edge:'1',slot:10,kind:'lexical',type:'member',status:'retained',value:'true',allowed:a},
  {id:'c',edge:'2',slot:20,kind:'lexical',type:'call',status:'retained',value:'true',allowed:b},
  {id:'d',edge:'3',slot:30,kind:'lexical',type:'return',status:'missing-edge',value:'false',allowed:b},
  {id:'e',edge:'4',slot:40,kind:'lexical',type:'return',status:'unknown-parse',value:'unknown-parse'},
];
const plan={selection:[],plans:artificial.map(r=>({id:r.id,suggestions:prepared.plan.suggestions}))};
const stats=report(artificial,plan,100);
assert.equal(stats.main.n,3);
assert.equal(stats.main.owners,2);
assert.equal(stats.byEdge.n,2);
assert.equal(stats.byEdge.metrics.stale.denominator,1);
assert.equal(stats.includingDeletion.n,4);
assert.equal(stats.main.metrics.stale.arms.symbol.errors,1);
assert.equal(stats.main.metrics.stale.arms.directed.relativeReduction,1);
assert.equal(stats.main.metrics.extra.arms.compiler.relativeReduction,.5);
assert.equal(stats.main.metrics.extra.arms.compiler.absoluteGainPP,50);
assert.equal(stats.behavior.metrics.stale.arms.file.rate,null);
assert.equal(stats.coverage.lexical.unpaired,1);
assert.deepEqual(stats.coverage.lexical.extremeBounds.stale.directed.rate,[1/3,2/3]);
assert.ok(stats.main.metrics.stale.arms.directed.ci.relativeReduction.valid<100);
assert.equal(summary([artificial[2]],25).metrics.stale.arms.directed.relativeReduction,null);
assert.deepEqual(summary(artificial.slice(0,3),100),stats.main);
console.log('Synthetic cluster, attrition, deletion, edge deduplication and undefined-rate checks passed');

import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {resolve} from 'node:path';
import {HERE,CACHE,EVIDENCE,DIR,PREVIOUS,design,digest,read,lock,inc,pins,ts,directoryHashes} from './common.mjs';
import {checked} from '../new-probes/contract.mjs';
import {select,model,truth} from './facts.mjs';
import {resolver,prepare,evaluate,normalization} from './arms.mjs';

const mode=process.argv[2];
assert.ok(['freeze','score','seal'].includes(mode));
const releaseFile=resolve(EVIDENCE,'releases.json'),releaseHash=digest(releaseFile),cohort=read(releaseFile);
assert.equal(releaseHash,'095166ffa9ef58e593766ef54fc3c5a744c27621d39f508675ada4388254ab84');
assert.deepEqual(cohort.rows.map(x=>x.package),design.holdout);
const blocked=new Set(cohort.exclusions.owners);
for(const [i,r] of cohort.rows.entries()) {
  assert.equal(i,r.slot);
  if(!r.excluded) {
    assert.equal(r.old.repository,r.next.repository);
    assert.ok(!blocked.has(r.old.repository.split('/')[0]));
    assert.ok(Date.parse(r.old.published)<Date.parse(design.oldBefore));
    assert.ok(Date.parse(r.next.published)<Date.parse(design.nextBefore));
    assert.ok(Date.parse(r.old.published)<Date.parse(r.next.published));
    assert.notEqual(r.old.gitHead,r.next.gitHead);
    for(const v of [r.old,r.next]) {
      assert.match(v.gitHead,/^[a-f0-9]{40}$/);
      assert.match(v.integrity,/^sha512-[a-zA-Z0-9+/]{86}==$/);
      assert.ok(design.licenses.includes(v.license));
    }
  }
  for(const era of ['old','next'])if(r[era]?.repository)blocked.add(r[era].repository.split('/')[0]);
}

function input(stage) {
  const snapshot=read(resolve(DIR,stage+'.json'));
  assert.equal(snapshot.releaseLockSha256,releaseHash);
  assert.equal(snapshot.stage,stage);
  assert.equal(snapshot.split,'holdout');
  assert.deepEqual(snapshot.rows.map(r=>r.slot),cohort.rows.filter(r=>!r.excluded).map(r=>r.slot));
  for(const r of snapshot.rows) {
    const release=cohort.rows[r.slot];
    assert.equal(r.package,release.package);
    if(r.excluded)continue;
    assert.equal(r.receivedSha256,r.archiveSha256);
    assert.equal(r.license,release[stage].license);
    checked(resolve(CACHE,stage,''+r.slot),r.notice);
    assert.equal(new Set(r.files.map(f=>f.path)).size,r.files.length);
  }
  return snapshot.rows;
}
const env={
  candidate:design.candidate,normalization,node:process.version,ts:ts.version,pins,releaseHash,
  oldHash:digest(resolve(DIR,'old.json')),engineHash:digest(resolve(EVIDENCE,'engine.json')),
  scripts:directoryHashes(HERE,['stage.py','engine.mjs','common.mjs','facts.mjs','pure.mjs','arms.mjs','evaluate.mjs']),
  shared:directoryHashes(PREVIOUS,['registry.py','snapshots.py','contract.mjs','gate.mjs']),
};
assert.equal(env.oldHash,'87f4d04dad8b4325b9c9d0a3077fe9c5e4bdc14d6558237a2fcfe4dc613f673c');
assert.equal(env.engineHash,'d91e544b1ee3eb09b82bac3d950eb38773ce6d37b221dbc090e4bdd15fb8882c');
const blindFile=resolve(DIR,'blind.json'),planFile=resolve(DIR,'plans.json'),sealFile=resolve(DIR,'seal.json');
if(mode!=='freeze') {
  assert.ok(existsSync(blindFile) && existsSync(planFile));
  const {plans,selection,blindHash,...oldEnv}=read(planFile);
  assert.deepEqual(oldEnv,env);
  assert.equal(blindHash,digest(blindFile));
  if(mode==='score')assert.ok(existsSync(sealFile),'seal before scoring');
  const sum=lock(sealFile,{...env,blindHash,planHash:digest(planFile),nextHash:digest(resolve(DIR,'next.json')),
    additional:directoryHashes(HERE,['tests.mjs','statistics.mjs'])});
  console.log('sealed',sum);
}

function nextView(slot,path,record) {
  const root=resolve(CACHE,'next',String(slot));
  const f=record.files?.find(file=>file.path===path);
  const missing=record.excluded||record.missing?.[path];
  assert.ok(Boolean(f)!==Boolean(missing),'must have verified bytes or explicit absence');
  if(missing==='absent-path')return {absent:true,resolveNext:()=>({status:'absent',value:null})};
  if(missing)return {error:'unknown-'+missing};
  const text=checked(root,f),tree=model(path,text);
  if(!tree)return {error:'unknown-parse'};
  return {text,tree,resolveNext:resolver(root,path,text,tree.parsed)};
}
function score(u,oldTree,oldText,prepared,next) {
  const row={id:u.id,slot:u.slot,edge:u.edge,kind:u.kind,type:u.expected.type??'io'};
  if(next.error)return {...row,status:next.error,value:next.error,invalid:prepared.plan.invalid};
  const label=next.absent?{status:'absent-path',value:'false'}:truth(next.tree,u);
  const before=oldTree.parsed.fns.get(u.caller),after=next.tree?.parsed.fns.get(u.caller);
  const callerUnchanged=!!after && oldText.slice(before.start,before.end)===next.text.slice(after.start,after.end);
  return {...row,...label,callerUnchanged,...evaluate(prepared,next.resolveNext)};
}

if(mode!=='seal') {
  const selection=[],units=[],plans=[],results=[],counts={};
  const old=input('old');
  const next=mode==='score'?new Map(input('next').map(row=>[row.slot,row])):null;
  for(const [i,row] of old.entries()) {
    const {slot}=row;
    if(row.excluded){selection.push({slot,excluded:row.excluded});continue;}
    const root=resolve(CACHE,'old',String(slot));
    const collected=select(slot,row.files,root);
    selection.push({slot,counts:collected.counts});
    for(const path of new Set(collected.units.map(u=>u.path))) {
      const oldText=checked(root,row.files.find(f=>f.path===path));
      const oldTree=model(path,oldText);
      const prepareOld=prepare(root,path,oldText,oldTree);
      const current=next && nextView(slot,path,next.get(slot));
      for(const unit of collected.units.filter(u=>u.path===path)) {
        assert.deepEqual(truth(oldTree,unit),{status:'retained',value:'true'},'old claim failed independent check');
        const {caller,helper,...blind}=unit;
        units.push(blind);
        const prepared=prepareOld(unit);
        plans.push(prepared.plan);
        inc(counts,unit.kind);
        if(next)results.push(score(unit,oldTree,oldText,prepared,current));
      }
    }
    if(i%25===0)console.log('processed',i+1,'of',old.length);
  }
  assert.equal(new Set(units.map(u=>u.id)).size,units.length);
  const blindHash=lock(blindFile,{schema:'kairos/m6-helper-facts-old/1',units});
  const planHash=lock(planFile,{...env,blindHash,selection,plans});
  console.log(JSON.stringify({mode,counts,owners:new Set(units.map(u=>u.slot)).size,blindHash,planHash}));
  if(next) {
    assert.equal(results.length,units.length);
    const sum=lock(resolve(DIR,'observations.json'),{sealHash:digest(sealFile),results});
    console.log('observations',sum);
  }
}

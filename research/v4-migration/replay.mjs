// Offline disk migration drill. All inputs that can execute are either authored fixtures or pinned Kairos modules.
import assert from 'node:assert/strict';
import { constants, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { git, isolate, runtime } from './runtime.mjs';
import { subjects, affected, controls, sources, sha, statement, observations } from './fixtures.mjs';

const here=fileURLToPath(new URL('.',import.meta.url));
const ids=items=>items.map(s=>s.id).sort();
const all=ids(subjects), stable=ids(controls), challenged=ids(affected);
let phase='initialization';

async function drill(first,second) {
  const temp=resolve(here,'cache');
  mkdirSync(temp,{recursive:true});
  const folder=mkdtempSync(resolve(temp,'drill-'));
  isolate(folder);
  phase='verified-builds';
  const {engines, result, differing}=await runtime(folder,first,second);
  phase='independent-behavior';
  const behavior=observations();
  const repoRoot=resolve(folder,'synthetic');
  mkdirSync(repoRoot);
  const file=resolve(repoRoot,'fixture.js');
  const change=stage=>writeFileSync(file,sources[stage]);
  const db=name=>resolve(folder,name+'.sqlite');
  const digest=path=>sha(readFileSync(path));
  const copyClosed=(from,to)=>{
    const source=db(from), dest=db(to);
    assert.ok(!existsSync(source+'-wal') && !existsSync(source+'-journal'));
    copyFileSync(source,dest,constants.COPYFILE_EXCL);
    assert.equal(digest(dest),digest(source));
  };
  phase='synthetic-git';
  git(repoRoot,'init','--quiet','--template=','--initial-branch=synthetic');
  change('initial');
  git(repoRoot,'add','--','fixture.js');
  git(repoRoot,'-c','commit.gpgSign=false','commit','--no-gpg-sign','-qm','Initial synthetic declaration set');
  const head=git(repoRoot,'rev-parse','HEAD').trim();

  let ticks=0;
  const now=()=>new Date(Date.UTC(2026,11,1,1,0,ticks++)).toISOString();
  async function open(version,name,callback) {
    const s=new engines[version]({ repoRoot, dbPath:db(name), scopeId:'migration-sandbox', requireReview:true, now });
    try {
      assert.equal(s.dbPath,db(name));
      await callback(s);
      assert.equal(s.store.db.prepare('PRAGMA quick_check').get().quick_check,'ok');
    } finally { s.close(); }
  }
  const claims=s=>subjects.map(item=>s.inspect(item.id).claim);
  const counts=s=>subjects.map(item=>s.store.readClaimReviews(s.scopeId,item.id).length);
  const noReviews=subjects.map(()=>0), reviewedOnce=subjects.map(x=>Number(x.mutable));
  const request=(item,stage)=>({claimId:item.id,statement:statement(item,stage),sources:[item.source]});
  const checkpoints=[];
  async function observe(s,name,accepted,stage,options={}) {
    phase=name;
    const result=await s.recall({query:'boundarycheck',limit:20,...options});
    const received=result.hits.map(h=>h.claimId).sort();
    const hints=result.staleHints.map(h=>h.claimId).sort();
    assert.deepEqual(received,accepted);
    assert.deepEqual(hints,all.filter(id=>!accepted.includes(id)));
    const basis=options.autoSync===false?'stored_projection':'workspace_sync';
    assert.equal(result.observation.basis,basis);
    for(const item of subjects) {
      const record=s.inspect(item.id);
      assert.equal(record.claim.statement,statement(item,stage));
      assert.equal(s.explain(item.id).eligible,accepted.includes(item.id));
    }
    for (const hint of result.staleHints) {
      assert.ok(!Object.hasOwn(hint,'statement') && !Object.hasOwn(hint,'content'));
    }
    checkpoints.push({name,basis,affectedHits:received.filter(id=>challenged.includes(id)).length,
      stableHits:received.filter(id=>stable.includes(id)).length,blocked:hints.length});
    return result;
  }
  const failures={};
  async function reject(s,item,attempt,expected,params) {
    const commandId=attempt+'-'+item.id;
    await assert.rejects(s.reconcile({...params,mode:'refresh',commandId}),{code:expected});
    for(const step of ['edit','confirm'])
      assert.equal(s.store.lookupMemoryCommand({scopeId:s.scopeId,commandId:commandId+':'+step}),undefined);
    failures[expected]=(failures[expected]??0)+1;
  }

  const tokens=new Map();
  let originals, revised;
  phase='v3-initial-write';
  await open('v3','active',async s=>{
    for(const item of subjects) {
      const ok=await s.remember({...request(item,'initial'),commandId:'seed-'+item.id});
      assert.equal(ok.eligible,true);
    }
    await observe(s,'v3-original',all,'initial');
    for(const item of affected) {
      const review=await s.reconcile({...request(item,'initial'),mode:'review'});
      assert.match(review.reviewId,/^review-v1-[0-9a-f]{64}$/);
      tokens.set(item.id,review.reviewId);
    }
    originals=claims(s);
    assert.deepEqual(counts(s),noReviews);
  });
  copyClosed('active','pristine');
  const pristineHash=digest(db('pristine'));
  change('changed');
  await open('v3','active',async s=>{
    await observe(s,'v3-after-effective-edit',all,'initial');
    assert.deepEqual(s.status().lastSync.driftedClaimIds,[]);
    assert.deepEqual(claims(s),originals);
    for(const [i,item] of subjects.entries()) {
      const current=s.syncer.observeSources([item.source])[0];
      assert.equal(current.sourceDigest,originals[i].sources[0].sourceDigest);
    }
    for (const item of affected)
      assert.equal((await s.reconcile({...request(item,'initial'),mode:'review'})).reviewId,tokens.get(item.id));
  });
  await open('v4','active',async s=>{
    await observe(s,'v4-before-sync',all,'initial',{autoSync:false});
    await observe(s,'v4-after-sync',stable,'initial');
    assert.equal(s.status().lastSync.removedSources,affected.length);
    assert.deepEqual(s.status().lastSync.driftedClaimIds.slice().sort(),challenged);
    assert.deepEqual(claims(s),originals);
    phase='v4-unavailable-rejections';
    for(const item of affected) {
      assert.equal(s.syncer.observeSources([item.source])[0],null);
      await reject(s,item,'unavailable','SOURCE_UNAVAILABLE',{...request(item,'initial'),reviewId:tokens.get(item.id)});
    }
    assert.deepEqual(counts(s),noReviews);
    assert.deepEqual(claims(s),originals);
  });
  await open('v4','active',async s=>{
    await observe(s,'v4-reopen-same-edit',stable,'initial');
    assert.equal(s.status().lastSync.removedSources,0);
    change('corrected');
    await observe(s,'v4-unambiguous-before-review',stable,'initial');
    assert.deepEqual(claims(s),originals);
    phase='v4-old-review-conflicts';
    for(const item of affected) {
      // The old scope, claim, statement and requested identifiers are identical.
      // Only the observed source projection has changed.
      await reject(s,item,'obsolete','REVIEW_CHANGED',{...request(item,'initial'),reviewId:tokens.get(item.id)});
      await reject(s,item,'unbound','REVIEW_REQUIRED',request(item,'changed'));
    }
    assert.deepEqual(counts(s),noReviews);
    assert.deepEqual(claims(s),originals);
    phase='v4-explicit-reviews';
    for(const item of affected) {
      const proposed=request(item,'changed');
      const review=await s.reconcile({...proposed,mode:'review'});
      assert.notEqual(review.reviewId,tokens.get(item.id));
      assert.deepEqual(review.evidence,{required:[item.source],added:[],removed:[]});
      const confirm={...proposed,mode:'refresh',reviewId:review.reviewId,commandId:'approve-'+item.id};
      const accepted=await s.reconcile(confirm);
      assert.ok(accepted.reviewBound && accepted.refreshed && accepted.confirmed && accepted.eligible);
      const duplicate=await s.reconcile(confirm);
      assert.ok(duplicate.replayed && !duplicate.refreshed);
    }
    revised=claims(s);
    for(const [i,item] of subjects.entries()) {
      if(!item.mutable) { assert.deepEqual(revised[i],originals[i]);continue; }
      const [revision]=s.store.readClaimReviews(s.scopeId,item.id);
      assert.deepEqual(revision.before.sources,originals[i].sources);
      assert.deepEqual(revision.after.sources,revised[i].sources);
      assert.notEqual(revised[i].sources[0].sourceDigest,originals[i].sources[0].sourceDigest);
    }
    assert.deepEqual(counts(s),reviewedOnce);
    await observe(s,'v4-explicitly-reviewed',all,'changed');
  });
  await open('v4','active',async s=>{
    await observe(s,'v4-reviewed-reopen',all,'changed');
    assert.deepEqual(claims(s),revised);
    assert.deepEqual(counts(s),reviewedOnce);
  });
  copyClosed('active','v4-source-revert');
  copyClosed('active','v3-reader-revert');
  copyClosed('pristine','v3-matched');
  copyClosed('pristine','v4-matched');
  const reviewedHash=digest(db('active'));
  // Isolate the reader change from any source rollback. The corrected form
  // is unambiguous under both policies and should not trigger a new review.
  await open('v3','v3-reader-revert',async s=>{
    await observe(s,'v3-reader-only-corrected-source',all,'changed');
    assert.deepEqual(claims(s),revised);
    assert.deepEqual(counts(s),reviewedOnce);
  });
  change('initial');
  assert.equal(git(repoRoot,'rev-parse','HEAD').trim(),head);
  assert.equal(git(repoRoot,'status','--porcelain').trim(),'');
  for(const [version,name] of [['v4','v4-source-revert'],['v3','v3-reader-revert']]) {
    await open(version,name,async s=>{
      await observe(s,name,stable,'changed');
      assert.deepEqual(claims(s),revised);
      assert.deepEqual(counts(s),reviewedOnce);
    });
  }
  for(const [version,name,expected] of [['v3','v3-matched',all],['v4','v4-matched',stable]]) {
    await open(version,name,async s=>{
      await observe(s,name,expected,'initial');
      assert.deepEqual(claims(s),originals);
      assert.deepEqual(counts(s),noReviews);
    });
  }
  assert.equal(digest(db('pristine')),pristineHash);
  assert.equal(digest(db('active')),reviewedHash);
  return {
    schema:'kairos/js-v4-disk-migration/1', scope:'authored-synthetic-disk-sqlite', builds:result,differing,
    caseOrder:subjects.map(s=>s.id),behavior,checkpoints,failures,
    protectedRefresh:{explicitConfirmations:affected.length,idempotentRetries:affected.length,
      originalReferencesRetained:true,unchangedNeighbors:stable.length},
    rollback:{separateDatabaseCopies:4,pristineBackupIntact:true,reviewedBackupIntact:true,
      v4ReviewCostOnUnchangedAmbiguities:affected.length},
  };
}

try {
  const [first,second,mode]=process.argv.slice(2);
  assert.ok(first && second && (!mode || mode==='--record'),'Pass two compiled checkout roots or --history and a repository');
  const summary=await drill(first,second);
  phase='summary-verification';
  const bytes=JSON.stringify(summary,null,2)+'\n';
  const destination=resolve(here,'summary.json');
  if(mode==='--record' && !existsSync(destination))writeFileSync(destination,bytes,{flag:'wx'});
  assert.equal(sha(readFileSync(destination)),sha(bytes),'Unexpected summary drift');
  console.log(JSON.stringify({status:'verified',sha256:sha(bytes),node:process.version,checkpoints:summary.checkpoints.length,
    changed:affected.length,stable:stable.length,rejections:summary.failures}));
} catch(error) {
  console.error(JSON.stringify({status:'failed',phase,code:error.code??error.name}));
  process.exitCode=1;
}

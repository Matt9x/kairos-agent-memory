/** Local, synthetic end-to-end branch check. The guide itself has no write authority. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, basename } from 'node:path';
import { performance } from 'node:perf_hooks';
import { WorkspaceMemoryService } from '../dist/workspace/memoryService.js';
import { guideReview } from '../dist-test/examples/review-guide.js';

const caller='symbol:policy.ts#maxRetries', helper='symbol:policy.ts#quota';
const neighbor='symbol:policy.ts#color';
const policy=(value,color='blue')=>[
  'export function quota() { return '+value+'; }',
  "export function color() { return '"+color+"'; }",
  'export function maxRetries() { color(); return quota(); }','',
].join('\n');
const clock=start=>Number((performance.now()-start).toFixed(3));

async function run(home, choice) {
  const repo=join(home,choice);
  mkdirSync(repo);
  const file=join(repo,'policy.ts');
  const started=performance.now();
  function git(...args){
    execFileSync('git',['-c','user.name=Kairos Fixture','-c','user.email=review@example.invalid',
      '-c','core.hooksPath='+join(home,'empty'),'-c','commit.gpgSign=false',...args],
      {cwd:repo,stdio:'pipe',windowsHide:true,timeout:15000});
  }
  git('init','-q');
  const commit=value=>{
    writeFileSync(file,value);
    git('add','--','policy.ts');
    git('commit','-qm','Generated fixture');
  };
  const original=policy('3');
  commit(original);
  const open=()=>new WorkspaceMemoryService({
    repoRoot:repo,dbPath:join(home,choice+'.db'),scopeId:'fixture',requireReview:true,
  });
  let db=open();
  const query='retryfixture',claimId='retries',statement=query+' maxRetries returns 3';
  const remember=async (id,text,sources)=>{
    const ack=await db.remember({claimId:id,statement:text,sources,policy:'grounded'});
    assert.equal(ack.eligible,true);
  };
  const observed=[];
  const mark=(phase,at)=>observed.push({phase,ms:clock(at)});
  let t=performance.now();
  try {
    await remember(claimId,statement,[caller]);
    await remember('color','colorfixture active color is blue',[neighbor]);
    const before=await db.reconcile({claimId,statement,mode:'review'});
    const menu=guideReview(before,caller,original);
    assert.equal(menu.proposal,null);
    assert.deepEqual(new Set(menu.candidates.map(x=>x.sourceId)),new Set([helper,neighbor]));
    const selection=guideReview(before,caller,original,'quota');
    const sources=selection.proposal.required;
    assert.deepEqual(sources,[caller,helper]);
    assert.ok(!Object.hasOwn(selection,'reviewId'));
    mark('selectOne',t);t=performance.now();
    const plan={claimId,statement,sources};
    const request={...plan,mode:'refresh',reason:'This assertion depends on quota',commandId:'attach'};
    await assert.rejects(db.reconcile({...request,reviewId:before.reviewId}),{code:'REVIEW_CHANGED'});
    const stamped=await db.reconcile({...plan,mode:'review'});
    const saved=await db.reconcile({...request,reviewId:stamped.reviewId});
    assert.ok(saved.eligible && saved.reviewBound);
    const replay=await db.reconcile({...request,reviewId:stamped.reviewId});
    assert.ok(replay.replayed && !replay.refreshed);
    mark('attachAndRetry',t);
    db.close();
    commit(policy(choice==='keep'?'1 + 2':'5'));
    db=open();t=performance.now();
    const blocked=await db.recall({query});
    assert.equal(blocked.hits.length,0);
    assert.equal(blocked.staleHints.length,1);
    assert.ok(!JSON.stringify(blocked.staleHints).includes(statement));
    assert.equal((await db.recall({query:'colorfixture'})).hits.length,1);
    mark('reopenAndRecheck',t);t=performance.now();
    const desired=choice==='keep'?statement:query+' maxRetries returns 5';
    if (choice==='keep' || choice==='rewrite') {
      const update={...plan,statement:desired};
      const next=await db.reconcile({...update,mode:'review'});
      // A later edit to a required source invalidates even a correctly scoped ticket.
      if (choice==='rewrite') {
        writeFileSync(file,policy('6'));
        await assert.rejects(db.reconcile({...update,mode:'refresh',reviewId:next.reviewId,commandId:'wrong'}),
          {code:'REVIEW_CHANGED'});
        writeFileSync(file,policy('5'));
      }
      const fresh=await db.reconcile({...update,mode:'review'});
      const ack=await db.reconcile({...update,mode:'refresh',reviewId:fresh.reviewId,commandId:'final',
        reason:'Rechecked the current caller and its selected helper'});
      assert.ok(ack.reviewBound && ack.eligible);
    } else if(choice==='replace') {
      await remember('replacement',desired,sources);
      const ack=await db.reconcile({claimId,replacementClaimId:'replacement',mode:'supersede'});
      assert.equal(ack.status,'superseded');
    } else {
      const ack=await db.reconcile({claimId,mode:'archive'});
      assert.equal(ack.status,'archived');
    }
    mark('resolve',t);
    db.close();
    db=open();t=performance.now();
    const result=await db.recall({query});
    assert.deepEqual(result.hits.map(h=>h.statement),choice==='retire'?[]:[desired]);
    if(choice==='replace') {
      assert.equal(result.hits[0].claimId,'replacement');
      assert.equal(db.inspect(claimId).claim.supersededBy,'replacement');
    }
    assert.equal((await db.recall({query:'colorfixture'})).hits.length,1);
    mark('verifySecondReopen',t);
    return {choice,implicitAdditions:0,explicitAdditions:1,staleTicketRejected:true,replayConfirmed:true,
      priorWithheld:true,neighborHit:true,eligibleAfter:result.hits.length,elapsedMs:clock(started),observed};
  } finally { db.close(); }
}

const root=realpathSync.native(tmpdir());
const home=mkdtempSync(join(root,'kairos-choices-'));
mkdirSync(join(home,'empty'));
for (const k of Object.keys(process.env)) if (/^GIT_/i.test(k)) delete process.env[k];
Object.assign(process.env,{GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:process.platform==='win32'?'NUL':'/dev/null',
  GIT_TERMINAL_PROMPT:'0',GIT_ATTR_NOSYSTEM:'1'});
try {
  const rows=[];
  for(const choice of ['keep','rewrite','replace','retire']) rows.push(await run(home,choice));
  console.log(JSON.stringify({evidence:'generated-fixtures-only',humanApprovals:0,rows},null,2));
} finally {
  assert.ok(dirname(home)===root && basename(home).startsWith('kairos-choices-') && realpathSync.native(home)===home);
  rmSync(home,{recursive:true,force:true,maxRetries:3});
}

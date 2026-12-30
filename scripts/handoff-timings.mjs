/** Stage timings on generated data only. Calls overlap internally and must not be summed. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {basename,dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {performance} from 'node:perf_hooks';
import {WorkspaceMemoryService} from '../dist/workspace/memoryService.js';
import {listSymbols} from '../dist/code-provenance/symbolResolver.js';
import {startMcpClient} from '../dist-test/examples/clients/mcp.js';
import {guideReview} from '../dist-test/examples/review-guide.js';

const policy=['export function quota() { return 3; }','export function color() { return 8; }',
  'export function retries() { color(); return quota(); }',''].join('\n');
const caller='symbol:policy.ts#retries',helper='symbol:policy.ts#quota';
const original={claimId:'fixture',statement:'fixture quota for retries',sources:[caller]};
const stamp=()=>performance.now();
const since=t=>Number((stamp()-t).toFixed(4));

for (const k of Object.keys(process.env)) if (/^GIT_/i.test(k)) delete process.env[k];
Object.assign(process.env,{GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:process.platform==='win32'?'NUL':'/dev/null',
  GIT_TERMINAL_PROMPT:'0',GIT_ATTR_NOSYSTEM:'1'});
async function sample(){
  const base=realpathSync.native(tmpdir()),home=mkdtempSync(join(base,'kairos-handoff-'));
  const repoRoot=join(home,'project'),file=join(repoRoot,'policy.ts');
  const state={repoRoot,dbPath:join(home,'bench.db'),scopeId:'fixture',requireReview:true};
  const git=(...args)=>execFileSync('git',['-c','user.name=Kairos test','-c','user.email=lab@example.invalid',
    '-c','core.fsmonitor=false','-c','commit.gpgSign=false','-c','core.hooksPath='+join(home,'empty'),...args],
    {cwd:repoRoot,stdio:'pipe',windowsHide:true,timeout:15000});
  const record={};
  try {
    mkdirSync(repoRoot); mkdirSync(join(home,'empty'));
    writeFileSync(file,policy);
    let t=stamp();
    git('init','-q');git('add','--','policy.ts');git('commit','-qm','Fixture');
    record.gitSetupMs=since(t);
    const calls=[];
    for (let i=0;i<5;i++){
      const row={};
      t=stamp();
      const source=readFileSync(file,'utf8');
      row.readMs=since(t);
      t=stamp();
      const names=listSymbols('policy.ts',source);
      row.parseMs=since(t);
      assert.ok(names.includes('quota') && names.includes('retries'));
      t=stamp();git('status','--porcelain=v1','--untracked-files=no');row.gitStatusMs=since(t);
      calls.push(row);
    }
    t=stamp();
    const service=new WorkspaceMemoryService(state);
    record.openStoreMs=since(t);
    try {
      t=stamp();
      assert.ok((await service.remember(original)).eligible);
      record.rememberMs=since(t);
      for (const row of calls){
        t=stamp();const found=await service.recall({query:'fixture',autoSync:true});
        row.workspaceRecallMs=since(t);row.workspaceSyncMs=found.syncSummary.durationMs;
        assert.equal(found.hits.length,1);
        t=stamp();
        const review=await service.reconcile({mode:'review',...original});
        row.prepareReviewMs=since(t);
        t=stamp();
        const choice=guideReview(review,caller,readFileSync(file,'utf8'),'quota');
        row.guideMs=since(t);
        assert.deepEqual(choice.proposal.required,[caller,helper]);
      }
    } finally { service.close(); }
    t=stamp();
    const client=await startMcpClient(state);
    record.mcpStartAndListMs=since(t);
    try {
      for(const row of calls){
        t=stamp();
        const hit=await client.call('memory_recall',{query:'fixture',autoSync:true});
        row.mcpRoundTripMs=since(t);row.mcpSyncMs=hit.syncSummary.durationMs;
        assert.equal(hit.hits.length,1);
      }
      writeFileSync(file,policy.replace('return 3','return 5'));
      t=stamp();
      const missing=await client.call('memory_recall',{query:'fixture'});
      record.changedRecallMs=since(t);
      record.unboundStillHit=missing.hits.length===1;
      assert.equal(record.unboundStillHit,true);
    } finally { await client.close(); }
    return {...record,first:calls[0],warm:calls.slice(1)};
  } finally {
    assert.ok(dirname(home)===base && basename(home).startsWith('kairos-handoff-') && realpathSync.native(home)===home);
    rmSync(home,{recursive:true,force:true,maxRetries:3});
  }
}
if (process.argv[2]==='--sample'){
  console.log(JSON.stringify(await sample()));
} else {
  const records=Array.from({length:3},()=>JSON.parse(execFileSync(process.execPath,['--disable-warning=ExperimentalWarning',
    fileURLToPath(import.meta.url),'--sample'],{encoding:'utf8',windowsHide:true,timeout:180000})));
  const median=nums=>{
    const v=[...nums].sort((a,b)=>a-b),m=Math.floor(v.length/2);
    return v.length%2?v[m]:(v[m-1]+v[m])/2;
  };
  const first=records.map(r=>r.first),warm=records.flatMap(r=>r.warm);
  const timings=Object.keys(first[0]).map(k=>({stage:k,firstMedian:median(first.map(r=>r[k])),
    warmMedian:median(warm.map(r=>r[k]))}));
  console.log(JSON.stringify({evidence:'synthetic stage probes',unit:'ms',freshProcesses:first.length,
    laterCalls:warm.length,includesNestedStages:true,namespace:'generated',records,timings},null,2));
}

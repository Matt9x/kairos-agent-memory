// Standalone evaluation fixture: copy into a built checkout's tmp/ and execute with Node.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { dirname, join, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync } from 'node:fs';
import { WorkspaceMemoryService } from '../dist/workspace/memoryService.js';

const id = 'kr-remember';
const input = { statement:'lake exports the primary route', sources:['file:lake.ts'] };
const neighbor = { statement:'ridge exports an alternative route', sources:['file:ridge.ts'] };
const parent = realpathSync.native(dirname(fileURLToPath(import.meta.url)));
const checks=[];
const stableClock = t => new Date(Date.UTC(2026,1,5,8,0,0,t)).toISOString();

async function check(name, role, body) {
  const dir = mkdtempSync(join(parent,'kcheck-'));
  const opened=[];
  let seq=0;
  const createRoot = (label) => {
    const root=join(dir,label);
    mkdirSync(root);
    const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>/^(PATH|PATHEXT|SYSTEMROOT|COMSPEC|TEMP|TMP|WINDIR)$/i.test(k)));
    env.GIT_CONFIG_NOSYSTEM='1';
    env.GIT_CONFIG_GLOBAL=process.platform==='win32'?'NUL':'/dev/null';
    env.GIT_TERMINAL_PROMPT='0';
    const git=(...args)=>execFileSync('git', ['-c','user.name=Fixture','-c','user.email=fixture@example.invalid',
      '-c','commit.gpgSign=false','-c','core.autocrlf=false','-c','core.hooksPath='+join(dir,'no-hooks'),...args],
      {cwd:root,env,stdio:'pipe',windowsHide:true,timeout:12000});
    git('init','-q');
    writeFileSync(join(root,'lake.ts'),'export const lake = 17;\n');
    writeFileSync(join(root,'ridge.ts'),'export const ridge = 31;\n');
    git('add','lake.ts','ridge.ts');
    git('commit','-qm','initial test snapshot');
    return root;
  };
  try {
    const first=createRoot('one');
    const dbPath=join(dir,'test.sqlite');
    const open=(options={})=>{
      const s=new WorkspaceMemoryService({repoRoot:first,scopeId:'common',dbPath,now:()=>stableClock(++seq),...options});
      opened.push(s);
      return s;
    };
    const update=(name,contents)=>writeFileSync(join(first,name+'.ts'),contents);
    await body({first,dbPath,open,update,createRoot});
    checks.push({name,role,passed:true});
  } catch (e) {
    const category = e?.code === 'ERR_ASSERTION' ? 'assertion' : 'unexpected-error';
    checks.push({name,role,passed:false,category});
  } finally {
    for (const s of opened) s.close();
    if (dirname(dir)!==parent || !basename(dir).startsWith('kcheck-') || realpathSync.native(dir)!==dir) {
      throw new Error('Unexpected fixture directory');
    }
    rmSync(dir,{recursive:true,force:true,maxRetries:3});
  }
}

// A rejected promise or an explicit unsuccessful response both refuse the operation.
async function refused(action) {
  let response;
  try { response=await action(); }
  catch { return; }
  assert.ok(response?.ok===false || response?.retired===false, 'request unexpectedly accepted');
}

await check('automatic-id-reopen','primary',async ({open})=>{
  const req={...input, commandId:'receipt-first'};
  const s=open();
  const first=await s.remember(req);
  assert.ok(first.claimId && first.eligible);
  const saved=s.inspect(first.claimId).claim;
  s.close();
  const next=open();
  const again=await next.remember({...req,sources:[...req.sources]});
  assert.equal(again.claimId,first.claimId);
  assert.ok(again.eligible);
  assert.equal(next.status().counts.total,1);
  assert.deepEqual(next.inspect(first.claimId).claim,saved);
  assert.deepEqual((await next.recall({query:'lake',autoSync:false})).hits.map(x=>x.claimId),[first.claimId]);
});

await check('explicit-id-pending','primary',async ({open})=>{
  const req={...input,policy:'strict',claimId:'lake',commandId:'key-with-id'};
  const s=open();
  const candidate=await s.remember(req);
  assert.equal(candidate.status,'candidate');
  const duplicate=await s.remember({...req});
  assert.equal(duplicate.claimId,candidate.claimId);
  assert.equal(duplicate.status,'candidate');
  assert.equal(duplicate.eligible,false);
  assert.equal(s.status().counts.total,1);
});

await check('argument-conflicts','neighbor',async ({open})=>{
  const s=open();
  const req={...input,commandId:'same-id'};
  const first=await s.remember(req);
  const initial=s.inspect(first.claimId).claim;
  for (const conflicting of [
    {statement:'a different fact'}, {policy:'strict'}, {claimId:'another-claim'},
    {sources:neighbor.sources}, {validUntil:'2027-05-01T00:00:00.000Z'},
  ]) await refused(()=>s.remember({...req,...conflicting}));
  assert.deepEqual(s.inspect(first.claimId).claim,initial);
  assert.equal(s.status().counts.total,1);
  const other=await s.remember({...neighbor,commandId:'different-id'});
  assert.notEqual(other.claimId,first.claimId);
  assert.equal(s.status().counts.total,2);
});

await check('changed-evidence','neighbor',async ({open,update})=>{
  const s=open();
  const req={...input,commandId:'same-evidence'};
  const first=await s.remember(req);
  const old=s.inspect(first.claimId).claim;
  update('lake','export const lake=901;\n');
  await refused(()=>s.remember(req));
  assert.deepEqual(s.inspect(first.claimId).claim,old);
  assert.equal((await s.recall({query:'lake'})).hits.length,0);
  assert.equal(s.status().counts.total,1);
});

const passed=checks.length>0 && checks.every(c=>c.passed);
console.log(JSON.stringify({id,passed,checks}));
process.exitCode=passed ? 0 : 1;

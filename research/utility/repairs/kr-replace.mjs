// Standalone evaluation fixture: copy into a built checkout's tmp/ and execute with Node.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { dirname, join, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync } from 'node:fs';
import { WorkspaceMemoryService } from '../dist/workspace/memoryService.js';

const id = 'kr-replace';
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

const swap={mode:'supersede',claimId:'old',replacementClaimId:'next'};
async function seed(s) {
  await s.remember({...input,claimId:'old'});
  await s.remember({...neighbor,claimId:'next'});
}
for (const [kind,body] of [['drift','export const ridge=204;\n'],['empty','   \n']]) {
  await check('replacement-'+kind,'primary',async ({open,update})=>{
    const s=open();
    await seed(s);
    const initial=s.inspect('old').claim;
    update('ridge',body);
    await refused(()=>s.reconcile({...swap,commandId:'first-attempt'}));
    s.close();
    const next=open();
    assert.deepEqual(next.inspect('old').claim,initial);
    assert.equal(next.status().counts.superseded,0);
    assert.deepEqual((await next.recall({query:'lake'})).hits.map(h=>h.claimId),['old']);
    assert.equal((await next.recall({query:'ridge'})).hits.length,0);
  });
}
await check('healthy-replacement','neighbor',async ({open})=>{
  const s=open();
  await seed(s);
  const result=await s.reconcile(swap);
  assert.equal(result.retired,true);
  s.close();
  const next=open();
  assert.equal(next.inspect('old').claim.status,'superseded');
  assert.deepEqual((await next.recall({query:'ridge'})).hits.map(h=>h.claimId),['next']);
  assert.equal((await next.recall({query:'lake'})).hits.length,0);
});
await check('reject-self-and-pending','neighbor',async ({open})=>{
  const s=open();
  await s.remember({...input,claimId:'old'});
  await s.remember({...neighbor,claimId:'next',policy:'strict'});
  await refused(()=>s.reconcile({...swap,replacementClaimId:'old'}));
  await refused(()=>s.reconcile(swap));
  assert.equal(s.inspect('old').claim.status,'confirmed');
  assert.equal(s.inspect('next').claim.status,'candidate');
});

const passed=checks.length>0 && checks.every(c=>c.passed);
console.log(JSON.stringify({id,passed,checks}));
process.exitCode=passed ? 0 : 1;

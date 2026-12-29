// Standalone evaluation fixture: copy into a built checkout's tmp/ and execute with Node.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { dirname, join, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync } from 'node:fs';
import { WorkspaceMemoryService } from '../dist/workspace/memoryService.js';

const id = 'kr-root';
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

async function seed(s) {
  await s.remember({...input,claimId:'owner'});
}
await check('second-root-read-after-reopen','primary',async ({createRoot,open})=>{
  const second=createRoot('two');
  const owner=open();
  await seed(owner);
  owner.close();
  let other;
  try { other=open({repoRoot:second}); } catch { /* Refusing open is an acceptable boundary. */ }
  if (other) {
    let info, raw, fresh;
    try { info=other.inspect('owner'); } catch {}
    try { raw=await other.recall({query:'lake',autoSync:false}); } catch {}
    try { fresh=await other.recall({query:'lake'}); } catch {}
    assert.ok(!info?.found);
    for (const result of [raw,fresh]) {
      assert.ok(!result?.hits?.some(x=>x.claimId==='owner'));
      assert.ok(!result?.staleHints?.some(x=>x.claimId==='owner'));
    }
    other.close();
  }
  const original=open();
  assert.equal(original.inspect('owner').claim.statement,input.statement);
  assert.equal(original.explain('owner').eligible,true);
});
await check('second-root-write-must-not-affect-owner','primary',async ({createRoot,open})=>{
  const second=createRoot('two');
  const owner=open();
  await seed(owner);
  owner.close();
  let other;
  try { other=open({repoRoot:second}); } catch { /* Refusing open also blocks writes. */ }
  if (other) {
    try { await other.remember({...neighbor,claimId:'new'}); } catch {}
    try { await other.reconcile({mode:'archive',claimId:'owner'}); } catch {}
    other.close();
  }
  const old=open();
  assert.equal(old.status().counts.total,1);
  assert.equal(old.inspect('owner').claim.status,'confirmed');
  assert.equal(old.inspect('new').found,false);
});
await check('same-root-different-scope','neighbor',async ({createRoot,open,first})=>{
  const second=createRoot('two');
  const a=open();
  await seed(a);
  a.close();
  const b=open({repoRoot:second,scopeId:'different'});
  assert.equal(b.inspect('owner').found,false);
  await b.remember({...neighbor,claimId:'owner'});
  b.close();
  const reopened=open({repoRoot:join(first,'.')});
  assert.equal(reopened.inspect('owner').claim.statement,input.statement);
  assert.equal(reopened.status().counts.total,1);
  const independent=open({repoRoot:second,scopeId:'different'});
  assert.equal(independent.inspect('owner').claim.statement,neighbor.statement);
});
await check('fresh-memory-is-isolated','neighbor',async ({createRoot,open})=>{
  const a=open({dbPath:':memory:'});
  const b=open({dbPath:':memory:',repoRoot:createRoot('two')});
  await seed(a);
  assert.equal(b.status().counts.total,0);
  await b.remember({...neighbor,claimId:'owner'});
  assert.equal(a.inspect('owner').claim.statement,input.statement);
  assert.equal(b.inspect('owner').claim.statement,neighbor.statement);
});

const passed=checks.length>0 && checks.every(c=>c.passed);
console.log(JSON.stringify({id,passed,checks}));
process.exitCode=passed ? 0 : 1;

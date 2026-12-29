// Standalone evaluation fixture: copy into a built checkout's tmp/ and execute with Node.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { dirname, join, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync } from 'node:fs';
import { WorkspaceMemoryService } from '../dist/workspace/memoryService.js';

const id = 'kr-apply';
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

async function seed(s){
  await s.remember({...input,claimId:'edited'});
  await s.remember({...neighbor,claimId:'untouched'});
}
await check('direct-apply-reopen','primary',async ({open,update})=>{
  const s=open();
  await seed(s);
  const old=s.inspect('edited').claim;
  const stable=s.inspect('untouched').claim;
  update('lake','export const lake=586;\n');
  await s.reconcile({mode:'apply'});
  s.close();
  const next=open();
  const after=next.inspect('edited').claim;
  assert.equal(after.status,'needs_review');
  assert.equal(next.explain('edited').eligible,false);
  assert.equal(after.statement,old.statement);
  assert.deepEqual(after.sources,old.sources);
  assert.deepEqual(next.inspect('untouched').claim,stable);
  assert.equal(next.explain('untouched').eligible,true);
  await next.reconcile({mode:'apply'});
  assert.deepEqual(next.inspect('edited').claim,after);
});
await check('edit-after-earlier-sync','primary',async ({open,update})=>{
  const s=open();
  await seed(s);
  s.sync();
  update('ridge','export const ridge=694;\n');
  await s.reconcile({mode:'apply'});
  assert.equal(s.inspect('untouched').claim.status,'needs_review');
  assert.equal(s.inspect('edited').claim.status,'confirmed');
  assert.deepEqual((await s.recall({query:'lake',autoSync:false})).hits.map(h=>h.claimId),['edited']);
});
await check('preview-is-read-only','neighbor',async ({open,update})=>{
  const s=open();
  await seed(s);
  update('lake','export const lake=20;\n');
  const count=()=>s.store.db.prepare('SELECT total_changes() AS n').get().n;
  const state=()=>s.store.readMemoryScope({scopeId:s.scopeId});
  const before=state();
  const countBefore=count();
  await s.reconcile({mode:'preview'});
  assert.equal(count(),countBefore);
  assert.deepEqual(state(),before);
});
await check('no-edit-preserves-both','neighbor',async ({open})=>{
  const s=open();
  await seed(s);
  const before=s.store.readMemoryScope({scopeId:s.scopeId}).claims;
  await s.reconcile({mode:'apply'});
  assert.deepEqual(s.store.readMemoryScope({scopeId:s.scopeId}).claims,before);
  assert.equal(s.status().counts.needs_review,0);
});

const passed=checks.length>0 && checks.every(c=>c.passed);
console.log(JSON.stringify({id,passed,checks}));
process.exitCode=passed ? 0 : 1;

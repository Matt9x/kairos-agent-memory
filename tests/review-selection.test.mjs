import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root=fileURLToPath(new URL('../',import.meta.url));
const entry='evaluation/review.mjs';
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const read=path=>JSON.parse(readFileSync(join(root,path)));
const runtime=(dir,command,...args)=>spawnSync(process.execPath,[join(dir,command),...args],{
  cwd:tmpdir(),encoding:'utf8',timeout:50000,maxBuffer:3*1024*1024,
});
const review=(dir,...names)=>runtime(dir,entry,...names,'--json');
const names=rows=>rows.map(row=>row.id);
function cold(t,paths) {
  const dir=mkdtempSync(join(tmpdir(),'Kairos 审阅 开箱 '));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  for (const path of paths) {
    const dest=join(dir,path);
    mkdirSync(dirname(dest),{recursive:true});
    cpSync(join(root,path),dest,{recursive:true});
  }
  return dir;
}

test('listing needs neither inputs nor manifests; only canonical names can select a check', t=>{
  const dir=cold(t,[entry,'evaluation/reproduce.mjs']);
  const list=review(dir,'--list');
  assert.equal(list.status,0,list.stderr);
  const report=JSON.parse(list.stdout);
  assert.equal(report.selection,'list');
  assert.equal(report.checks.length,15);
  assert.deepEqual(report.groups.smoke,['source-drift','handoff']);
  assert.deepEqual(report.groups.files,['local-workflow','coherent-read']);
  assert.deepEqual(report.groups.all,names(report.checks));
  assert.deepEqual(new Set(report.checks.map(row=>row.kind)),new Set(['simulation','local-files','offline-replay']));
  assert.equal(report.checks.find(row=>row.id==='lab').rerun,'node examples/recovery/build.mjs --lab');
  assert.equal(review(dir).stdout,list.stdout);
  for (const args of [['../somewhere'],['shell-command'],['handoff','lab'],['--update'],['__proto__']]) {
    const result=review(dir,...args);
    assert.equal(result.status,2);
    assert.match(JSON.parse(result.stdout).error,/Usage/);
  }
  const missing=review(dir,'coherent-read');
  assert.equal(missing.status,1);
  assert.deepEqual(JSON.parse(missing.stdout).checks,[{
    id:'coherent-read',group:'files',kind:'local-files',rerun:'node examples/coherent-read.mjs --json',
    status:'missing-reference',referenceFile:'evaluation/review-file-baseline.json',
  }]);
});

test('review all matches the 15 declared sources and regenerates Lab in memory', ()=>{
  const old=read('evaluation/evidence-baseline.json');
  const later=read('evaluation/reproduction-baseline.json');
  const files=read('evaluation/review-file-baseline.json');
  const dest=join(root,'dist/kairos-lab.html');
  const before=existsSync(dest)?hash(readFileSync(dest)):null;
  const run=review(root,'all');
  assert.equal(run.status,0,run.stderr);
  const report=JSON.parse(run.stdout);
  assert.equal(report.total,15);
  assert.equal(report.matched,15);
  const agreed=[...old.checks.map(x=>({...x,revision:old.reference})),...later.checks,...files.checks];
  assert.deepEqual(report.checks.map(x=>[x.id,x.revision,x.expected,x.actual,x.status]),agreed.map(x=>[
    x.id,x.revision,x.sha256,x.sha256,'match',
  ]));
  assert.equal(existsSync(dest)?hash(readFileSync(dest)):null,before);
  assert.equal(report.checks.find(x=>x.id==='lab').kind,'offline-replay');
  assert.equal(report.checks.find(x=>x.id==='external-caller').kind,'local-files');
  assert.equal(report.checks.find(x=>x.id==='local-workflow').kind,'local-files');
  assert.equal(report.checks.find(x=>x.id==='coherent-read').kind,'local-files');
});

test('smoke selects exactly two checks and a coherent-read receipt stays a local observation', ()=>{
  const smoke=review(root,'smoke');
  assert.equal(smoke.status,0,smoke.stderr);
  const matched=JSON.parse(smoke.stdout);
  assert.deepEqual(names(matched.checks),['source-drift','handoff']);
  assert.equal(matched.matched,2);
  const chosen=review(root,'coherent-read');
  assert.equal(chosen.status,0,chosen.stderr);
  const report=JSON.parse(chosen.stdout);
  assert.equal(report.total,1);
  assert.equal(report.checks[0].id,'coherent-read');
  assert.equal(report.checks[0].kind,'local-files');
  assert.equal(report.matched,1);
});

test('a one-field drift is found without launching an unrelated poisoned builder',t=>{
  const dir=cold(t,['LICENSE','evaluation','examples','src']);
  const old=runtime(dir,'evaluation/handoff.mjs','--json');
  assert.equal(old.status,0,old.stderr);
  const data=JSON.parse(old.stdout);
  data.rows[0].recheck.status='unchecked';
  const changed=JSON.stringify(data,null,2)+'\n';
  assert.equal(changed.replace('"recheck": {\n        "status": "unchecked"', '"recheck": {\n        "status": "checked"'),old.stdout);
  writeFileSync(join(dir,'evaluation/handoff.mjs'),'process.stdout.write('+JSON.stringify(changed)+');');
  const marker=join(dir,'unexpected-builder.txt');
  writeFileSync(join(dir,'examples/recovery/build.mjs'),"import { writeFileSync } from 'node:fs';\n"
    +'writeFileSync('+JSON.stringify(marker)+',"unexpected"); process.exitCode=17;');
  const selected=review(dir,'handoff');
  assert.equal(selected.status,1,selected.stderr);
  const r=JSON.parse(selected.stdout);
  assert.deepEqual(names(r.checks),['handoff']);
  assert.equal(r.checks[0].status,'digest-mismatch');
  assert.equal(r.checks[0].actual,hash(changed));
  assert.equal(r.checks[0].expected,hash(old.stdout));
  assert.equal(r.checks[0].rerun,'node evaluation/handoff.mjs --json');
  assert.equal(existsSync(marker),false);

  unlinkSync(join(dir,'evaluation/handoff.mjs'));
  const missing=review(dir,'handoff');
  assert.equal(missing.status,1);
  assert.equal(JSON.parse(missing.stdout).checks[0].status,'missing-runner');
  unlinkSync(join(dir,'evaluation/reproduction-baseline.json'));
  const unaffected=review(dir,'coherent-read');
  assert.equal(unaffected.status,0,unaffected.stderr);
  assert.deepEqual(names(JSON.parse(unaffected.stdout).checks),['coherent-read']);
  assert.equal(existsSync(marker),false);
});

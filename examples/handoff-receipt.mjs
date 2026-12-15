import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runWorkflow } from './local-workflow.mjs';
import { runExperiment } from './coherent-read.mjs';
import { fixture } from './coherent-read-worker.mjs';

const local='local-workflow';
const hash=b=>createHash('sha256').update(b).digest('hex');
const fmt=value=>JSON.stringify(value,null,2)+'\n';
const ref=(sourceId,version,sha256)=>({sourceId,version,sha256});
const prior=r=>ref(r.sourceId,r.sourceVersion,r.sourceDigest);
const current=s=>ref(s.id,s.sourceVersion,s.sourceDigest);
const delivered=items=>items.map(r=>({id:r.id,refs:r.sources.map(prior)}));
const evidence=(sourceId,expected,observed)=>({sourceId,expected,observed});
const make=(project,decision,reason,delivered=[],withheld=[],evidence=[],snapshot=null)=>({
  schema:'kairos-example-handoff-receipt/v1',project,decision,reason,delivered,withheld,evidence,snapshot,
});

export function receiptForCurrentRead(initial, updated) {
  const oldGuide=prior(initial.context.find(r=>r.id==='guide').sources[0]);
  const guideVersion=current(updated.observed.sources.find(s=>s.id==='guide'));
  assert.notEqual(oldGuide.sha256,guideVersion.sha256);
  assert.deepEqual(updated.context.map(r=>r.id),['tests']);
  const snapshot=hash(fmt(updated.observed.revisions));
  return make(local,'partial','source_ref_changed',delivered(updated.context),['guide'],
    [evidence('guide',oldGuide,guideVersion)],snapshot);
}

export async function runHandoffReceipt({onEvidence=()=>{}, timelineControls=false}={}) {
  const captures=[];
  const {rows,receiptControls,timeline}=runWorkflow({receiptControls:true,timelineControls,onProcess:p=>captures.push(p)});
  const row=name=>rows.find(r=>r.event===name);
  const initial=row('initial'), updated=row('copied-reopen'), missing=row('guide-unavailable'), restored=row('same-file-returns');
  const {empty,unavailable}=receiptControls;
  assert.equal(empty.read.outcome,'upstream_empty');
  assert.deepEqual(empty.read.context,[]);
  assert.deepEqual(empty.revisions,updated.observed.revisions);
  assert.deepEqual(restored.observed.revisions,updated.observed.revisions);
  assert.deepEqual(restored.context,updated.context);
  assert.equal(missing.oldTicket.reason,'snapshot_unavailable');
  assert.equal(missing.context,null);
  assert.deepEqual(unavailable,{sourceId:'guide',observed:'ENOENT'});
  assert.equal(updated.freshRead.outcome,'partial');
  assert.deepEqual(updated.context.map(r=>r.id),['tests']);

  let barrier;
  const observation=await runExperiment({caseName:'mix-standing-manifest',onChildren:witness=>{barrier=witness;}});
  const [mixed]=observation.rows;
  assert.equal(mixed.bound.reason,'source_mismatch');
  assert.equal(mixed.bound.items,null);
  assert.deepEqual(mixed.bound.mismatch,['swatch']);
  const expected=observation.trustedCapsule.find(p=>p.manifestSHA256===mixed.observed.before.sha256);
  const observed=observation.trustedCapsule.find(p=>p.sourceSHA256.swatch===mixed.observed.swatch.sha256);
  assert.ok(expected && observed && expected.generation!==observed.generation);
  const partial=receiptForCurrentRead(initial,updated);
  const sameSnapshot=partial.snapshot;
  const mixedPair=evidence('swatch',ref('swatch','r'+expected.generation,expected.sourceSHA256.swatch),
    ref('swatch','r'+observed.generation,mixed.observed.swatch.sha256));
  const children=[];
  const temp=mkdtempSync(join(tmpdir(),'Kairos 交付 回执 '));
  try {
    const oldBodies=initial.context.map(r=>r.statement);
    const staleBodies=[...oldBodies,...mixed.plain.items.map(x=>x.statement),...updated.observed.sources.map(s=>s.content.trim())];
    function present(id, record, expectedProject=record.project) {
      const d=join(temp,id);
      mkdirSync(d,{mode:0o700});
      copyFileSync(new URL('./handoff-receipt-reader.mjs',import.meta.url),join(d,'consumer.mjs'));
      const bytes=fmt(record);
      // Nearby history is deliberately present, never used as a fallback.
      writeFileSync(join(d,'historical-display.json'),fmt({oldBodies}),{flag:'wx',mode:0o600});
      const persisted=join(d,'handoff-receipt.json');
      writeFileSync(persisted,bytes,{flag:'wx',mode:0o600});
      const p=spawnSync(process.execPath,[join(d,'consumer.mjs'),expectedProject],{
        cwd:d,encoding:'utf8',timeout:6000,killSignal:'SIGKILL',maxBuffer:16384,windowsHide:true,
      });
      if (p.error) throw p.error;
      assert.ok([0,2].includes(p.status));
      children.push({id,pid:p.pid,exit:p.status});
      const parsed=JSON.parse(p.stdout);
      assert.ok(staleBodies.every(value=>!p.stdout.includes(value)&&!p.stdout.includes(JSON.stringify(value).slice(1,-1))));
      assert.equal(readFileSync(persisted,'utf8'),bytes);
      return {id, record,sha256:hash(readFileSync(persisted)),exit:p.status,consumer:parsed};
    }
    const cases=[
      present('no-candidates',make(local,'empty',empty.read.outcome,[],[],[],sameSnapshot)),
      present('missing-file',make(local,'withheld',missing.oldTicket.reason,[],missing.oldTicket.uncheckedCacheIds,
        [evidence(unavailable.sourceId,null,null)])),
      present('mixed-release',make(fixture.scope,'withheld',mixed.bound.reason,[],mixed.plain.items.map(x=>x.id),[mixedPair])),
      present('retains-independent',partial),
    ];
    for (const x of cases) {
      assert.equal(x.exit,0);
      assert.ok(staleBodies.every(value=>!fmt(x.record).includes(JSON.stringify(value).slice(1,-1))));
    }
    const afterRestore=present('after-restore',receiptForCurrentRead(initial,restored));
    const wrong=present('wrong-project',partial,fixture.scope);
    const tampered=present('contains-body',{...partial,statement:oldBodies[0]});
    assert.equal(wrong.exit,2); assert.equal(tampered.exit,2);
    assert.equal(afterRestore.exit,0);
    onEvidence({capturePids:captures,coherent:barrier,consumerPids:children, initial,updated,missing,restored,empty,unavailable,mixed,
      ...(timelineControls?{later:timeline}:{})});
    // Report only the rejection result of the injected body, never the body.
    return {fixture:'synthetic-cold-handoff-receipt/v1',cases,afterRestore,
      negatives:[{id:wrong.id,exit:wrong.exit,consumer:wrong.consumer},
        {id:tampered.id,exit:tampered.exit,consumer:tampered.consumer}]};
  } finally {rmSync(temp,{recursive:true,force:true});}
}
if (process.argv[1]===fileURLToPath(import.meta.url)) {
  const args=process.argv.slice(2);
  if (args.length>1 || (args.length===1 && args[0]!=='--json')) {
    console.error('Usage: node examples/handoff-receipt.mjs [--json]'); process.exitCode=1;
  } else {
    const report=await runHandoffReceipt();
    if (args.length) console.log(fmt(report).trimEnd());
    else {
      console.log('One record per read, reopened by a fresh local consumer. No note body is replayed.');
      console.log('Case | Project | Past decision | Delivered IDs | Withheld IDs | Advisory next step');
      for (const {id,consumer:x} of [...report.cases,report.afterRestore]) {
        console.log([id,x.project,x.pastDecision,x.delivered.map(d=>d.id).join(','),x.withheld.join(','),x.next.kind].join(' | '));
      }
    }
  }
}

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync,readdirSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { inspectReceipt } from '../examples/handoff-receipt-reader.mjs';
import { runHandoffReceipt } from '../examples/handoff-receipt.mjs';

let witness;
const report=await runHandoffReceipt({onEvidence:w=>{witness=w;}});
const cases=Object.fromEntries(report.cases.map(r=>[r.id,r]));
const ids=x=>x.delivered.map(r=>r.id);
const local='local-workflow';
const publicBody=JSON.stringify(report);
const hash=b=>createHash('sha256').update(b).digest('hex');

test('empty upstream and missing current input stay distinct in fresh readers',()=>{
  const empty=cases['no-candidates'], missing=cases['missing-file'];
  assert.deepEqual(empty.consumer.next,{kind:'new_query_in_project',project:local,sourceIds:[]});
  assert.equal(empty.consumer.pastDecision,'empty');
  assert.deepEqual(empty.consumer.delivered,[]);
  assert.deepEqual(empty.consumer.withheld,[]);
  assert.equal(empty.record.snapshot,cases['retains-independent'].record.snapshot);
  assert.deepEqual(witness.empty.revisions,witness.updated.observed.revisions);
  assert.equal(missing.consumer.pastDecision,'withheld');
  assert.deepEqual(missing.consumer.next,{kind:'restore_source_then_requery',project:local,sourceIds:['guide']});
  assert.deepEqual(missing.consumer.withheld,['guide','tests']);
  assert.deepEqual(missing.consumer.evidence,[{sourceId:'guide',expected:null,observed:null}]);
  assert.equal(witness.unavailable.observed,'ENOENT');
});

test('mixed publication adds no delivered notes; a restored known project is freshly checked',()=>{
  const mixed=cases['mixed-release'];
  assert.deepEqual(mixed.consumer.delivered,[]);
  assert.deepEqual(mixed.consumer.withheld,['guide-41','swatch-42']);
  assert.deepEqual(mixed.consumer.next,{kind:'verify_coherent_release_then_requery',project:'palette-publication',sourceIds:['swatch']});
  const [difference]=mixed.consumer.evidence;
  assert.equal(difference.expected.version,'r41');
  assert.equal(difference.observed.version,'r42');
  assert.notEqual(difference.expected.sha256,difference.observed.sha256);
  assert.equal(witness.mixed.bound.items,null);
  const partial=cases['retains-independent'];
  assert.deepEqual(ids(partial.consumer),['tests']);
  assert.deepEqual(partial.consumer.withheld,['guide']);
  assert.deepEqual(partial.consumer.next,{kind:'recheck_changed_source_before_requery',project:local,sourceIds:['guide']});
  assert.equal(partial.record.evidence[0].expected.version,'v1');
  assert.equal(partial.record.evidence[0].observed.version,'v2');
  assert.deepEqual(report.afterRestore.consumer,partial.consumer);
  assert.deepEqual(witness.updated.observed.revisions,witness.restored.observed.revisions);
  assert.notEqual(witness.consumerPids.find(x=>x.id==='after-restore').pid,witness.consumerPids.find(x=>x.id==='missing-file').pid);
});

test('the raw producer comparison contains undelivered prose but no transfer record exposes it',()=>{
  const raw=[...witness.initial.context.map(i=>i.statement),
    ...witness.updated.observed.sources.map(s=>s.content.trim()),...witness.mixed.plain.items.map(i=>i.statement)];
  assert.ok(raw.length>=6);
  for (const body of raw) assert.ok(!publicBody.includes(JSON.stringify(body).slice(1,-1)));
  assert.equal(witness.consumerPids.length,7);
  assert.equal(new Set(witness.consumerPids.map(p=>p.pid)).size,7);
  for (const c of [...report.cases,report.afterRestore]) {
    assert.equal(c.sha256,hash(JSON.stringify(c.record,null,2)+'\n'));
    assert.equal(c.consumer.reuseSavedBody,false);
  }
});

test('wrong project, body fields or contradictory outcomes do not silently reopen a record',()=>{
  assert.deepEqual(report.negatives.map(r=>[r.exit,r.consumer.reason]),[[2,'project_mismatch'],[2,'receipt_shape']]);
  const partial=cases['retains-independent'].record;
  const bad=structuredClone(partial);
  bad.delivered[0].statement='Body belongs to the old record';
  assert.equal(inspectReceipt(bad,local).reason,'receipt_shape');
  const noPending={...partial,withheld:[]};
  assert.equal(inspectReceipt(noPending,local).reason,'decision_mismatch');
  const mismatched={...partial,evidence:[{...partial.evidence[0],observed:partial.evidence[0].expected}]};
  assert.equal(inspectReceipt(mismatched,local).reason,'evidence_mismatch');
});

test('public command runs with no project paths and leaves a fresh external folder empty',t=>{
  const cwd=mkdtempSync(join(tmpdir(),'Kairos 回执 # '));
  t.after(()=>rmSync(cwd,{recursive:true,force:true}));
  const src=fileURLToPath(new URL('../examples/handoff-receipt.mjs',import.meta.url));
  const run=args=>spawnSync(process.execPath,[src,...args],{
    cwd,encoding:'utf8',timeout:15000,env:{...process.env,TMPDIR:cwd,TEMP:cwd,TMP:cwd},
  });
  const result=run(['--json']);
  assert.equal(result.status,0,result.stderr);
  assert.equal(result.stdout,JSON.stringify(report,null,2)+'\n');
  assert.deepEqual(readdirSync(cwd),[]);
  const illegal=run(['--receipt','outside.json']);
  assert.equal(illegal.status,1);
  assert.equal(illegal.stdout,'');
  assert.deepEqual(readdirSync(cwd),[]);
});

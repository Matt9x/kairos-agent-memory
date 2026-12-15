import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync,readdirSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { consumeHandoff } from '../examples/integrated-handoff-reader.mjs';
import { runIntegratedHandoff } from '../examples/integrated-handoff.mjs';

let witness;
const report=await runIntegratedHandoff({onEvidence:r=>{witness=r;}});
const [normal,wrong,split,restore]=report.cases;
const pick=r=>r.context.map(x=>x.id);
test('a true live source read feeds a cold handoff and only its current test note is emitted',()=>{
  assert.deepEqual(report.cases.map(x=>x.case),[
    'normal-only-current-test','different-project','split-samples','restore-requires-new-query',
  ]);
  assert.equal(normal.result.state,'fresh_delivery');
  assert.equal(normal.result.reason,'source_ref_changed');
  assert.deepEqual(normal.result.withheld,['guide']);
  assert.deepEqual(pick(normal.result),['tests']);
  assert.deepEqual(normal.result.context.map(x=>x.statement),['Verify the preview with Vitest.\n用 Vitest 检查预览。']);
  assert.deepEqual(normal.result.context[0].sources,witness.actual.first.context[0].sources);
  const payload=JSON.stringify(report);
  assert.doesNotMatch(payload,/Preview theme|Palette: Indigo|Badge: Amber/);
});
test('a locally readable project B cannot reopen A history, and split matching bytes do not deliver A context',()=>{
  assert.equal(witness.other.otherRead.bound.decision,'assembled');
  assert.equal(wrong.project,witness.other.project);
  assert.notEqual(wrong.project,normal.project);
  assert.deepEqual(wrong.result,{state:'rejected',reason:'project_mismatch',context:null});
  assert.equal(wrong.exit,2);
  assert.equal(normal.receiptSHA256,wrong.receiptSHA256);
  assert.equal(split.receiptSHA256,normal.receiptSHA256);
  assert.equal(split.matchingWithoutWindow,'matched_inputs_at_sample');
  assert.deepEqual(split.windows,['window-1','window-2']);
  assert.equal(split.result.reason,'sample_windows_disjoint');
  assert.equal(split.result.comparison,'unknown_current');
  assert.equal(split.result.context,null);
  assert.equal(witness.splitWitness.writerPid===witness.splitWitness.readerPid,false);
});
test('restoration alone is display-only; the fixture explicitly starts a distinct fresh query',()=>{
  assert.equal(witness.actual.readDuringAbsence.oldTicket.reason,'snapshot_unavailable');
  assert.equal(witness.actual.readDuringAbsence.context,null);
  assert.equal(restore.missing.result.context,null);
  assert.equal(restore.historyAfterRestore.result.context,null);
  assert.equal(restore.historyAfterRestore.result.reason,'explicit_new_query_required');
  assert.deepEqual(restore.sequence,[
    'initial-fresh-delivery','source-unavailable-hold','source-actually-restored',
    'cold-history-no-delivery','explicit-fresh-query','new-read-delivered',
  ]);
  assert.equal(witness.restoreProbe.observedGuideSHA256,witness.actual.restored.observed.revisions.guide.sha256);
  assert.equal(normal.receiptSHA256,restore.historyAfterRestore.receiptSHA256);
  assert.equal(normal.receiptSHA256,restore.confirmedFresh.receiptSHA256);
  assert.deepEqual(pick(restore.confirmedFresh.result),['tests']);
  assert.notEqual(witness.liveEvents.find(r=>r.event==='copied-reopen').pid,
    witness.liveEvents.find(r=>r.event==='same-file-returns').pid);
  assert.equal(new Set(witness.childEvents.map(x=>x.pid)).size,6);
  assert.equal(witness.childEvents.length,6);
});
test('a cold reader cannot invent current content from the historical receipt alone',()=>{
  const result=consumeHandoff(witness.receipt,'local-workflow',{mode:'fresh'});
  assert.equal(result.reason,'fresh_result_required');
  assert.equal(result.context,null);
  const row=witness.actual.first;
  const inconsistent=structuredClone(row.observed.revisions);
  inconsistent.tests.sha256='a'.repeat(64);
  const wrong=consumeHandoff(witness.receipt,'local-workflow',{mode:'fresh',live:{
    project:'local-workflow',outcome:'partial',context:row.context,revisions:inconsistent,
  }});
  assert.equal(wrong.reason,'fresh_result_does_not_match_receipt');
  assert.equal(wrong.context,null);
});
test('one public command completes all stages from an unrelated working folder',t=>{
  const cwd=mkdtempSync(join(tmpdir(),'Kairos 全链隔离 # '));
  t.after(()=>rmSync(cwd,{recursive:true,force:true}));
  const script=fileURLToPath(new URL('../examples/integrated-handoff.mjs',import.meta.url));
  const run=args=>spawnSync(process.execPath,[script,...args],{
    cwd,encoding:'utf8',timeout:18000,env:{...process.env,TMPDIR:cwd,TEMP:cwd,TMP:cwd},
  });
  const ok=run(['--json']);
  assert.equal(ok.status,0,ok.stderr);
  assert.equal(ok.stdout,JSON.stringify(report,null,2)+'\n');
  assert.doesNotMatch(ok.stdout,/\/tmp\/|file:\/\//);
  assert.deepEqual(readdirSync(cwd),[]);
  const bad=run(['--workspace','.']);
  assert.equal(bad.status,1);
  assert.equal(bad.stdout,'');
});

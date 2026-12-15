import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync,readdirSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { compareReceiptTime } from '../examples/receipt-time-reader.mjs';
import { runReceiptTimeScope } from '../examples/receipt-time-scope.mjs';

let witness;
const publicReport=await runReceiptTimeScope({onEvidence:r=>{witness=r;}});
const rows=Object.fromEntries(publicReport.rows.map(r=>[r.case,r]));
const result=name=>rows[name].compared;
const good='matching-captured-inputs', stale='previously-delivered-source-changed', absent='copied-without-sample';

test('literal same receipt permits different time-scope readings, none a new handoff',()=>{
  assert.equal(rows[good].receiptSha256,rows[stale].receiptSha256);
  assert.equal(rows[good].receiptSha256,rows[absent].receiptSha256);
  assert.equal(result(good).comparison.state,'matched_inputs_at_sample');
  assert.equal(result(stale).comparison.state,'stale_historical');
  assert.equal(result(absent).comparison.state,'unknown_current');
  assert.deepEqual(result(absent).historical.deliveredIds,['tests']);
  for (const {compared} of publicReport.rows) {
    assert.equal(compared.historical.scope,'capture_only');
    assert.equal(compared.currentDecision,null);
    assert.equal(compared.reuseSavedBody,false);
  }
});

test('real later test-source edit changes observed digest and removes an old eligible note',()=>{
  const p=witness.physical;
  assert.deepEqual(p.at.guide,p.later.guide);
  assert.equal(p.later.tests.version,p.at.tests.version+1);
  assert.notEqual(p.later.tests.sha256,p.at.tests.sha256);
  assert.deepEqual(p.updated.context.map(r=>r.id),['tests']);
  assert.deepEqual(p.laterRead.context,[]);
  assert.equal(p.laterRead.freshRead.outcome,'no_eligible_in_window');
  assert.deepEqual(publicReport.transitions.actuallySelectedOnLaterFreshRead,[]);
  assert.deepEqual(result(stale).comparison.sourceIds,['tests']);
});

test('the recorded missing file is only a scoped gap; actual restore does not reissue the old decision',()=>{
  const gap='same-missing-path-observed', recovered='historical-hold-after-restore';
  assert.equal(rows[gap].receiptSha256,rows[recovered].receiptSha256);
  assert.equal(witness.physical.missing.observed,'ENOENT');
  assert.deepEqual(witness.physical.at,witness.physical.afterRestore);
  assert.deepEqual(witness.physical.restored.context.map(r=>r.id),['tests']);
  assert.deepEqual(result(gap).comparison,{state:'recorded_gap_still_observed',reason:'missing_input_at_sample',sourceIds:['guide']});
  assert.deepEqual(result(recovered).comparison,{state:'stale_historical',reason:'previously_missing_input_now_observed',sourceIds:['guide']});
  assert.equal(result(recovered).historical.decision,'withheld');
  assert.deepEqual(result(recovered).historical.deliveredIds,[]);
});

test('wrong or malformed current samples stay unknown; old receipt cannot supply its own expectation',()=>{
  const state=(x,why)=>assert.deepEqual(x.comparison,{state:'unknown_current',reason:why,sourceIds:[]});
  state(result('other-project-sample'),'sample_project_mismatch');
  state(result('malformed-sample'),'invalid_sample');
  state(compareReceiptTime(witness.historical.captured,'local-workflow',witness.historical.captured),'invalid_sample');
  state(compareReceiptTime(witness.historical.captured,'local-workflow',null),'no_independent_sample');
  const wrongReceipt=compareReceiptTime(witness.historical.captured,'other-project',witness.signals[good]);
  assert.deepEqual(wrongReceipt,{status:'invalid',reason:'project_mismatch'});
  const p=witness.children;
  assert.equal(p.length,7);assert.equal(new Set(p.map(x=>x.pid)).size,7);
});

test('repeatable CLI from a separate folder does not expose a project or receipt path selector',t=>{
  const cwd=mkdtempSync(join(tmpdir(),'Kairos 外部 收据 # '));
  t.after(()=>rmSync(cwd,{recursive:true,force:true}));
  const script=fileURLToPath(new URL('../examples/receipt-time-scope.mjs',import.meta.url));
  const run=args=>spawnSync(process.execPath,[script,...args],{
    cwd,encoding:'utf8',timeout:18000,env:{...process.env,TMPDIR:cwd,TEMP:cwd,TMP:cwd},
  });
  const good=run(['--json']);
  assert.equal(good.status,0,good.stderr);
  assert.equal(good.stdout,JSON.stringify(publicReport,null,2)+'\n');
  assert.doesNotMatch(good.stdout,/Verify the preview|\/tmp\/|file:\/\//);
  assert.deepEqual(readdirSync(cwd),[]);
  const refuses=run(['--receipt','unrelated.json']);
  assert.equal(refuses.status,1);
  assert.equal(refuses.stdout,'');
});

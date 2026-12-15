import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync,mkdtempSync,rmSync,writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runWorkflow } from './local-workflow.mjs';
import { receiptForCurrentRead } from './handoff-receipt.mjs';
import { runExperiment } from './coherent-read.mjs';
import { fixture as otherFixture } from './coherent-read-worker.mjs';
import { captureSplitWindow } from './sample-coherence.mjs';

const project='local-workflow';
const consumerFile=fileURLToPath(new URL('./integrated-handoff-reader.mjs',import.meta.url));
const fmt=x=>JSON.stringify(x,null,2)+'\n';
const sha=x=>createHash('sha256').update(x).digest('hex');
const selected=x=>x.context?.map(r=>r.id)??[];
const question='How do I verify the preview?';

export async function runIntegratedHandoff({onEvidence=()=>{}}={}) {
  const folder=mkdtempSync(join(tmpdir(),'Kairos 本地 手递链 '));
  const childEvents=[],liveEvents=[],sequence=[];
  let initial, first, readDuringAbsence, restored, holdDuringAbsence, coldAfterRestore, renewed;
  let originalReceipt, restoreProbe, explicit=false;
  function cold(id,scope,record,input) {
    const dir=join(folder,id);
    mkdirSync(dir,{mode:0o700});
    const bytes=fmt(record);
    writeFileSync(join(dir,'handoff-receipt.json'),bytes,{flag:'wx',mode:0o600});
    const p=spawnSync(process.execPath,[consumerFile,scope],{
      cwd:dir,encoding:'utf8',input:fmt(input),timeout:6000,killSignal:'SIGKILL',maxBuffer:32768,windowsHide:true,
    });
    if (p.error) throw p.error;
    assert.ok([0,2].includes(p.status),p.stderr);
    childEvents.push({id,pid:p.pid,exit:p.status,onlyPersistedInput:'handoff-receipt.json'});
    return {receiptSHA256:sha(bytes),exit:p.status,result:JSON.parse(p.stdout)};
  }
  const fresh=row=>({mode:'fresh',live:{project,outcome:row.freshRead.outcome,
    revisions:row.observed.revisions,context:row.context}});
  try {
    runWorkflow({
      onProcess:x=>liveEvents.push(x),
      onRead(row) {
        if (row.event==='initial') initial=row;
        if (row.event==='copied-reopen') {
          first=row;
          originalReceipt=receiptForCurrentRead(initial,row);
          const coldResult=cold('live-current-receipt',project,originalReceipt,fresh(row));
          assert.deepEqual(selected(coldResult.result),['tests']);
          sequence.push('initial-fresh-delivery');
          first={...row,coldResult};
        }
        if (row.event==='guide-unavailable') {
          assert.equal(row.context,null);
          readDuringAbsence=row;
          holdDuringAbsence=cold('guide-currently-unavailable',project,originalReceipt,
            { mode:'unavailable',reason:row.oldTicket.reason });
          assert.equal(holdDuringAbsence.result.context,null);
          sequence.push('source-unavailable-hold');
        }
        if (row.event==='same-file-returns') {
          assert.ok(explicit,'No new read before explicit fixture request');
          restored=row;
          const newReceipt=receiptForCurrentRead(initial,row);
          renewed=cold('fresh-after-explicit-query',project,newReceipt,fresh(row));
          assert.deepEqual(selected(renewed.result),['tests']);
          sequence.push('new-read-delivered');
        }
      },
      onRestore(probe) {
        restoreProbe=probe;
        sequence.push('source-actually-restored');
        coldAfterRestore=cold('historical-only-after-restore',project,originalReceipt,{mode:'history'});
        assert.equal(coldAfterRestore.result.context,null);
        sequence.push('cold-history-no-delivery');
        // The fixture driver now explicitly starts another local query.
        // The cold consumer neither schedules nor executes this step.
        explicit=true;
        sequence.push('explicit-fresh-query');
        return 'request-fresh-read';
      },
    });
    assert.ok(first && restored && explicit);
    assert.equal(restoreProbe.observedGuideSHA256,restored.observed.revisions.guide.sha256);
    assert.equal(first.coldResult.receiptSHA256,renewed.receiptSHA256);

    let otherWitness;
    const side=await runExperiment({caseName:'stable-41',onChildren:x=>{otherWitness=x;}});
    const [otherRead]=side.rows;
    assert.equal(otherRead.bound.decision,'assembled');
    assert.notEqual(otherFixture.scope,project);
    const wrong=cold('actual-different-project',otherFixture.scope,originalReceipt,{mode:'history'});
    assert.equal(wrong.exit,2);
    assert.equal(wrong.result.reason,'project_mismatch');
    let splitWitness;
    const split=await captureSplitWindow(originalReceipt,{onWitness:x=>{splitWitness=x;}});
    assert.equal(split.unboundControl.comparison.state,'matched_inputs_at_sample');
    const pieces=cold('actual-split-window',project,originalReceipt,{mode:'windows',
      fragments:split.fragments,witness:split.independentWindows});
    assert.equal(pieces.result.reason,'sample_windows_disjoint');
    assert.equal(pieces.result.context,null);

    onEvidence({childEvents,liveEvents,sequence,restoreProbe,actual:{first,readDuringAbsence,restored},
      other:{project:otherFixture.scope,otherRead,otherWitness},split,splitWitness,receipt:originalReceipt});
    return {fixture:'synthetic-integrated-local-handoff/v1',question, relevance:'The fixture declares the independent test note relevant.',
      cases:[
        {case:'normal-only-current-test',project,...first.coldResult},
        {case:'different-project',project:otherFixture.scope,actualOtherProjectRead:otherRead.bound.decision,...wrong},
        {case:'split-samples',project,matchingWithoutWindow:split.unboundControl.comparison.state,
          windows:split.fragments.map(r=>r.window),...pieces},
        {case:'restore-requires-new-query',project,sequence,missing:holdDuringAbsence,historyAfterRestore:coldAfterRestore,
          confirmedFresh:renewed},
      ]};
  } finally {rmSync(folder,{recursive:true,force:true});}
}

if (process.argv[1]===fileURLToPath(import.meta.url)) {
  const args=process.argv.slice(2);
  if (args.length>1||args.length===1&&args[0]!=='--json') {
    console.error('Usage: node examples/integrated-handoff.mjs [--json]');process.exitCode=1;
  } else {
    const r=await runIntegratedHandoff();
    if (args.length) console.log(fmt(r).trimEnd());
    else {
      console.log(r.question+' Synthetic local handoff, never an execution permission.');
      for (const x of r.cases) {
        const next=x.result??x.confirmedFresh.result;
        console.log([x.case,x.project,next.state,next.reason,selected(next).join(',')||'no context'].join(' | '));
      }
      const restore=r.cases[3];
      console.log('Restored file, old ticket only: '+restore.historyAfterRestore.result.state+' (no context).');
    }
  }
}

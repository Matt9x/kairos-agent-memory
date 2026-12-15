import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync,mkdirSync,mkdtempSync,rmSync,writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runHandoffReceipt } from './handoff-receipt.mjs';

const fmt=x=>JSON.stringify(x,null,2)+'\n';
const hash=x=>createHash('sha256').update(x).digest('hex');
const project='local-workflow';
const signal=(revisions,missing=[],scope=project)=>({schema:'synthetic-independent-source-sample/v1',project:scope,revisions,missing});

export async function runReceiptTimeScope({onEvidence=()=>{}}={}) {
  let raw;
  const receipts=await runHandoffReceipt({timelineControls:true,onEvidence:r=>{raw=r;}});
  const captured=receipts.cases.find(x=>x.id==='retains-independent');
  const paused=receipts.cases.find(x=>x.id==='missing-file');
  const at=raw.updated.observed.revisions;
  const afterRestore=raw.restored.observed.revisions;
  const later=raw.later.observed.revisions;
  assert.deepEqual(at,afterRestore);
  assert.equal(raw.unavailable.observed,'ENOENT');
  assert.equal(raw.missing.context,null);
  assert.deepEqual(raw.restored.context.map(x=>x.id),['tests']);
  assert.deepEqual(raw.later.context,[]);
  assert.equal(raw.later.freshRead.outcome,'no_eligible_in_window');
  assert.deepEqual(at.guide,later.guide);
  assert.notEqual(at.tests.sha256,later.tests.sha256);
  assert.equal(later.tests.version,at.tests.version+1);

  // Samples come from the fixture's actual current reader/probe, not from
  // any receipt claims. The cold reader has only its copied program and
  // the immutable receipt; the host separately supplies a sample on stdin.
  const cases=[
    ['matching-captured-inputs',captured,signal(at)],
    ['previously-delivered-source-changed',captured,signal(later)],
    ['same-missing-path-observed',paused,signal(null,[raw.unavailable.sourceId])],
    ['historical-hold-after-restore',paused,signal(afterRestore)],
    ['copied-without-sample',captured,null],
    ['other-project-sample',captured,signal(later,[],'other-project')],
    ['malformed-sample',captured,{...signal(at),revisions:{...at,tests:{version:2,sha256:'not-a-digest'}}}],
  ];
  const children=[];
  const root=mkdtempSync(join(tmpdir(),'Kairos 历史 回执 '));
  try {
    const rows=cases.map(([id,receipt,sample])=>{
      const destination=join(root,id);
      mkdirSync(destination,{mode:0o700});
      for (const file of ['receipt-time-reader.mjs','handoff-receipt-reader.mjs']) {
        copyFileSync(new URL('./'+file,import.meta.url),join(destination,file));
      }
      const bytes=fmt(receipt.record);
      assert.equal(hash(bytes),receipt.sha256);
      writeFileSync(join(destination,'handoff-receipt.json'),bytes,{flag:'wx',mode:0o600});
      const child=spawnSync(process.execPath,[join(destination,'receipt-time-reader.mjs'),project],{
        cwd:destination,input:sample===null?'':fmt(sample),encoding:'utf8',timeout:6000,
        killSignal:'SIGKILL',maxBuffer:16384,windowsHide:true,
      });
      if (child.error) throw child.error;
      assert.equal(child.status,0,child.stderr);
      children.push({id,pid:child.pid,exit:child.status});
      const compared=JSON.parse(child.stdout);
      assert.equal(compared.historical.scope,'capture_only');
      assert.equal(compared.currentDecision,null);
      assert.equal(compared.reuseSavedBody,false);
      return {case:id,receiptSha256:receipt.sha256,compared};
    });
    onEvidence({children,physical:{at,afterRestore,later,missing:raw.unavailable,updated:raw.updated,restored:raw.restored,laterRead:raw.later},
      historical:{captured:captured.record,paused:paused.record},signals:Object.fromEntries(cases.map(([id,,sample])=>[id,sample]))});
    return {fixture:'synthetic-receipt-compare-time/v1',
      sampleScope:'Comparison at an independent sampling point only. A historical decision is never a current handoff.',
      transitions:{ captured:at,restored:afterRestore,later,actuallySelectedOnLaterFreshRead:raw.later.context.map(r=>r.id) },
      rows};
  } finally {rmSync(root,{recursive:true,force:true});}
}
if (process.argv[1]===fileURLToPath(import.meta.url)) {
  const args=process.argv.slice(2);
  if (args.length>1 || (args.length===1&&args[0]!=='--json')) {
    console.error('Usage: node examples/receipt-time-scope.mjs [--json]'); process.exitCode=1;
  } else {
    const x=await runReceiptTimeScope();
    if (args.length) console.log(fmt(x).trimEnd());
    else {
      console.log('The receipt records a past decision; no row delivers it again.');
      console.log('Case | At capture | Independent comparison');
      for (const {case:name,compared:y} of x.rows) console.log([name,y.historical.decision,
        y.comparison.state+': '+y.comparison.reason].join(' | '));
    }
  }
}

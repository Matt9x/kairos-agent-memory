import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename,dirname,join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compareReceiptTime } from './receipt-time-reader.mjs';
import { runHandoffReceipt } from './handoff-receipt.mjs';
import { edited, tests } from './local-workflow.mjs';

const project='local-workflow';
const keys=['guide','tests'];
const files={guide:'指南.md',tests:'测试.md'};
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const variants={
  guide:[{version:2,text:edited},{version:3,text:'Preview theme is violet.\n预览主题用紫色。\n'}],
  tests:[{version:1,text:tests},{version:2,text:'Verify the preview with Playwright.\n用 Playwright 检查预览。\n'}],
};
const take=(dir,key)=>sha(readFileSync(join(dir,files[key])));
const pair=dir=>Object.fromEntries(keys.map(id=>[id,take(dir,id)]));
const expected=Object.fromEntries(keys.map(key=>[key,sha(variants[key][0].text)]));
const fmt=x=>JSON.stringify(x,null,2)+'\n';

function writer() {
  const dir=realpathSync(process.cwd());
  assert.equal(dirname(dir),realpathSync(tmpdir()));
  assert.match(basename(dir),/^kairos-sample-[A-Za-z0-9]{6}$/);
  let window=null, next=0, step=0, mode=null;
  function set(key,index) {writeFileSync(join(dir,files[key]),variants[key][index].text,{mode:0o600});}
  process.on('message',request=>{
    let result;
    if (request?.stage==='start') {
      assert.equal(mode,null);
      assert.ok(['stable','split','different'].includes(request.mode));
      mode=request.mode;
      set('guide',0);
      set('tests',mode==='split'||mode==='different'?1:0);
      result={stage:'started',step,sourceDigests:pair(dir)};
    } else if (request?.stage==='begin') {
      assert.ok(mode && window===null);
      window={token:'window-'+ ++next,project,step};
      result={stage:'opened',...window,sourceDigests:pair(dir)};
    } else if (request?.stage==='end') {
      assert.equal(window?.token,request.token);
      result={stage:'closed',...window,sourceDigests:pair(dir)};
      window=null;
    } else if (request?.stage==='switch') {
      assert.equal(mode,'split'); assert.equal(window,null); assert.equal(step,0);
      // Order matters: first the left side stops matching, only then does
      // the right side start matching. No matching pair occurs in between.
      set('guide',1);
      const first={step:++step,edited:'guide',sourceDigests:pair(dir)};
      set('tests',0);
      const second={step:++step,edited:'tests',sourceDigests:pair(dir)};
      result={stage:'switched',transitions:[first,second]};
    } else if (request?.stage==='quit') {
      assert.equal(window,null);
      process.send({stage:'done'},()=>process.disconnect());
      return;
    } else throw new Error('Unknown single-writer fixture operation');
    process.send(result);
  });
}

function exchange(child, request, stage) {
  return new Promise((resolve,reject)=>{
    const clean=()=>{child.off('message',receive);child.off('exit',exit);child.off('error',error);};
    function receive(result) {clean();if (result?.stage===stage) resolve(result);else reject(new Error('Wrong fixture reply'));}
    function exit(code) {clean();reject(new Error('Fixture writer stopped: '+code));}
    function error(cause) {clean();reject(cause);}
    child.once('message',receive); child.once('exit',exit); child.once('error',error);
    child.send(request,e=>{if(e)error(e);});
  });
}

function sample(pack) {
  return {schema:'synthetic-independent-source-sample/v1',project,
    revisions:Object.fromEntries(pack.map(x=>[x.id,{version:x.version,sha256:x.sha256}])),missing:[]};
}
const same = (a,b) => keys.every(k=>a[k]===b[k]);

export function compareWindow(receipt, fragments, proof) {
  const unknown=reason=>({coherence:'unproven',reason,
    compared:compareReceiptTime(receipt,project,null)});
  if (!Array.isArray(proof)) return unknown('no_independent_window_witness');
  if (!Array.isArray(fragments) || fragments.length!==keys.length
      || !keys.every(k=>fragments.some(f=>f.id===k))) return unknown('incomplete_source_coverage');
  if (new Set(fragments.map(s=>s.window)).size!==1) return unknown('sample_windows_disjoint');
  const entries=proof.filter(w=>w?.begin?.token===fragments[0].window);
  if (entries.length!==1 || !entries[0].end) return unknown('unrecognized_sample_window');
  const [{begin,end}]=entries;
  if (begin.stage!=='opened' || end.stage!=='closed' || begin.token!==end.token
      || begin.project!==project || end.project!==project || begin.step!==end.step
      || !begin.sourceDigests || !end.sourceDigests || !same(begin.sourceDigests,end.sourceDigests)
      || fragments.some(f=>f.step!==begin.step || f.sha256!==begin.sourceDigests[f.id])) return unknown('sample_not_bound_to_window');
  return {coherence:'one_witnessed_window',reason:'both_sources_observed_while_writer_held',
    compared:compareReceiptTime(receipt,project,sample(fragments))};
}

async function runCase(name, mode, exposeProof, receipt, onWitness) {
  const dir=mkdtempSync(join(tmpdir(),'kairos-sample-'));
  const child=fork(fileURLToPath(import.meta.url),['--fixture-writer'],{cwd:dir,execArgv:[],
    stdio:['ignore','ignore','inherit','ipc'],timeout:7000,killSignal:'SIGKILL'});
  const finished=once(child,'close').catch(error=>[null,error?.code ?? 'process-error']);
  try {
    const initial=await exchange(child,{stage:'start',mode},'started');
    const captures=[],fragments=[], timeline=[initial];
    async function window(sources) {
      const begin=await exchange(child,{stage:'begin'},'opened');
      for (const id of sources) {
        const digest=take(dir,id);
        const variant=variants[id].find(v=>sha(v.text)===digest);
        assert.ok(variant,'Unknown fixture bytes');
        fragments.push({id,sha256:digest,version:variant.version,window:begin.token,step:begin.step});
      }
      const end=await exchange(child,{stage:'end',token:begin.token},'closed');
      captures.push({begin,end});
    }
    if (mode==='split') {
      await window(['guide']);
      const {transitions}=await exchange(child,{stage:'switch'},'switched');
      timeline.push(...transitions);
      await window(['tests']);
    } else await window(keys);
    await exchange(child,{stage:'quit'},'done');
    assert.deepEqual(await finished,[0,null]);
    onWitness({name,writerPid:child.pid,readerPid:process.pid,capturedStates:captures});
    const legacy = compareReceiptTime(receipt,project,sample(fragments));
    return {case:name,fragments,timeline,independentWindows:exposeProof?captures:null,
      // Deliberately pass fragments lacking one witness window as one
      // sample in this control. This violates the older caller contract.
      unboundControl:legacy,
      witnessed:compareWindow(receipt,fragments,exposeProof?captures:null)};
  } finally {
    if (child.exitCode===null && child.signalCode===null) child.kill('SIGKILL');
    await finished;
    rmSync(dir,{recursive:true,force:true});
  }
}

export function captureSplitWindow(receipt, { onWitness=()=>{} }={}) {
  return runCase('split-matching-fragments','split',true,receipt,onWitness);
}

export async function runSampleCoherence({onEvidence=()=>{}}={}) {
  let producer;
  const original=await runHandoffReceipt({onEvidence:raw=>{producer=raw;}});
  const {record:receipt,sha256:receiptSHA256}=original.cases.find(x=>x.id==='retains-independent');
  assert.equal(sha(fmt(receipt)),receiptSHA256);
  const known=producer.updated.observed.revisions;
  for (const id of keys) {
    assert.equal(known[id].sha256,expected[id]);
    assert.equal(known[id].version,variants[id][0].version);
  }
  const cases=[
    ['stable-matching-window','stable',true],
    ['split-matching-fragments','split',true],
    ['stable-current-difference','different',true],
    ['scope-signal-missing','stable',false],
  ];
  const rows=[],children=[];
  for (const [name,mode,proof] of cases) rows.push(await runCase(name,mode,proof,receipt,pid=>children.push(pid)));
  onEvidence({children,fixtureBytes:variants,receipt});
  return {fixture:'synthetic-sample-window/v1',receiptSHA256,expectedSources:known,rows};
}

if (process.argv[1]===fileURLToPath(import.meta.url)) {
  if (process.argv[2]==='--fixture-writer' && process.send && process.argv.length===3) writer();
  else {
    const args=process.argv.slice(2);
    if (args.length>1 || (args.length===1&&args[0]!=='--json')) {
      console.error('Usage: node examples/sample-coherence.mjs [--json]');process.exitCode=1;
    } else {
      const x=await runSampleCoherence();
      if (args.length) console.log(fmt(x).trimEnd());
      else {
        console.log('Real disposable files; compare a past receipt, never reissue its decision.');
        console.log('Case | Unbound fingerprint control | With a witnessed capture window');
        for (const r of x.rows) console.log([r.case,r.unboundControl.comparison.state,
          r.witnessed.compared.comparison.state+' ('+r.witnessed.reason+')'].join(' | '));
      }
    }
  }
}

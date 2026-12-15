import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync,readdirSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { compareWindow,runSampleCoherence } from '../examples/sample-coherence.mjs';

let proof;
const result=await runSampleCoherence({onEvidence:x=>{proof=x;}});
const by=Object.fromEntries(result.rows.map(r=>[r.case,r]));
const find=(name)=>by[name];
const sha=text=>createHash('sha256').update(text).digest('hex');

test('the counterexample samples matching bytes in two actually disjoint held windows',()=>{
  const r=find('split-matching-fragments');
  assert.deepEqual(r.fragments.map(x=>[x.id,x.window,x.step]),[['guide','window-1',0],['tests','window-2',2]]);
  assert.ok(r.fragments.every(x=>x.sha256===result.expectedSources[x.id].sha256&&x.version===result.expectedSources[x.id].version));
  assert.deepEqual(r.timeline.map(x=>[x.step,x.edited??'initial']),[[0,'initial'],[1,'guide'],[2,'tests']]);
  const mask=r.timeline.map(x=>['guide','tests'].map(id=>x.sourceDigests[id]===result.expectedSources[id].sha256));
  assert.deepEqual(mask,[[true,false],[false,false],[false,true]]);
  assert.equal(r.unboundControl.comparison.state,'matched_inputs_at_sample');
  assert.equal(r.witnessed.reason,'sample_windows_disjoint');
  assert.equal(r.witnessed.compared.comparison.state,'unknown_current');
});

test('window coverage and matching are different; neither reissues a decision',()=>{
  const good=find('stable-matching-window');
  const different=find('stable-current-difference');
  const missing=find('scope-signal-missing');
  assert.equal(good.independentWindows.length,1);
  assert.deepEqual(good.fragments.map(r=>r.window),['window-1','window-1']);
  assert.equal(good.witnessed.coherence,'one_witnessed_window');
  assert.equal(good.witnessed.compared.comparison.state,'matched_inputs_at_sample');
  assert.equal(different.witnessed.coherence,'one_witnessed_window');
  assert.equal(different.witnessed.compared.comparison.state,'stale_historical');
  assert.deepEqual(different.witnessed.compared.comparison.sourceIds,['tests']);
  assert.equal(missing.independentWindows,null);
  assert.equal(missing.unboundControl.comparison.state,'matched_inputs_at_sample');
  assert.equal(missing.witnessed.reason,'no_independent_window_witness');
  for (const x of result.rows) assert.equal(x.witnessed.compared.currentDecision,null);
});

test('incomplete fragments or misbound evidence withhold instead of being reconstructed',()=>{
  const r=find('stable-matching-window');
  const refs=structuredClone(r.fragments), windows=structuredClone(r.independentWindows);
  assert.equal(compareWindow(proof.receipt,refs.slice(0,1),windows).reason,'incomplete_source_coverage');
  refs[1].step++;
  assert.equal(compareWindow(proof.receipt,refs,windows).reason,'sample_not_bound_to_window');
  refs[1].step--;
  assert.equal(compareWindow(proof.receipt,refs,[...windows,...windows]).reason,'unrecognized_sample_window');
  windows[0].end.sourceDigests.tests='a'.repeat(64);
  assert.equal(compareWindow(proof.receipt,refs,windows).reason,'sample_not_bound_to_window');
});

test('writer and reader are separate actual processes with digests over the real known bytes',()=>{
  assert.equal(proof.children.length,4);
  assert.equal(new Set(proof.children.map(x=>x.writerPid)).size,4);
  assert.ok(proof.children.every(x=>x.readerPid!==x.writerPid));
  for (const id of ['guide','tests']) assert.equal(result.expectedSources[id].sha256,sha(proof.fixtureBytes[id][0].text));
  const windows=proof.children.find(c=>c.name==='split-matching-fragments').capturedStates;
  assert.deepEqual(windows.map(w=>[w.begin.token,w.begin.step,w.end.token,w.end.step]),
    [['window-1',0,'window-1',0],['window-2',2,'window-2',2]]);
});

test('CLI from a different current directory stays deterministic and has no path parameter',t=>{
  const dir=mkdtempSync(join(tmpdir(),'Kairos 两批 # '));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const script=fileURLToPath(new URL('../examples/sample-coherence.mjs',import.meta.url));
  function run(args) {return spawnSync(process.execPath,[script,...args],{
    cwd:dir,encoding:'utf8',timeout:18000,env:{...process.env,TMPDIR:dir,TEMP:dir,TMP:dir},
  });}
  const ok=run(['--json']);
  assert.equal(ok.status,0,ok.stderr);
  assert.equal(ok.stdout,JSON.stringify(result,null,2)+'\n');
  assert.deepEqual(readdirSync(dir),[]);
  const bad=run(['--workspace','.']);
  assert.equal(bad.status,1);
  assert.equal(bad.stdout,'');
});

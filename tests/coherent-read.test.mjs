import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { runExperiment } from '../examples/coherent-read.mjs';
import { bindSample, fixture } from '../examples/coherent-read-worker.mjs';

const root=fileURLToPath(new URL('../',import.meta.url));
const reports=[];
const result=await runExperiment({onChildren:x=>reports.push(x)});
const by=name=>result.rows.find(row=>row.name===name);
const named=row=>row.plain.items.map(x=>x.id);
const hash=value=>createHash('sha256').update(value).digest('hex');
const [older,newer]=fixture.publications;

test('ten controlled two-process reads match the frozen observations and phase order', () => {
  assert.equal(result.protocol,fixture.protocol);
  assert.equal(result.rows.length,10);
  for (const [i,row] of result.rows.entries()) {
    const spec=fixture.cases[i], processes=reports[i];
    assert.equal(row.name,spec.name);
    assert.equal(row.action,spec.action);
    assert.deepEqual(named(row),spec.plain);
    assert.equal(row.bound.generation,spec.bound);
    assert.equal(row.bound.reason,spec.reason);
    assert.deepEqual(row.bound.mismatch,spec.mismatch);
    assert.equal(row.bound.decision,spec.bound===null?'withheld':'assembled');
    assert.equal(row.bound.evidence,spec.bound===null?'unknown':'matched_sample');
    assert.deepEqual(row.bound.items,spec.bound===null?null:row.plain.items);
    assert.deepEqual(row.barrier.map(x=>x.stage),['left-read','writes-complete','right-read']);
    assert.equal(row.barrier[0].guideSHA256,row.observed.guide.sha256);
    assert.equal(row.barrier[0].manifestSHA256,row.observed.before.sha256 ?? null);
    assert.equal(row.barrier[2].swatchSHA256,row.observed.swatch.sha256 ?? null);
    assert.equal(row.barrier[2].manifestSHA256,row.observed.after.sha256 ?? null);
    assert.deepEqual([processes.name,processes.readerExit,processes.writerExit],[row.name,[0,null],[0,null]]);
    assert.ok(processes.reader>0&&processes.writer>0&&processes.reader!==processes.writer);
  }
  assert.equal(new Set(reports.flatMap(p=>[p.reader,p.writer])).size,20);
});

test('each mixed read has two individually eligible receipts but neither shared publication is proven', () => {
  const fixed=by('mix-standing-manifest'), switcher=by('switch-during-read');
  for (const r of [fixed,switcher]) {
    assert.deepEqual(named(r),['guide-41','swatch-42']);
    assert.equal(r.observed.guide.sha256,older.sourceSHA256.guide);
    assert.equal(r.observed.swatch.sha256,newer.sourceSHA256.swatch);
    assert.deepEqual(r.plain.items.map(x=>x.refs[0]),[
      { sourceId:'guide',sourceVersion:'r41',sourceDigest:older.sourceSHA256.guide },
      { sourceId:'swatch',sourceVersion:'r42',sourceDigest:newer.sourceSHA256.swatch },
    ]);
    assert.equal(r.bound.items,null);
  }
  assert.equal(fixed.observed.before.sha256,fixed.observed.after.sha256);
  assert.deepEqual(fixed.barrier[1].writes,[{kind:'swatch',sha256:newer.sourceSHA256.swatch}]);
  assert.equal(switcher.observed.before.sha256,older.manifestSHA256);
  assert.equal(switcher.observed.after.sha256,newer.manifestSHA256);
  assert.deepEqual(switcher.barrier[1].writes,[
    {kind:'guide',sha256:newer.sourceSHA256.guide},
    {kind:'swatch',sha256:newer.sourceSHA256.swatch},
    {kind:'manifest',sha256:newer.manifestSHA256},
  ]);
});

test('stable pins and both matching digests allow exactly the correct published notes', () => {
  for (const pub of fixture.publications) {
    const row=by('stable-'+pub.generation);
    assert.equal(hash(pub.manifest),pub.manifestSHA256);
    assert.equal(row.observed.before.sha256,pub.manifestSHA256);
    assert.equal(row.observed.after.sha256,pub.manifestSHA256);
    for (const kind of ['guide','swatch']) {
      assert.equal(hash(row.observed[kind].content),pub.sourceSHA256[kind]);
      assert.deepEqual(row.bound.items.find(i=>i.id===kind+'-'+pub.generation).refs,[{
        sourceId:kind,sourceVersion:'r'+pub.generation,sourceDigest:pub.sourceSHA256[kind],
      }]);
    }
    assert.deepEqual(row.barrier[1].writes,[]);
  }
  // A bad join to another eligibility result must not borrow this proof.
  const snapshot=by('stable-41').observed, good=by('stable-41').plain, wrong=by('stable-42').plain;
  assert.equal(bindSample(snapshot,result.trustedCapsule,wrong).reason,'read_not_eligible');
  const receipt=structuredClone(good);
  receipt.items[0].refs[0].sourceDigest=older.sourceSHA256.swatch;
  assert.equal(bindSample(snapshot,result.trustedCapsule,receipt).reason,'read_not_eligible');
});

test('unknown authority, changed manifests and unknown sources are distinct from a coherent pair', () => {
  const missing=by('missing-manifest'), inactive=by('missing-pins'), unpinned=by('unregistered-manifest');
  assert.equal(missing.observed.before.reason,'ENOENT');
  assert.equal(missing.observed.after.reason,'ENOENT');
  assert.equal(inactive.observed.before.sha256,older.manifestSHA256);
  assert.equal(inactive.pins,false);
  assert.equal(unpinned.observed.before.sha256,fixture.unrecognizedSHA256);
  assert.equal(JSON.parse(unpinned.observed.before.content).generation,41);
  assert.equal(unpinned.observed.before.sha256,unpinned.observed.after.sha256);
  const advance=by('advance-manifest-alone');
  assert.deepEqual(named(advance),['guide-41','swatch-41']);
  assert.equal(advance.bound.reason,'manifest_changed');
  const draft=by('unpublished-edit'), absent=by('unavailable-source');
  assert.equal(draft.observed.swatch.sha256,hash(fixture.draft));
  assert.deepEqual(draft.bound.mismatch,['swatch']);
  assert.equal(absent.observed.swatch.status,'unavailable');
  assert.equal(absent.observed.swatch.reason,'ENOENT');
  for (const r of [missing,inactive,unpinned,advance,draft,absent]) assert.equal(r.bound.items,null);
});

test('the public CLI is deterministic from a minimal isolated copy and cleans up fresh-run fixtures', t => {
  const directory=mkdtempSync(join(tmpdir(),'Kairos 一致读取 '));
  t.after(()=>rmSync(directory,{recursive:true,force:true}));
  const scratch=join(directory,'临时 目录');
  mkdirSync(scratch);
  const entry='examples/coherent-read.mjs';
  for (const path of [entry,'examples/coherent-read-worker.mjs','examples/coherent-read-cases.json',
    'examples/ranked-recall.mjs','src/features/memory/memoryCore.mjs','src/data/localDataCore.mjs']) {
    const target=join(directory,path);
    mkdirSync(dirname(target),{recursive:true});
    copyFileSync(join(root,path),target);
  }
  const run=(...args)=>spawnSync(process.execPath,[join(directory,entry),...args],{
    cwd:scratch,env:{...process.env,TMPDIR:scratch,TMP:scratch,TEMP:scratch},
    timeout:30000,encoding:'utf8',maxBuffer:1024*1024,
  });
  const json=run('--json');
  assert.equal(json.status,0,json.stderr);
  assert.deepEqual(JSON.parse(json.stdout),result);
  assert.equal(run('--json').stdout,json.stdout);
  const bad=run('--directory','not-used');
  assert.equal(bad.status,1);
  assert.equal(bad.stdout,'');
  assert.match(bad.stderr,/Usage/);
  assert.deepEqual(readdirSync(scratch),[]);
});

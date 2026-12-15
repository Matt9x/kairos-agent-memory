import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { parseSections, runSourceScope } from '../examples/source-scope.mjs';

const observations = [];
const report = runSourceScope({onCapture:r=>observations.push(r)});
const rows = Object.fromEntries(report.rows.map(row=>[row.case,row]));
const check = (row,id)=>rows[row].checks.find(c=>c.id===id);
const digest = text=>createHash('sha256').update(text).digest('hex');

test('an unrelated real edit changes the file digest but not the declared anchor digests', () => {
  const row = rows['credits-only'];
  assert.deepEqual(row.strict,['independent']);
  assert.deepEqual(row.anchored,['palette','contrast','together','independent']);
  const first=observations.find(r=>r.label==='saved');
  const last=observations.find(r=>r.label==='credits-only');
  assert.equal(report.baseline.wholeDigest,digest(first.guide));
  assert.equal(row.wholeDigest,digest(last.guide));
  assert.notEqual(row.wholeDigest,report.baseline.wholeDigest);
  assert.equal(last.guide.replace('Tuesday','Monday').replace('周二','周一'),first.guide);
  assert.equal(first.support,last.support);
  for (const id of ['palette','contrast']) assert.equal(row.anchors[id].current,report.baseline.anchors[id]);
  assert.equal(row.anchors.credits.state,'changed');
  assert.equal(check('credits-only','together').core,'returned');
});

test('one changed dependency is enough; the actual core still filters a changed anchor', () => {
  assert.deepEqual(rows['palette-edited'].anchored,['contrast','independent']);
  assert.deepEqual(rows['contrast-edited'].anchored,['palette','independent']);
  assert.deepEqual(rows['both-dependencies-edited'].anchored,['independent']);
  assert.deepEqual(check('contrast-edited','together'),{
    id:'together',outcome:'reference_changed',required:['guide#palette','guide#contrast'],
    references:['guide#palette','guide#contrast'],core:'filtered',
  });
  assert.equal(rows['contrast-edited'].anchors.palette.state,'same');
  assert.equal(check('both-dependencies-edited','palette').core,'filtered');
});

test('ambiguous, absent or unproven anchors do not become current references', () => {
  const duplicate = rows['duplicate-palette'];
  assert.equal(duplicate.anchors.palette.occurrences,2);
  assert.equal(duplicate.anchors.palette.state,'ambiguous');
  assert.equal(duplicate.anchors.palette.current,null);
  const observed=observations.find(r=>r.label==='duplicate-palette').guide;
  const blocks=observed.split('\n\n').filter(b=>b.startsWith('## anchor:palette')).map(b=>b.trimEnd());
  assert.equal(blocks[0],blocks[1]);
  assert.equal(rows['missing-palette'].anchors.palette.state,'missing');
  for (const name of ['missing-palette','duplicate-palette']) {
    assert.deepEqual(rows[name].anchored,['contrast','independent']);
    assert.equal(check(name,'palette').outcome,'anchor_unknown');
    assert.equal(check(name,'palette').core,'not_submitted');
  }
  assert.equal(check('no-declared-scope','together').outcome,'scope_unknown');
  assert.equal(check('incomplete-refs','together').outcome,'reference_set_incomplete');
  for (const name of ['no-declared-scope','incomplete-refs']) {
    assert.equal(rows[name].wholeDigest,report.baseline.wholeDigest);
    assert.deepEqual(rows[name].anchored,['palette','contrast','independent']);
    assert.equal(check(name,'together').core,'not_submitted');
  }
  assert.equal(rows['unsupported-format'].parse,'invalid_format');
  assert.equal(rows['file-unavailable'].parse,'file_unavailable');
  for (const name of ['unsupported-format','file-unavailable']) assert.deepEqual(rows[name].anchored,['independent']);
});

test('parser is bounded and only handles exact structured bilingual UTF-8 blocks', () => {
  const source=observations.find(r=>r.label==='saved').guide;
  const seen=parseSections(Buffer.from(source));
  assert.equal(seen.status,'supported');
  assert.equal(seen.sectionHashes,3);
  const palette=seen.table.get('palette');
  assert.equal(palette.digest,digest('EN: Preview theme is teal.\nZH: 预览主题用青色。\n'));
  for (const bytes of [Buffer.from(source.replaceAll('\n','\r\n')),Buffer.from('\uFEFF'+source),
    Buffer.from([0xff,0xfe]),Buffer.alloc(4097),Buffer.from(source.replace('ZH:','XX:')),Buffer.from(source.trimEnd())]) {
    const x=parseSections(bytes);
    assert.equal(x.status,'invalid_format');
    assert.equal(x.table.size,0);
    assert.equal(x.sectionHashes,0);
  }
  assert.deepEqual(rows['credits-only'].work.reads.map(r=>r.status),['read','read']);
  assert.equal(rows['credits-only'].work.fileReads,2);
  assert.equal(rows['credits-only'].work.guideParsePasses,1);
  assert.equal(rows['credits-only'].work.anchorHashes,3);
  assert.equal(rows['file-unavailable'].work.fileAttempts,2);
  assert.equal(rows['file-unavailable'].work.fileReads,1);
  assert.equal(rows['file-unavailable'].work.guideParsePasses,0);
});

test('CLI is deterministic from outside the repo and leaves no generated files there', t=>{
  const cwd=mkdtempSync(join(tmpdir(),'Kairos source scope 校验 '));
  t.after(()=>rmSync(cwd,{recursive:true,force:true}));
  const script=fileURLToPath(new URL('../examples/source-scope.mjs',import.meta.url));
  const launch=args=>spawnSync(process.execPath,[script,...args],{
    cwd,encoding:'utf8',timeout:6000,env:{...process.env,TMPDIR:cwd,TEMP:cwd,TMP:cwd},
  });
  const out=launch(['--json']);
  assert.equal(out.status,0,out.stderr);
  assert.equal(out.stdout,JSON.stringify(report,null,2)+'\n');
  assert.doesNotMatch(out.stdout,/file:\/\/|\/tmp\//);
  assert.deepEqual(readdirSync(cwd),[]);
  const invalid=launch(['--guide','../not-a-fixture']);
  assert.equal(invalid.status,1);
  assert.equal(invalid.stdout,'');
  assert.deepEqual(readdirSync(cwd),[]);
});

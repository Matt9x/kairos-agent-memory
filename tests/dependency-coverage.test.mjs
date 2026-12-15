import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { closeDeclared, readDeclarations, runDependencyCoverage } from '../examples/dependency-coverage.mjs';

const captured=[];
const report=runDependencyCoverage({onCapture:r=>captured.push(r)});
const rows=Object.fromEntries(report.rows.map(r=>[r.case,r]));
const trace=(row,id)=>rows[row].closureAudit.find(r=>r.id===id);
const raw=(name,key)=>captured.find(r=>r.name===name)[key];
const digest=text=>createHash('sha256').update(text).digest('hex');

test('a second-hop byte edit passes the direct-only control but not the actual closed source check',()=>{
  const { initial, 'credits-only':unrelated, 'second-hop-contrast':deep, 'owner-edited':owner }=rows;
  assert.notEqual(deep.guideDigest,initial.guideDigest);
  assert.equal(deep.registryDigest,initial.registryDigest);
  assert.equal(digest(raw('second-hop-contrast','guide')),deep.guideDigest);
  assert.equal(raw('second-hop-contrast','guide').replace('sepia','grayscale').replace('棕褐色','灰阶'),raw('saved','guide'));
  for (const id of ['card','layout','tone','caption','credits']) assert.equal(deep.anchors[id],initial.anchors[id]);
  assert.notEqual(deep.anchors.contrast,initial.anchors.contrast);
  assert.deepEqual(deep.direct,['headline','layout-note','caption','independent']);
  assert.deepEqual(deep.closed,['caption','independent']);
  assert.deepEqual(deep.whole,['independent']);
  for (const id of ['headline','layout-note']) assert.equal(trace('second-hop-contrast',id).core,'filtered');
  assert.deepEqual(unrelated.closed,initial.closed);
  assert.deepEqual(unrelated.whole,['independent']);
  assert.deepEqual(owner.direct,['layout-note','caption','independent']);
  assert.deepEqual(owner.closed,owner.direct);
});

test('a closed diamond records the shared descendant and historical reference once',()=>{
  const start=report.baseline.required.card;
  assert.deepEqual(start.ids,['card','contrast','layout','tone']);
  assert.deepEqual(start.edges,['card>layout','card>tone','layout>contrast','tone>contrast']);
  assert.deepEqual(start.shared,['contrast']);
  assert.deepEqual(report.baseline.refs.headline.map(r=>r.sourceId),start.ids.map(id=>'guide#'+id));
  const matches=report.baseline.refs.headline.filter(r=>r.sourceId==='guide#contrast');
  assert.equal(matches.length,1);
  assert.equal(matches[0].sourceDigest,rows.initial.anchors.contrast);
  assert.equal(rows['second-hop-contrast'].work.dataRead,2);
  assert.equal(rows['second-hop-contrast'].work.registryRead,1);
  assert.equal(rows['second-hop-contrast'].work.parses,1);
});

test('absence, cycles, unresolved anchors and a known rewiring do not become partial success',()=>{
  const expected={
    'registry-missing':['registry_missing',['independent']],
    'reachable-leaf-undeclared':['node_undeclared',['caption','independent']],
    cycle:['cycle',['caption','independent']],
    'same-set-rewired':['declaration_changed',['layout-note','caption','independent']],
    'second-hop-anchor-missing':['anchor_unverified',['caption','independent']],
  };
  for (const [name,[status,remaining]] of Object.entries(expected)) {
    const row=rows[name], reason=trace(name,'headline');
    assert.equal(reason.status,status);
    assert.equal(reason.core,'not_submitted');
    assert.deepEqual(row.closed,remaining);
  }
  assert.equal(trace('reachable-leaf-undeclared','headline').at,'contrast');
  assert.equal(trace('second-hop-anchor-missing','headline').at,'contrast');
  assert.equal(rows['second-hop-anchor-missing'].registryDigest,rows.initial.registryDigest);
  const rewired=trace('same-set-rewired','headline');
  assert.deepEqual(rewired.ids,report.baseline.required.card.ids);
  assert.notDeepEqual(rewired.edges,report.baseline.required.card.edges);
  assert.equal(rows['same-set-rewired'].guideDigest,rows.initial.guideDigest);
  assert.notEqual(rows['same-set-rewired'].registryDigest,rows.initial.registryDigest);
});

test('declared leaves are explicit; malformed or duplicated node declarations fail closed',()=>{
  const model=JSON.parse(raw('saved','registry'));
  assert.equal(readDeclarations(null).status,'registry_missing');
  assert.equal(readDeclarations(Buffer.from('[]')).status,'registry_invalid');
  const at=(snapshot,key)=>snapshot.nodes.find(n=>n.id===key);
  const parse=x=>readDeclarations(Buffer.from(JSON.stringify(x)));
  const leaf=structuredClone(model);
  delete at(leaf,'contrast').uses;
  assert.equal(parse(leaf).status,'registry_invalid');
  const duplicate=structuredClone(model);
  duplicate.nodes.push({...at(duplicate,'contrast')});
  assert.equal(parse(duplicate).status,'registry_invalid');
  const reordered=structuredClone(model);
  reordered.nodes.reverse();
  at(reordered,'card').uses.reverse();
  assert.deepEqual(closeDeclared(parse(reordered),'card'),report.baseline.required.card);
});

test('public CLI runs the same comparison outside the checkout and exposes no fixture path selector',t=>{
  const cwd=mkdtempSync(join(tmpdir(),'Kairos 两跳 # '));
  t.after(()=>rmSync(cwd,{recursive:true,force:true}));
  const script=fileURLToPath(new URL('../examples/dependency-coverage.mjs',import.meta.url));
  function run(args) {return spawnSync(process.execPath,[script,...args],{
    cwd,encoding:'utf8',timeout:6000,env:{...process.env,TMPDIR:cwd,TEMP:cwd,TMP:cwd},
  });}
  const ok=run(['--json']);
  assert.equal(ok.status,0,ok.stderr);
  assert.equal(ok.stdout,JSON.stringify(report,null,2)+'\n');
  assert.doesNotMatch(ok.stdout,/file:\/\/|\/tmp\//);
  assert.deepEqual(readdirSync(cwd),[]);
  const no=run(['--registry','outside.json']);
  assert.equal(no.status,1);
  assert.equal(no.stdout,'');
  assert.deepEqual(readdirSync(cwd),[]);
});

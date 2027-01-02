// Old-only seal. This program does not need either source archive or any current-version file.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {dirname,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {readFileSync,writeFileSync,existsSync} from 'node:fs';
const here=dirname(fileURLToPath(import.meta.url));
const prior=resolve(here,existsSync(resolve(here,'../helper-pilot'))?'../helper-pilot':'../new-helper-pilot');
const sha=raw=>createHash('sha256').update(raw).digest('hex');
const fingerprint=path=>sha(readFileSync(path));
const oldFiles=['DESIGN.zh-CN.md','old.mjs','probe.mjs','guard.mjs','witness.mjs','pilot.mjs','verify.mjs',
  'test.mjs','summary.json','witnesses.json','audit.json'];
const inputs=Object.fromEntries(oldFiles.map(f=>[f,fingerprint(resolve(prior,f))]));
assert.equal(inputs['witnesses.json'],'e373d6d0c595cfed895d68ddacaa20560adfab1f3a4fb80b6d4a5db91753de88');
assert.equal(inputs['audit.json'],'5487963e00deb6bb29bf607d2b2da65e73df65eb26174dcf658cf36c7fdb49cb');
const table=JSON.parse(readFileSync(resolve(prior,'witnesses.json'),'utf8'));
const rows=table.rows.map(row=>{
  const {id,slot,fileSha256,offset,representativeEdge,first,contrast,wholeBodyClosed}=row;
  const matching=row.edges.filter(e=>e.arityMatch);
  assert.equal(representativeEdge,(matching.length?matching:row.edges).map(e=>e.edge).sort()[0]);
  if(contrast)assert.ok(contrast.length===2 && wholeBodyClosed && matching.length);
  return {id,slot,fileSha256,offset,representativeEdge,first,contrast,wholeBodyClosed,
          arityMatched:!!matching.length};
});
assert.equal(rows.length,49);
assert.equal(new Set(rows.map(r=>r.id)).size,49);
assert.equal(rows.filter(r=>r.wholeBodyClosed).length,12);
assert.equal(rows.filter(r=>r.contrast).length,4);
const write=(f,obj)=>{
  const text=JSON.stringify(obj,null,2)+'\n',file=resolve(here,f);
  if(existsSync(file))assert.equal(fingerprint(file),sha(text),'old seal differs');
  else writeFileSync(file,text,{flag:'wx'});
  return sha(text);
};
const rules=fingerprint(resolve(here,'PLAN.zh-CN.md'));
const plan=write('PLAN.json',{schema:'seen-helper-check/1',rules,inputs,
  oldManifest:table.oldManifest,interpreter:table.originalInterpreter,rows});
const seal=write('SEAL.json',{rules,plan,freezer:fingerprint(fileURLToPath(import.meta.url))});
console.log(JSON.stringify({rules,plan,seal,tiers:[49,12,4]}));

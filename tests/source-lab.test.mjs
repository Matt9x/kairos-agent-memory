import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { loadSourceReplay, page } from '../examples/recovery/build.mjs';
import { runSourceScope } from '../examples/source-scope.mjs';
import { runDependencyCoverage } from '../examples/dependency-coverage.mjs';

const digest=(x,to='hex')=>createHash('sha256').update(x).digest(to);
const frozen=loadSourceReplay();
const output=x=>JSON.stringify(x,null,2)+'\n';

test('both frozen, actual-file reports still yield the archived observations',()=>{
  const f=runSourceScope();
  const seen=[];
  const chain=runDependencyCoverage({onCapture:r=>seen.push(r)});
  assert.equal(digest(output(f)),frozen.provenance.flat.sha256);
  assert.equal(digest(output(chain)),frozen.provenance.chain.sha256);
  const start=seen.find(r=>r.name==='saved');
  for (const row of frozen.cases) {
    const gathered=seen.find(r=>r.name===row.case);
    assert.deepEqual(row.row,chain.rows.find(r=>r.case===row.case));
    assert.equal(row.guideChanged,gathered.guide!==start.guide);
    assert.equal(row.beforeSHA256,digest(start[row.where]));
    assert.equal(row.afterSHA256,digest(gathered[row.where]));
    if (row.where==='guide') {
      for (const locale of ['en','zh']) {
        assert.ok(start.guide.includes(row.before[locale]));
        assert.ok(gathered.guide.includes(row.after[locale]));
      }
    } else {
      assert.equal(row.after,null);
      const node=JSON.parse(row.before.en);
      assert.deepEqual(node,{id:'contrast',uses:[]});
      assert.deepEqual(JSON.parse(start.registry).nodes.find(n=>n.id==='contrast'),node);
      assert.equal(JSON.parse(gathered.registry).nodes.find(n=>n.id==='contrast'),undefined);
    }
  }
  assert.deepEqual(frozen.flat.row,f.rows.find(r=>r.case==='credits-only'));
  assert.deepEqual(frozen.cases.map(r=>['whole','direct','closed'].map(k=>r.row[k].length)),[
    [1,4,4],[1,4,2],[4,4,2],
  ]);
});

test('only the optional page includes a third chapter and only hash-pinned inline assets',()=>{
  const legacy=page({frames:[]},{rows:[]});
  const combined=page({frames:[]},{rows:[]},frozen);
  assert.equal(combined,page({frames:[]},{rows:[]},frozen));
  assert.doesNotMatch(legacy,/source-lab-template|const sourceReplay/);
  assert.match(combined,/source-lab-template/);
  assert.doesNotMatch(combined,/<script[^>]*\bsrc|<link[^>]*href="(?!data:)|\bhttp:/);
  assert.throws(()=>page({frames:[]},null,frozen),/Lab navigation/);
  for (const tag of ['style','script']) {
    const [one,...extra]=[...combined.matchAll(new RegExp('<'+tag+'>(.*?)</'+tag+'>','gs'))];
    assert.equal(extra.length,0);
    assert.ok(combined.includes(tag+"-src 'sha256-"+digest(one[1],'base64')+"'"));
    if (tag==='script') assert.deepEqual(JSON.parse(/^const sourceReplay = (.*);$/m.exec(one[1])[1]),frozen);
  }
});

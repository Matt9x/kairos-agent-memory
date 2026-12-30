// Pure arithmetic over the separately sealed plan and redacted observations.
import assert from 'node:assert/strict';
import {readFileSync,existsSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {dirname,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
const here=dirname(fileURLToPath(import.meta.url));
const input=f=>readFileSync(resolve(here,f));
const digest=f=>createHash('sha256').update(input(f)).digest('hex');
const read=f=>JSON.parse(input(f));
const s=read('SEAL.json'),p=read('PLAN.json'),r=read('results.json');
assert.equal(digest('SEAL.json'),'c1460b7e8ca138e822ecd62d0b765e4ca91a5f83f27a5581571388ba3368e556');
assert.equal(r.seal,digest('SEAL.json'));
assert.equal(s.plan,digest('PLAN.json'));
assert.equal(s.rules,digest('PLAN.zh-CN.md'));
assert.equal(s.freezer,digest('freeze.mjs'));
assert.equal(digest('results.json'),'03c4ac01e728e97b254b8a2de5db8e69c33fdae89b190e0ae352f3c49403f9f8');
for(const [f,h] of Object.entries(r.implementation))assert.equal(digest(f),h);
assert.equal(p.rows.length,r.results.length);
const known=x=>x==='same'||x==='changed';
const unique=rows=>new Set(rows.map(row=>row.slot)).size;
const count=(rows,field)=>rows.reduce((n,row)=>{
  const k=row[field]??'not-observable';
  n[k]=(n[k]??0)+1;
  return n;
},{});
function validate(probe,original) {
  if(!probe)return;
  if(probe.status==='unsupported-path')assert.ok(!probe.digest);
  else {
    assert.match(probe.digest,/^[a-f0-9]{64}$/);
    assert.equal(probe.status,probe.digest===original.outputDigest?'same':'changed');
  }
}
for(const [i,item] of r.results.entries()) {
  const old=p.rows[i];
  for(const k of ['id','slot','representativeEdge','wholeBodyClosed'])assert.equal(old[k],item[k]);
  assert.equal(item.pair,!!old.contrast);
  validate(item.first,old.first);
  if(item.first)assert.equal(item.local,item.first.status);
  if(item.probes) {
    assert.equal(item.probes.length,2);
    item.probes.forEach((q,j)=>validate(q,old.contrast[j]));
    assert.equal(item.localContrast,item.probes.some(q=>!known(q.status))?'unsupported-path':
      item.probes.every(q=>q.status==='same')?'same':'changed');
  }
  if(known(item.main))assert.ok(!item.signatureChanged&&item.relation==='retained'&&item.first);
}
function outcomes(rows,metric) {
  const good=rows.filter(row=>known(row[metric]));
  const changed=good.filter(row=>row[metric]==='changed').length;
  return {valid:good.length,owners:unique(good),changed,same:good.length-changed,
    flipRate:good.length?changed/good.length:null,status:count(rows,metric)};
}
function historical(rows,primary) {
  const usable=rows.filter(row=>known(row[primary]));
  const matched=usable.filter(row=>row.history?.status==='matched');
  return {paired:matched.length,owners:unique(matched),unlinked:usable.length-matched.length,
    originalFacts:matched.reduce((n,row)=>n+row.history.records,0),targetBound:matched.filter(row=>row.history.targeted).length,
    cells:Object.fromEntries(['file','symbol','directed'].map(arm=>{
      const stable=matched.filter(row=>row[primary]==='same'),flip=matched.filter(row=>row[primary]==='changed');
      return [arm,{same:stable.length,sameBlocked:stable.filter(row=>!row.history[arm]).length,
        changed:flip.length,changedAllowed:flip.filter(row=>row.history[arm]).length,
        staleRate:flip.length?flip.filter(row=>row.history[arm]).length/flip.length:null}];
    }))};
}
function tabulate(rows,pair=false) {
  const primary=pair?'mainContrast':'main', local=pair?'localContrast':'local';
  return {frozen:rows.length,owners:unique(rows),relation:count(rows,'relation'),
    caller:count(rows,'caller'),helper:count(rows,'helper'),
    signatureChanges:rows.filter(r=>r.signatureChanged).length,
    callerSignatureChanges:rows.filter(r=>r.callerSignatureChanged).length,
    main:outcomes(rows,primary),helperOnly:outcomes(rows,local),
    history:historical(rows,primary),
    matchingAritySensitivity:historical(rows.filter(r=>r.oldArityMatch&&r.newArityMatch),primary)};
}
const table={schema:'seen-helper-check-tables/1',results:digest('results.json'),
  any:tabulate(r.results),oldClosed:tabulate(r.results.filter(r=>r.wholeBodyClosed)),
  contrast:tabulate(r.results.filter(r=>r.pair),true)};
assert.deepEqual([table.any.frozen,table.oldClosed.frozen,table.contrast.frozen],[49,12,4]);
const body=JSON.stringify(table,null,2)+'\n',f='tables.json';
if(existsSync(resolve(here,f)))assert.equal(input(f).toString(),body);
else writeFileSync(resolve(here,f),body,{flag:'wx'});
console.log(JSON.stringify({sha256:digest(f),byLayer:[table.any,table.oldClosed,table.contrast]
  .map(row=>[row.frozen,row.main.valid,row.main.changed,row.helperOnly.valid,row.helperOnly.changed,row.history.paired])}));

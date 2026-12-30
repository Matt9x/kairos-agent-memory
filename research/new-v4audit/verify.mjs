// Offline evidence-only comparison: the v3 verifier first ties its fingerprints to the v2 tables.
import assert from 'node:assert/strict';
import {resolve,dirname} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {readFileSync,existsSync} from 'node:fs';
import {createHash} from 'node:crypto';
const here=dirname(fileURLToPath(import.meta.url));
const base=resolve(here,existsSync(resolve(here,'../../src/code-provenance'))?'..':'../qualified/research');
const read=p=>JSON.parse(readFileSync(p,'utf8'));
const v3=resolve(base,'new-v3audit');
await import(pathToFileURL(resolve(v3,'verify.mjs')));
const revision=process.argv[2]?.toLowerCase();
if(revision!==undefined)assert.match(revision,/^[a-f0-9]{40}$/);
const dest=revision?resolve(here,'runs',revision.slice(0,12)):here;
const old=read(resolve(v3,'result.json')),now=read(resolve(dest,'result.json'));
if(revision)assert.deepEqual(read(resolve(dest,'revision.json')),{commit:revision,boundary:now.boundary,source:now.symbolResolver});
assert.equal(now.commit,revision??'43b9889ca924fe8dbd70baa8480767ddf69bc03f');
if(!revision){
  assert.equal(now.compiled,'27ae65e91c8e2b2917e3166c98ab7ca09877f8999ea885e72ae849918fe128a8');
  assert.equal(now.boundary,'kairos-js-callable-v4');
}
assert.equal(now.anchorParent,old.commit);
for(const field of ['previous','first','second','firstRows','secondRows','firstRestored'])assert.deepEqual(now[field],old[field]);
const checks=read(resolve(dest,'checks.json'));
const rows=[],target=revision?'candidate':'v4';
for(const [group,b] of Object.entries(now.anchors.counts)) {
  const a=old.anchors.counts[group];
  assert.equal(a.files,b.files);
  assert.equal(a.same+a.added+a.rebound,b.same+b.dropped+b.rebound);
  const changes=now.anchors.unexpected.filter(item=>item.prefix+'-'+item.era===group);
  assert.equal(changes.length,b.added+b.dropped+b.rebound);
  rows.push({group,v2:a.same+a.dropped+a.rebound,v3:a.same+a.added+a.rebound,[target]:b.same+b.added+b.rebound,
    added:b.added,dropped:b.dropped,rebound:b.rebound});
}
assert.deepEqual(checks.changes.map(d=>[d.id,d.era]),now.anchors.unexpected.map(d=>[d.id,d.era]));
assert.equal(checks.synthetic.length,8);
const generic=read(resolve(dest,'generic.json'));
assert.deepEqual(generic.map(r=>r.id),['no-default','default','reverse','constrained']);
assert.ok(generic.every(r=>r.v3.join(',')==='U,pick,nearby'));
if(!revision)assert.deepEqual(generic.map(r=>r.v4.join(',')),['U,pick,nearby','nearby','nearby','U,pick,nearby']);
const v5='3f07a9701457c1ff7529f7b14b2f6cb7410f59a6';
if(revision===v5){
  assert.equal(now.boundary,'kairos-js-callable-v5');
  assert.equal(createHash('sha256').update(readFileSync(resolve(dest,'result.json'))).digest('hex'),
    '5106b36513185afcaf06446a29a795640046942fbea315adfc15c7520e8e8d52');
  for(const row of generic)assert.deepEqual(row.candidate,row.v3);
  assert.deepEqual(now.anchors.counts,read(resolve(here,'result.json')).anchors.counts);
}
assert.ok(checks.synthetic.every(c=>c[target]===(c.label.startsWith('clear-')?'exact':'absent')));
console.log(JSON.stringify({records:now.first.n+now.second.n,decisions:6*(now.first.paired+now.second.paired),
  commit:now.commit,anchors:rows,checks:checks.synthetic,genericLosses:generic.filter(g=>g[target].length!==3).map(g=>g.id),
  sha256:createHash('sha256').update(readFileSync(resolve(dest,'result.json'))).digest('hex')}));

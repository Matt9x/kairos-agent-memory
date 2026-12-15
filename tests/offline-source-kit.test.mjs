import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { capture,captureLookup,loadSourceReplay,page } from '../examples/recovery/build.mjs';
import { packageMembers } from '../examples/recovery/export-source-lab.mjs';

const digest=value=>createHash('sha256').update(value).digest('hex');
const fromRoot=argv=>execFileSync(process.execPath,argv,{cwd:new URL('../',import.meta.url),timeout:20000});
const kitCommit='b'.repeat(40);

test('the opt-in kit ties three real payloads to distinct, correct reference versions',async()=>{
  const html=page(await capture(),await captureLookup(),loadSourceReplay());
  const cli=fromRoot(['examples/external-caller.mjs']);
  const reviewed=fromRoot(['evaluation/review.mjs','all','--json']);
  const license=readFileSync(new URL('../LICENSE',import.meta.url));
  const payloads=[html,cli,reviewed];
  const kit=packageMembers(kitCommit,payloads,license);
  const manifest=JSON.parse(kit.get('manifest.json'));
  assert.equal(manifest.checkoutRevision,kitCommit);
  assert.deepEqual(manifest.artifacts.map(a=>a.referenceRevision),[
    '70cc9f74096eaa79e2e975baab30287be379aa0a',
    '5e0734cdf0d1b1693023830dabefa4f8719afdc1',
    'a8eeeedac4f0147343b6a9291d5887c001cb04c3',
  ]);
  assert.notEqual(manifest.olderLabInReview.sha256,manifest.artifacts[0].sha256);
  assert.equal(manifest.olderLabInReview.referenceRevision,'6028e36d32259f38e8f62ab81fe4556be7b616c0');
  assert.equal(manifest.artifacts[0].sha256,digest(html));
  assert.equal(kit.size,7);
  const sums=kit.get('SHA256SUMS').trimEnd().split('\n');
  assert.equal(sums.length,6);
  for (const line of sums) {
    const [sha,name]=line.split('  ');
    assert.equal(digest(kit.get(name)),sha);
    assert.doesNotMatch(name,/[/\\]/);
  }
  for (const c of kit.values()) assert.doesNotMatch(c.toString(),/\/workspace\/|\/home\/|file:\/\//);
  assert.throws(()=>packageMembers(kitCommit,[html+'\n',cli,reviewed],license),/Frozen output mismatch: Kairos-Source-Lab.html/);
  assert.throws(()=>packageMembers(kitCommit,[html,cli,Buffer.alloc(0)],license),/Frozen output mismatch: Kairos-Review-15.json/);
});

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { page } from '../examples/recovery/build.mjs';

const cli = fileURLToPath(new URL('../examples/recovery/build.mjs', import.meta.url));
const digest = (value, encoding) => createHash('sha256').update(value).digest(encoding);

test('the offline capture joins stops and host signals without conflating missing and stale', () => {
  const json = execFileSync(process.execPath, [cli, '--json'], { encoding: 'utf8', timeout: 30000 });
  const { pendingSize, frames } = JSON.parse(json);
  assert.equal(pendingSize, 1097);
  assert.deepEqual(frames.map(f => [f.stop, f.pendingBytes]), [
    ['partial', 548], ['before-rename', 1097], ['after-rename', 0],
  ]);
  assert.equal(frames[0].recovered.sha256, frames[1].recovered.sha256);
  assert.notEqual(frames[1].recovered.sha256, frames[2].recovered.sha256);
  for (const { stop, recovered, reads } of frames) {
    const committed = stop === 'after-rename';
    for (const r of reads) {
      assert.equal(r.sha256, recovered.sha256);
      assert.equal(r.generation, committed ? 42 : 41);
    }
    const observations = reads.map(r => [
      r.minimum, r.freshness, r.items === null ? null : r.items.map(i => i.id), r.evidence,
    ]);
    assert.deepEqual(observations, [
      [41, 'floor_met', committed ? ['tests'] : ['port', 'tests'], 'assess'],
      [42, committed ? 'floor_met' : 'below_floor', committed ? ['tests'] : null, 'recovery-floor'],
      [null, 'unknown', null, 'recovery-floor'],
    ]);
  }
  // Freeze the whole PID-free replay, including source versions and exact statements.
  assert.equal(digest(json, 'hex'), 'af37f3f990df536b254e50f9755917b7792ee8318649c81e817acb20995bbc0d');
});

test('the standalone template pins its inline assets and embeds data as text', () => {
  const sample = { label: '</script><p>example</p>' };
  const html = page(sample);
  assert.equal(html, page(sample));
  assert.match(html, /default-src 'none'; base-uri 'none'; form-action 'none'/);
  assert.doesNotMatch(html, /<script[^>]*\bsrc=|<link[^>]*href="(?!data:)|<p>example<\/p>/);
  for (const tag of ['script', 'style']) {
    const tags = [...html.matchAll(new RegExp('<' + tag + '>(.*?)</' + tag + '>', 'gs'))];
    assert.equal(tags.length, 1);
    const content = tags[0][1];
    assert.ok(html.includes(tag + "-src 'sha256-" + digest(content, 'base64') + "'"));
    if (tag === 'script') assert.deepEqual(JSON.parse(/^const replay = (.*);/.exec(content)[1]), sample);
  }
});

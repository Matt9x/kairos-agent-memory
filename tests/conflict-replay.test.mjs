import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { captureLookup, page } from '../examples/recovery/build.mjs';

const root = new URL('../', import.meta.url);
const sha = (bytes, encoding = 'hex') => createHash('sha256').update(bytes).digest(encoding);
const read = path => readFileSync(new URL(path, root), 'utf8');
const command = 'examples/recovery/build.mjs';
const run = (args, cwd = root) => execFileSync(process.execPath, args, { cwd, encoding: 'utf8', timeout: 30000 });

test('the three recorded orders match the full CLI and the independent decisions', async () => {
  const output = run(['evaluation/conflict-lookup.mjs', '--json']);
  const report = JSON.parse(output);
  const lookup = await captureLookup();
  assert.equal(lookup.sha256, sha(output));
  assert.equal(lookup.protocol, report.protocol);
  assert.deepEqual(lookup.question, report.question);
  const { rows, decisions } = JSON.parse(read('tests/fixtures/conflict-lookup.json'));
  assert.deepEqual(lookup.rows.map(r => r.input.name), ['hidden', 'matching-peer', 'both-miss']);
  for (const row of lookup.rows) {
    assert.deepEqual(row, report.rows.find(r => r.input.name === row.input.name));
    const expected = rows.find(r => r[0] === row.input.name);
    assert.equal(row.indexBuild.metadataRows, expected[7]);
    for (const [i, method] of ['blind', 'directed', 'allRanked'].entries()) {
      const arm = row[method];
      assert.equal(arm.decision, decisions[expected[4 + i]]);
      assert.equal(arm.extraChecks, i === 2 ? expected[8] : 1);
      assert.equal(arm.coverage.extent, i === 2 ? 'closed_sample' : 'known_gap');
      assert.deepEqual(arm.coverage.unexamined, row.inventory.filter(id => !arm.ids.includes(id)).sort());
    }
  }
});

test('the opt-in file carries both data sets without replacing the original recovery build', async t => {
  const cwd = mkdtempSync(join(tmpdir(), 'Kairos 回放 '));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  for (const path of ['examples', 'evaluation', 'src', 'LICENSE']) {
    cpSync(new URL(path, root), join(cwd, path), { recursive: true });
  }
  const file = name => join(cwd, 'dist', name);
  const normal = file('kairos-recovery.html');
  const combined = file('kairos-lab.html');
  assert.ok(read('README.md').includes('node ' + command + ' --lab'));
  run([command], cwd);
  assert.equal(sha(readFileSync(normal)), 'ff952def42aeb43e0fe25129af6fc829764ea153c1df13d93a384fc14df9c4ad');
  assert.ok(!existsSync(combined));
  run([command, '--lab'], cwd);
  assert.equal(sha(readFileSync(normal)), 'ff952def42aeb43e0fe25129af6fc829764ea153c1df13d93a384fc14df9c4ad');
  const html = readFileSync(combined, 'utf8');
  // Exact standalone file checked offline in both locales at six widths.
  assert.equal(sha(html), 'd943ea30984244e3ff514d42dd6a3c4b2a3786a33361a9a594b67c97cb94b68b');
  const replay = JSON.parse(/<script>const replay = (.*);/.exec(html)[1]);
  const lookup = JSON.parse(/^const lookup = (.*);/m.exec(html)[1]);
  assert.equal(sha(JSON.stringify(replay, null, 2) + '\n'),
    'af37f3f990df536b254e50f9755917b7792ee8318649c81e817acb20995bbc0d');
  assert.deepEqual(lookup.rows.map(row => row.input.name), ['hidden', 'matching-peer', 'both-miss']);
  assert.deepEqual(lookup, await captureLookup());
  assert.equal(html, page(replay, lookup));
  assert.equal(spawnSync(process.execPath, [command, '--lab', '--json'], { cwd }).status, 1);
});

test('the combined page pins inline assets and treats both traces as data', () => {
  const sample = { label: '</script><p>example</p>' };
  const html = page(sample, sample);
  assert.match(html, /default-src 'none'; base-uri 'none'; form-action 'none'/);
  assert.doesNotMatch(html, /<script[^>]*\bsrc=|<link[^>]*href="(?!data:)|<p>example<\/p>/);
  for (const tag of ['script', 'style']) {
    const matches = [...html.matchAll(new RegExp('<' + tag + '>(.*?)</' + tag + '>', 'gs'))];
    assert.equal(matches.length, 1);
    assert.ok(html.includes(tag + "-src 'sha256-" + sha(matches[0][1], 'base64') + "'"));
  }
  assert.deepEqual(JSON.parse(/^const lookup = (.*);/m.exec(html)[1]), sample);
});

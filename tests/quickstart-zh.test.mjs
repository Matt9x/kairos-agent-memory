import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const root = new URL('../', import.meta.url);
const path = 'docs/quickstart.zh.md';
const read = file => readFileSync(new URL(file, root), 'utf8');
const guide = read(path);
const code = '#relevance/3';
const reference = JSON.parse(read('tests/fixtures/visual-traces.json'));

// Never execute Markdown. Match the guide to these fixed argv, then run only those.
const routes = [
  ['examples/quickstart.mjs'], ['examples/visual/build.mjs'],
  ['examples/replay-code.mjs', code], ['examples/external-caller.mjs'],
];
const run = (index, cwd = root) => execFileSync(process.execPath, routes[index], { cwd, encoding: 'utf8' });

test('both README starting points reach the same short guide with working local links', () => {
  const home = read('README.md');
  const link = '[中文上手](' + path + ')';
  assert.ok(home.split('## Try it in 60 seconds')[0].includes(link));
  assert.ok(home.split('## Quick Start')[1]?.split('## Offline Example')[0].includes(link));
  const links = [...guide.matchAll(/\]\(([^)]+)\)/g)].map(m => m[1]);
  assert.deepEqual(links, ['../examples/visual/README.md', '../examples/context-client.mjs']);
  for (const target of links) assert.ok(statSync(new URL(target, new URL(path, root))).isFile());
  const commands = [...guide.matchAll(/(?:^|`)(node [^`\n]+)/gm)].map(m => m[1]);
  assert.deepEqual(commands, routes.map(([file, arg]) => 'node ' + file + (arg ? ' "' + arg + '"' : '')));
});

test('the second line uses a stale v1 reference and retains only Vitest', () => {
  const fields = run(0).split('\n')[1].split('|').map(value => value.trim());
  assert.deepEqual(fields, ['Source changed', 'confirmed', 'ref v1 / source v2', 'Test with Vitest.']);
  for (const token of [fields[0], fields[1], 'v1', 'v2', fields[3]]) assert.ok(guide.includes(token));
});

test('the portable build and the alternate CLI path match the recorded offline frame', t => {
  const dir = mkdtempSync(join(tmpdir(), 'Kairos 中文 '));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const file of ['examples', 'src', 'evaluation', 'LICENSE']) {
    cpSync(new URL(file, root), join(dir, file), { recursive: true });
  }
  run(1, dir);
  const file = 'dist/kairos.html';
  assert.ok(guide.includes(file) && guide.includes('`' + code + '`'));
  assert.equal(createHash('sha256').update(readFileSync(join(dir, file))).digest('hex'), reference.htmlSha256);
  const { trace, traceSHA256 } = JSON.parse(run(2));
  assert.equal(traceSHA256, reference.traceSHA256[code]);
  assert.deepEqual(trace.result.items.map(item => item.id), ['room', 'report']);
  assert.deepEqual(trace.manual.returned.map(item => item.label), ['unrelated', 'relevant']);
});

test('expiry and missing evidence in the separate caller are not interchangeable', () => {
  const { atExpiry, noHits, expiredOnly, missingClock, unavailableOnReread } = JSON.parse(run(3));
  assert.deepEqual(atExpiry.context.map(item => item.id), ['tests']);
  assert.equal(atExpiry.blocked[0].id, 'port');
  assert.equal(atExpiry.blocked[0].validUntil, atExpiry.deliveredAt);
  assert.equal(Date.parse(atExpiry.deliveredAt) - Date.parse(atExpiry.retrievedAt), 1000);
  for (const row of [noHits, expiredOnly]) assert.deepEqual(row.context, []);
  for (const row of [missingClock, unavailableOnReread]) assert.equal(row.context, null);
});

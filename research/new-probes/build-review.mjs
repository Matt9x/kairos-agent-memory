// Build the self-contained reader from OLD material only. It has no network dependency.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { HERE, checked, parse, json, hash, hashFile } from './contract.mjs';
import { subset, blank } from './human.mjs';

const synthetic = process.argv[2] === '--synthetic';
const testDir = resolve(HERE, 'cache/browser');
const template = readFileSync(resolve(HERE, 'review-template.html'), 'utf8');
const script = readFileSync(resolve(HERE, 'review-ui.mjs'), 'utf8');
const csp = createHash('sha256').update(script).digest('base64');
const blindDigest = 'dadf03f66e30181298420bb1fb75dcea831168eb5f4fcacc164f6c932a15e86b';

function fixture() {
  mkdirSync(testDir, { recursive: true });
  const source = [
    'function quantity() { return limit(); }', 'function limit() { return 3; }',
    'function other() { return limit(); }', '/* <img src=x onerror="window.injected=1"> */', '',
  ].join('\n');
  writeFileSync(resolve(testDir, 'synthetic-only.txt'), source);
  const units = [0, 1, 2].map(i => ({
    kind: 'primary', package: 'synthetic-' + (i % 2), path: 'test.ts', id: hash('synthetic' + i).slice(0, 24),
    oldVersion: '0.0.0', declaration: { line: i === 2 ? 3 : 1, column: 1 },
    call: { line: i === 2 ? 3 : 1, column: i === 2 ? 27 : 30 },
    expected: { slots: [], async: false, generator: false }, slot: i % 2,
    sha256: hash(source), notice: { path: 'LICENSE', sha256: hash('synthetic-notice') },
  }));
  return { schema: 'kairos/m6-js-old-only-v1', split: 'synthetic', units };
}

const filename = resolve(HERE, 'evidence/holdout/blind.json');
if (!synthetic) assert.equal(hashFile(filename), blindDigest, 'Registered old-only input changed');
const blind = synthetic ? fixture() : json(filename);
const starter = subset(blind, 'starter');
const full = subset(blind, 'full');
const declarations = {};
const oldRoot = resolve(process.argv.slice(2).find(arg => !arg.startsWith('--')) ?? resolve(HERE, 'cache/old'));
for (const u of full.units) {
  if (declarations[u.sha256]) continue;
  const root = resolve(oldRoot, String(u.slot));
  if (!synthetic) checked(root, u.notice);
  const content = synthetic ? readFileSync(resolve(testDir, 'synthetic-only.txt'), 'utf8') : checked(root, u);
  const parsed = parse(u.path, content);
  assert.ok(parsed);
  declarations[u.sha256] = [...parsed.fns.values()].filter(Boolean).map(d => [d.position.line, d.position.column]);
}
const metadata = {
  synthetic,
  questions: full.units,
  starter: starter.units.map(u => u.id),
  declarations,
  digests: { starter: blank(starter).questionsSha256, full: blank(full).questionsSha256 },
};
if (!synthetic) {
  assert.deepEqual(starter, json(resolve(HERE, 'evidence/holdout/starter/questions.json')));
  assert.equal(metadata.digests.starter, hashFile(resolve(HERE, 'evidence/holdout/starter/questions.json')));
  assert.equal(starter.units.length, 37);
  assert.equal(full.units.length, 736);
}
const data = JSON.stringify(metadata).replaceAll('<', '\\u003c').replaceAll('&', '\\u0026').replaceAll('>', '\\u003e');
const html = template.replace('@@CSP@@', () => csp).replace('@@OLD@@', () => data).replace('@@SCRIPT@@', () => script);
assert.ok(!html.includes('@@') && !script.includes('</script>'));
const output = synthetic ? resolve(testDir, 'synthetic-only.html') : resolve(HERE, 'offline-review.html');
const verify = process.argv.includes('--verify');
if (verify) assert.ok(existsSync(output) && hashFile(output) === hash(html), 'Reader differs from rebuilt bytes');
else writeFileSync(output, html);
console.log(JSON.stringify({ synthetic, verified: verify, questions: full.units.length, starter: starter.units.length,
  oldFiles: Object.keys(declarations).length, sha256: hash(html), questionDigests: metadata.digests }));

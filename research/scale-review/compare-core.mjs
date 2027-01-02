// Compile the experimental kernel under ignored tmp. Never rewrite source or
// the scale test. Each A/B measurement gets its own process and disk database.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const tests = ['local-vs-full-equivalence', 'memory-retrieval', 'memory-eligibility-matrix', 'hybrid-retriever', 'sqlite-store'];
const workload = 'sqlite-scale.test.js';
const baseline = join(root, 'dist-test');
mkdirSync(join(root, 'tmp'), { recursive: true });
const scratch = mkdtempSync(join(root, 'tmp', 'scale-review-'));
const variant = join(scratch, 'dist-test');
const core = 'src/core/memoryCore.ts';
const files = ['tsconfig.json', 'tsconfig.test.json', ...[...tests, 'sqlite-scale'].map(name => 'tests/' + name + '.test.ts')];
for (const dir of ['src/core', 'src/storage', 'tests']) {
  mkdirSync(join(scratch, dir), { recursive: true });
  if (dir === 'tests') continue;
  for (const name of readdirSync(join(root, dir))) {
    if (name.endsWith('.ts')) files.push(dir + '/' + name);
  }
}
for (const file of files) {
  if (file !== core) copyFileSync(join(root, file), join(scratch, file));
}

// The local gate builds a fresh index entry for each claim. Try sharing only
// that invocation's normalized text with its live check. No inter-query cache.
let source = readFileSync(join(root, core), 'utf8').replaceAll('\r\n', '\n');
function once(before, replacement) {
  assert.equal(source.split(before).length, 2, 'kernel changed, inspect variant anchors');
  source = source.replace(before, replacement);
}
once('  const currentText = searchableText(claim, context.sources);\n', '');
once('  cached: MemoryIndexEntry | undefined,', '  cached: MemoryIndexEntry | undefined,\n  currentText = searchableText(claim, context.sources),');
once('currentIndexEntry(claim: MemoryClaim, sources: Map<string, MemorySource>)', 'currentIndexEntry(claim: MemoryClaim, currentText: string)');
once("validRefs(claim.sources) ? searchableText(claim, sources) : '',\n  };", "validRefs(claim.sources) ? currentText : '',\n  };");
once('  for (const claim of candidates) {\n    const evaluation', '  for (const claim of candidates) {\n    const currentText = searchableText(claim, context.sources);\n    const evaluation');
once('      currentIndexEntry(claim, context.sources),', '      currentIndexEntry(claim, currentText),\n      currentText,');
writeFileSync(join(scratch, core), source, { flag: 'wx' });

function run(args, stdio = 'inherit') {
  const child = spawnSync(process.execPath, args, { cwd: root, encoding: 'utf8', stdio, windowsHide: true });
  if (child.error) throw child.error;
  return child;
}
assert.equal(run([join(root, 'node_modules/typescript/bin/tsc'), '-p', join(scratch, 'tsconfig.test.json')]).status, 0);
for (const file of files.filter(file => file.endsWith('.ts'))) {
  const js = file.replace(/\.ts$/, '.js');
  const identical = readFileSync(join(baseline, js)).equals(readFileSync(join(variant, js)));
  assert.equal(identical, file !== core, 'unexpected compiled equality or difference in ' + js);
}
const testArgs = ['--disable-warning=ExperimentalWarning', '--test'];
assert.equal(run([...testArgs, '--test-concurrency=1', ...tests.map(name => join(variant, 'tests', name + '.test.js'))]).status, 0);
for (const version of 'ABBA') {
  const build = version === 'A' ? baseline : variant;
  const trial = run([...testArgs, join(build, 'tests', workload)], 'pipe');
  const match = trial.stdout.match(/SCALE_50K_METRICS (\{.*\})/);
  const metrics = match ? JSON.parse(match[1]) : null;
  console.log('SCALE_ABBA', JSON.stringify({ node: process.version, version, status: trial.status, metrics }));
  if (trial.status !== 0 || metrics?.samples !== 150) {
    process.exitCode = 1;
    console.error(trial.stdout, trial.stderr);
  }
}

// Recheck the already-inspected JS release corpus. Only immutable local Kairos blobs are compiled.
// npm release files are verified, parsed statically, and never imported or printed.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';
import { resolveRepoPath } from '../dist-test/src/code-provenance/sourceUri.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const [snapshots, inputs] = process.argv.slice(2);
assert.ok(snapshots && inputs && process.argv.length === 4, 'Pass the original cache root and evidence/holdout directory');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
function read(base, name, sha) {
  const bytes = readFileSync(resolveRepoPath(base, name));
  assert.equal(hash(bytes), sha, 'Unexpected data bytes');
  return bytes;
}

async function previousReader(v3 = false) {
  // Identical Git objects at a482d76 and 5b905eb. Never load a module from a data directory.
  const blobs = [
    ['fileResolver', '231c20c0a55736809bdba618afcd4a3ec841c1ed', 'c0b0583104fdfaf0f92d4b826c9639721b85af09a24116aaf8f8992e6ee46cd8'],
    ['sourceUri', '69cd2801b59a9d50d0b239f8ddc91ca618c4d805', '33683b49e8f9a1ad3d668de75ffe382c997babf7536751a5b892edf5f71ee483'],
    v3 ? ['symbolResolver', '671e026c142047ffa386e1df49fb4207c8c23d14', 'a60f22d6370608811d901c79374f4552bc255bca4c04734049eb5de0628b4764'] :
      ['symbolResolver', '22461f0017c056c6d33562683c4872953b78ba00', '12f9fdeb2e9eac1d74afe083b6bb804d1158ba5f700b36d1079f0414d946b5aa'],
  ];
  const dir = resolveRepoPath(root, v3 ? 'cache/guard-v3' : 'cache/guard-v2');
  mkdirSync(dir, { recursive: true });
  for (const [name, blob, sha] of blobs) {
    const source = execFileSync('git', ['--no-optional-locks', '--no-replace-objects', '-C', root,
      '-c', 'protocol.allow=never', 'cat-file', 'blob', blob], {
      windowsHide: true, encoding: 'utf8', env: { ...process.env, GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0' },
    });
    const js = ts.transpileModule(source, {
      fileName: name + '.ts',
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, sourceMap: true },
    }).outputText;
    assert.equal(hash(js), sha);
    const path = resolveRepoPath(dir, name + '.js');
    if (!existsSync(path)) writeFileSync(path, js, { flag: 'wx' });
    read(dir, name + '.js', sha);
  }
  return import(pathToFileURL(resolve(dir, 'symbolResolver.js')));
}

const prior = await previousReader();
const revised = await previousReader(true); // Keep the v2 → v3 audit fixed when the working copy evolves.
assert.equal(ts.version, '5.9.3');
assert.equal(prior.BUILTIN_JS_CALLABLE_BOUNDARY_VERSION, 'kairos-js-callable-v2');
assert.equal(revised.BUILTIN_JS_CALLABLE_BOUNDARY_VERSION, 'kairos-js-callable-v3');
assert.equal(prior.BUILTIN_SYMBOL_NORMALIZATION_VERSION, revised.BUILTIN_SYMBOL_NORMALIZATION_VERSION);
const units = JSON.parse(read(inputs, 'blind.json', 'dadf03f66e30181298420bb1fb75dcea831168eb5f4fcacc164f6c932a15e86b')).units;
const slots = new Set(units.map(u => u.slot));
const enrolled = new Set(units.map(u => u.slot + '\0' + u.path));
assert.equal(slots.size, 37);
assert.equal(enrolled.size, 133);

// Confirm the precise risk of each suppressed anchor against the TypeScript syntax tree.
function classify(tree, d) {
  let failure;
  function visit(node) {
    if (node.getStart(tree) === d.startIndex) {
      if ((ts.isGetAccessor(node) || ts.isSetAccessor(node)) && ts.isIdentifier(node.name) &&
        !d.symbolPath.endsWith('.' + node.name.text)) failure = 'accessorName';
      if (ts.isVariableStatement(node) && node.declarationList.declarations.length === 1 &&
        node.end < d.endIndex && ts.isIdentifier(node.declarationList.declarations[0].name) &&
        node.declarationList.declarations[0].name.text === d.symbolPath) failure = 'variableOverrun';
    }
    ts.forEachChild(node, visit);
  }
  visit(tree);
  assert.ok(failure, 'Unexplained suppression requires investigation');
  return failure;
}

const counts = () => ({ files: 0, original: 0, unchanged: 0, accessorName: 0, variableOverrun: 0 });
const groups = { old: counts(), enrolledOld: counts(), next: counts() };
for (const [stage, expected] of [
  ['old', 'cf4a7bb0f1704bd980ef22bcd09fcba1dd8673664119a52ba210f0d1d46368a9'],
  ['next', 'c8703bee0de56f19f35b450386fbeee032e4383a0620cb23c6a3f06bea1a8e4b'],
]) {
  const metadata = JSON.parse(read(inputs, stage + '.json', expected));
  for (const { slot, notice, files } of metadata.rows.filter(row => slots.has(row.slot))) {
    const base = resolveRepoPath(snapshots, stage + '/' + slot);
    read(base, notice.path, notice.sha256);
    for (const file of files) {
      const text = read(base, file.path, file.sha256).toString('utf8').replace(/\r\n?/g, '\n');
      const old = prior.builtinSymbolExtractor.extractSymbols(file.path, text);
      const next = new Map(revised.builtinSymbolExtractor.extractSymbols(file.path, text).map(d => [d.symbolPath, d]));
      const targets = [groups[stage]];
      if (stage === 'old' && enrolled.has(slot + '\0' + file.path)) targets.push(groups.enrolledOld);
      for (const group of targets) { group.files++; group.original += old.length; }
      let tree;
      for (const d of old) {
        let category;
        if (next.has(d.symbolPath)) {
          assert.deepEqual(next.get(d.symbolPath), d, 'A retained declaration moved');
          next.delete(d.symbolPath);
          category = 'unchanged';
        } else {
          tree ??= ts.createSourceFile(file.path, text, ts.ScriptTarget.Latest, true);
          assert.equal(tree.parseDiagnostics.length, 0);
          category = classify(tree, d);
        }
        for (const group of targets) group[category]++;
      }
      assert.equal(next.size, 0, 'Unexpected new source');
    }
  }
}
assert.deepEqual([groups.old.files, groups.enrolledOld.files, groups.next.files], [2894, 133, 98]);
console.log(JSON.stringify({ evidence: 'already-inspected-descriptors-only', compiler: ts.version, groups }, null, 2));

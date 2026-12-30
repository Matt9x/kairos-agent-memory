// Local-only reconstruction of two immutable Kairos builds. No working tree imports.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, existsSync, mkdirSync, realpathSync } from 'node:fs';
import { dirname, resolve, relative, isAbsolute, sep } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

export const here = fileURLToPath(new URL('.', import.meta.url));
export const hash = bytes => createHash('sha256').update(bytes).digest('hex');
export const versions = { before: '7c42fd3c2212ae55397fdfb1916e30d24aeed652', after: '5b905eb9baba67490e1890f080deed2c50ea70cc' };
const frozen = {
  'evidence/holdout/seal.json': '1bffaba1099378cdff82b18fc56e2b5b351466544df021890f0801dea4df142e',
  'evidence/holdout/observations.json': '58af62cb172307fcbaa559d5669266466d86517a33b6ea8414070b817ce4b3b2',
  'evidence/holdout/summary.json': '43b7c27d355932cba8245035f389f09b13860b4674e87a048ba0816f02b1f365',
};
const canonical = value => JSON.stringify(value, null, 2) + '\n';

export function store(file, data) {
  const bytes = typeof data === 'string' || Buffer.isBuffer(data) ? data : canonical(data);
  const digest = hash(bytes);
  if (existsSync(file)) assert.equal(hash(readFileSync(file)), digest, 'Frozen output differs: ' + relative(here, file));
  else {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, bytes, { flag: 'wx' });
  }
  return digest;
}

function verified(file, expected) {
  const bytes = readFileSync(file);
  assert.equal(hash(bytes), expected, 'Input integrity check failed');
  return bytes;
}

// Use Git objects only. A missing revision fails locally, including in partial clones.
function gitBytes(repo, objectNames) {
  const raw = execFileSync('git', ['--no-optional-locks', '--no-replace-objects', '-C', repo,
    '-c', 'protocol.allow=never', 'cat-file', '--batch'], {
    input: objectNames.join('\n') + '\n', windowsHide: true, maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0' },
  });
  let pos = 0;
  const blobs = {};
  for (const id of objectNames) {
    const end = raw.indexOf(10, pos);
    const header = raw.subarray(pos, end).toString('ascii');
    assert.match(header, /^[0-9a-f]{40} blob [0-9]+$/);
    const size = Number(header.split(' ')[2]);
    pos = end + 1;
    blobs[id] = raw.subarray(pos, pos + size);
    pos += size;
    assert.equal(raw[pos++], 10);
  }
  assert.equal(raw.length, pos);
  return blobs;
}

export async function setup(cachePath, repository) {
  const repo = resolve(repository ?? (existsSync(resolve(here, '../../src/code-provenance')) ? resolve(here, '../..') : resolve(here, '../hold')));
  const probes = resolve(here, '../new-probes');
  const cache = realpathSync(cachePath ?? resolve(probes, 'cache'));
  const temp = resolve(here, 'cache/build');
  const evidence = resolve(here, 'evidence');
  const pin = name => verified(resolve(probes, name), frozen[name]);
  const seal = JSON.parse(pin('evidence/holdout/seal.json'));
  assert.equal(seal.candidate, versions.before);
  const source = file => verified(resolve(probes, file), seal.scripts[file]);
  const original = file => JSON.parse(verified(resolve(probes, 'evidence/holdout', file + '.json'), seal.inputs[file + '.json']));
  const releases = JSON.parse(verified(resolve(probes, 'evidence/releases.json'), seal.releaseLockSha256)).rows;
  const old = original('old').rows, next = original('next').rows;
  const plans = original('plans'), blind = original('blind').units;
  const scores = JSON.parse(pin('evidence/holdout/observations.json')).results;
  const report = JSON.parse(pin('evidence/holdout/summary.json'));
  assert.deepEqual(scores.map(r => r.id), blind.map(u => u.id));
  assert.deepEqual(plans.plans.map(p => p.id), blind.map(u => u.id));
  const slots = [...new Set(blind.map(u => u.slot))].sort((a, b) => a - b);
  assert.equal(slots.length, 37);
  assert.equal(new Set(slots.map(s => releases[s].old.repository.split('/')[0])).size, 37);
  const fields = Object.keys(seal.product).filter(name => name.endsWith('.ts'));
  const inputs = Object.entries(versions).flatMap(([stage, commit]) => [
    ...fields, ...(stage === 'after' ? ['examples/review-guide.ts'] : []),
  ].map(name => ({ stage, name, id: commit + ':' + name })));
  const code = gitBytes(repo, inputs.map(x => x.id));
  const tsPath = 'node_modules/typescript/lib/typescript.js';
  const tsBytes = verified(resolve(repo, tsPath), seal.product[tsPath]);
  store(resolve(temp, tsPath), tsBytes);
  store(resolve(temp, 'node_modules/typescript/package.json'), { name: 'typescript', type: 'commonjs', main: 'lib/typescript.js' });
  const load = file => import(pathToFileURL(file).href);
  const { default: ts } = await load(resolve(temp, tsPath));
  assert.equal(ts.version, '5.9.3');
  const builds = {}, product = {};
  for (const [stage, commit] of Object.entries(versions)) {
    const root = resolve(temp, stage);
    store(resolve(root, 'package.json'), { type: 'module', private: true });
    const manifest = {};
    for (const { name, id } of inputs.filter(x => x.stage === stage)) {
      const data = code[id];
      const js = 'dist-test/' + name.slice(0, -3) + '.js';
      const transpiled = ts.transpileModule(data.toString('utf8'), {
        fileName: name, reportDiagnostics: true,
        compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, sourceMap: true },
      });
      assert.equal(transpiled.diagnostics.length, 0);
      manifest[name] = store(resolve(root, name), data);
      manifest[js] = store(resolve(root, js), transpiled.outputText);
      if (stage === 'before' || !['examples/review-guide.ts', 'examples/compiler-suggestions.ts',
        'src/code-provenance/symbolResolver.ts'].includes(name)) {
        assert.equal(manifest[name], seal.product[name]);
        assert.equal(manifest[js], seal.product[js]);
      }
    }
    const research = resolve(root, 'research/new-probes');
    for (const name of ['contract.mjs', 'gate.mjs', 'design.json']) store(resolve(research, name), source(name));
    const loader = name => load(resolve(root, 'dist-test', name + '.js'));
    const gate = await load(resolve(research, 'gate.mjs'));
    const contract = await load(resolve(research, 'contract.mjs'));
    const policy = await loader('src/code-provenance/symbolResolver');
    const guide = stage === 'after' ? await loader('examples/review-guide') : null;
    assert.equal(gate.normalization, seal.normalization);
    builds[stage] = { commit, normalization: gate.normalization, boundary: policy.BUILTIN_JS_CALLABLE_BOUNDARY_VERSION ?? 'legacy', manifest };
    product[stage] = { gate, contract, policy, guide };
  }
  const provenance = {
    schema: 'kairos/js-known-regression-build-v1', versions, typescript: ts.version,
    compilerSha256: seal.product[tsPath], frozen, builds,
  };
  store(resolve(evidence, 'builds.json'), provenance);
  const locate = (stage, slot) => {
    assert.ok(['old','next'].includes(stage) && slots.includes(slot));
    const row = (stage === 'old' ? old : next).find(r => r.slot === slot);
    assert.ok(row && !row.excluded && row.package === releases[slot].package);
    const dir = realpathSync(resolve(cache, stage, String(slot)));
    const rel = relative(cache, dir);
    assert.ok(!isAbsolute(rel) && rel.split(sep)[0] !== '..');
    product.before.contract.checked(dir, row.notice);
    return { dir, row };
  };
  return { ...product, locate, slots, old, next, plans, blind, scores, report, evidence, ts, provenance };
}

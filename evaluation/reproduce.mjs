import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const manifest = 'evaluation/reproduction-baseline.json';
const format = 'kairos-reproduction/v1';
const json = '--json';
const limit = 2 * 1024 * 1024;
const labFile = 'dist/kairos-lab.html';
const labEntry = 'examples/recovery/build.mjs';
const plans = new Map([
  ['handoff', ['evaluation/handoff.mjs', json]],
  ['external-caller', ['examples/external-caller.mjs']],
  ['context-conflict', ['examples/context-conflict.mjs', json]],
  ['conflict-lookup', ['evaluation/conflict-lookup.mjs', json]],
  ['lab', [labEntry, '--lab']],
  ['order-sensitivity', ['evaluation/order-sensitivity.mjs', json]],
  ['ranking-stability', ['evaluation/ranking-stability.mjs', json]],
]);

// The existing builder resolves relative to its own module, not cwd.
// Copy its fixed source inputs, never existing dist files or repository data.
const labInputs = [
  'LICENSE', labEntry,
  ...['compare.css', 'compare.html', 'compare.js', 'index.html', 'style.css', 'view.js'].map(name => 'examples/recovery/' + name),
  ...['checkpoint-pair', 'checkpoint-restart', 'context-conflict', 'project-memory', 'ranked-recall',
    'recovery-floor', 'recovery-reader', 'source-floor'].map(name => 'examples/' + name + '.mjs'),
  'evaluation/conflict-lookup.mjs', 'evaluation/conflict-lookup-cases.json',
  'src/data/lifecycleCore.mjs', 'src/data/localDataCore.mjs',
  'src/features/memory/memoryCore.mjs', 'src/features/memory/memoryPersistenceAdapter.mjs',
];

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const matched = (bytes, expected) => {
  const actual = hash(bytes);
  return { actual, bytes: bytes.length, status: actual === expected ? 'match' : 'digest-mismatch' };
};

function references() {
  const data = JSON.parse(readFileSync(join(root, manifest), 'utf8'));
  const ids = [...plans.keys()];
  if (data?.schema !== format || !Array.isArray(data.checks) || data.checks.length !== ids.length
      || data.checks.some((row, i) => row?.id !== ids[i] || Object.keys(row).sort().join() !== 'id,revision,sha256'
        || typeof row.revision !== 'string' || !/^[a-f0-9]{40}$/.test(row.revision)
        || typeof row.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(row.sha256))) {
    throw new Error('Invalid reproduction manifest');
  }
  return data.checks;
}

// Keeps process failures separate from digest mismatches and missing files.
// Never interpret bytes from a failed or partially completed process.
export function processFailure(result) {
  if (result.error) {
    const code = result.error.code ?? 'unknown';
    const status = code === 'ETIMEDOUT' ? 'timeout' : code === 'ENOBUFS' ? 'output-limit' : 'process-error';
    return { status, code };
  }
  if (result.status !== 0) return { status: 'runner-failed', exit: result.status, signal: result.signal };
  return null;
}

function run(cwd, [script, ...args], timeout) {
  return spawnSync(process.execPath, [join(cwd, script), ...args], {
    cwd, timeout, maxBuffer: limit, killSignal: 'SIGKILL', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function readReport(command, expected) {
  const result = run(root, command, 10000);
  const failure = processFailure(result);
  if (failure) return failure;
  const summary = matched(result.stdout, expected);
  try { JSON.parse(result.stdout.toString('utf8')); }
  catch { return { ...summary, status: 'invalid-json' }; }
  return summary;
}

function buildLab(command, expected) {
  const scratch = mkdtempSync(join(tmpdir(), 'Kairos 离线复算 '));
  try {
    for (const path of labInputs) {
      const source = join(root, path);
      if (!existsSync(source) || !lstatSync(source).isFile()) return { status: 'missing-build-input', path };
      const dest = join(scratch, path);
      mkdirSync(dirname(dest), { recursive: true });
      copyFileSync(source, dest);
    }
    const result = run(scratch, command, 15000);
    const failure = processFailure(result);
    if (failure) return failure;
    // Build stdout includes the scratch path. Ignore it and inspect only
    // the expected new file, regardless of what exists in the checkout.
    const artifact = join(scratch, labFile);
    if (!existsSync(artifact)) return { status: 'missing-artifact' };
    const stat = lstatSync(artifact);
    if (!stat.isFile()) return { status: 'invalid-artifact' };
    if (stat.size > limit) return { status: 'output-limit' };
    return matched(readFileSync(artifact), expected);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

function check({ id, revision, sha256 }) {
  const args = plans.get(id);
  const built = id === 'lab';
  const row = {
    id, revision, command: ['node', ...args], output: built ? labFile : 'stdout JSON', expected: sha256,
  };
  if (!existsSync(join(root, args[0]))) return { ...row, status: 'missing-runner' };
  try {
    const result = built ? buildLab(args, sha256) : readReport(args, sha256);
    return { ...row, ...result };
  } catch (error) {
    return { ...row, status: 'file-error', code: error?.code ?? 'unknown' };
  }
}

export function reproduce() {
  let baseline;
  try { baseline = references(); }
  catch { return { schema: format, error: 'Missing or invalid ' + manifest }; }
  const checks = baseline.map(check);
  return { schema: format, matched: checks.filter(row => row.status === 'match').length, total: checks.length, checks };
}

function print(report) {
  if (report.error) return console.error(report.error);
  for (const row of report.checks) {
    const result = row.status === 'match' ? 'PASS' : 'FAIL';
    const reason = row.status === 'match' ? row.output
      : [row.status, row.exit === undefined ? null : 'exit ' + row.exit, row.code, row.path].filter(Boolean).join(' / ');
    console.log(result + ' ' + row.id + ' @' + row.revision.slice(0, 12) + ': ' + reason + ' (' + row.command.join(' ') + ')');
  }
  console.log(report.matched + '/' + report.total + ' frozen outputs reproduced. No timing benchmark.');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const report = !args.length || (args.length === 1 && args[0] === json)
    ? reproduce() : { schema: format, error: 'Usage: node evaluation/reproduce.mjs [--json]' };
  if (args.includes(json)) console.log(JSON.stringify(report, null, 2));
  else print(report);
  process.exitCode = report.error ? 2 : report.matched === report.total ? 0 : 1;
}

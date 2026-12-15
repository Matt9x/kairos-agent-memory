import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const baseline = new URL('./evidence-baseline.json', import.meta.url);
const root = fileURLToPath(new URL('../', import.meta.url));
const fraction = (count, total) => {
  if (!Number.isSafeInteger(count) || !Number.isSafeInteger(total) || count < 0 || count > total) {
    throw new Error('Invalid evidence counts');
  }
  return { count, total };
};

// These keys are the entire ordered allowlist, not paths from the manifest.
// Read actual counts only after checking each protocol and its complete bytes.
const summaries = {
  'source-drift': ({ scores: { cachedHits, kairos } }) => ({
    'cached stale': fraction(cachedHits.staleReturned, cachedHits.blocked),
    'live stale': fraction(kairos.staleReturned, kairos.blocked),
    'valid rejected': fraction(kairos.validRejected, kairos.valid),
  }),
  reconciliation: ({ scores: { before, after } }) => ({
    'status stale before': fraction(before.statusOnly.staleReturned, before.statusOnly.blocked),
    'status stale after': fraction(after.statusOnly.staleReturned, after.statusOnly.blocked),
    'live stale before': fraction(before.kairos.staleReturned, before.kairos.blocked),
  }),
  'ranked-window': ({ scores: { gate3, gate6 } }) => ({
    'gate3 targets': fraction(gate3.kept, gate3.targets), 'gate3 positions': gate3.positions,
    'gate6 targets': fraction(gate6.kept, gate6.targets), 'gate6 positions': gate6.positions,
  }),
  'paired-budget': ({ scores: { front, spread } }) => ({
    'gate3 front targets': fraction(front.gate3.kept, front.gate3.targets),
    'spread targets': fraction(spread.gate3.kept, spread.gate3.targets),
    'front empty': fraction(front.gate3.empty, front.gate3.queries),
    'spread empty': fraction(spread.gate3.empty, spread.gate3.queries),
  }),
  'neutral-edit': ({ scores: { before: { statusOnly, kairos } } }) => ({
    'before: status obsolete': fraction(statusOnly.obsoleteReturned, statusOnly.obsolete),
    'live obsolete': fraction(kairos.obsoleteReturned, kairos.obsolete),
    'live useful missed': fraction(kairos.usefulMissed, kairos.useful),
  }),
  'stale-index': ({ rows: { cached, rebuilt, rechecked }, input: { labels } }) => ({
    'cached off topic': fraction(cached.score.offTopicReturned.length, cached.delivered.length),
    'rechecked off topic': fraction(rechecked.score.offTopicReturned.length, rechecked.delivered.length),
    'rechecked new missed': fraction(rechecked.score.newMatchesMissed.length, labels.newMatch.length),
    'rebuilt new missed': fraction(rebuilt.score.newMatchesMissed.length, labels.newMatch.length),
  }),
};

function loadBaseline() {
  const data = JSON.parse(readFileSync(baseline, 'utf8'));
  const ids = Object.keys(summaries);
  if (data.schema !== 'kairos-evidence/v1' || typeof data.reference !== 'string' || !/^[a-f0-9]{40}$/.test(data.reference)
    || !Array.isArray(data.checks) || data.checks.length !== ids.length
    || data.checks.some((row, i) => row.id !== ids[i] || typeof row.protocol !== 'string'
      || typeof row.sha256 !== 'string' || !/^synthetic-[a-z-]+\/v[1-9]\d*$/.test(row.protocol)
      || !/^[a-f0-9]{64}$/.test(row.sha256))) throw new Error('Invalid manifest');
  return data;
}

function check({ id, protocol, sha256 }) {
  const file = new URL('./' + id + '.mjs', import.meta.url);
  const row = { id, protocol, expected: sha256 };
  if (!existsSync(file)) return { ...row, status: 'missing-runner' };
  const run = spawnSync(process.execPath, [fileURLToPath(file), '--json'], {
    cwd: root, timeout: 10000, killSignal: 'SIGKILL', maxBuffer: 1024 * 1024, windowsHide: true,
  });
  if (run.error) return { ...row, status: 'process-error', code: run.error.code };
  row.actual = createHash('sha256').update(run.stdout).digest('hex');
  if (run.status !== 0) return { ...row, status: 'runner-failed', exit: run.status, signal: run.signal };
  let output;
  try { output = JSON.parse(run.stdout.toString('utf8')); }
  catch { return { ...row, status: 'invalid-json' }; }
  if (output?.protocol !== protocol) return { ...row, status: 'wrong-protocol' };
  if (row.actual !== sha256) return { ...row, status: 'output-drift' };
  try { return { ...row, status: 'match', summary: summaries[id](output) }; }
  catch { return { ...row, status: 'invalid-summary' }; }
}

function verify() {
  let data;
  try { data = loadBaseline(); }
  catch { return { error: 'Missing or invalid evaluation/evidence-baseline.json' }; }
  const checks = data.checks.map(check);
  const matched = checks.filter(row => row.status === 'match').length;
  return { reference: data.reference, matched, total: checks.length, checks };
}

function print(report) {
  if (report.error) return console.error(report.error);
  for (const row of report.checks) {
    if (row.status !== 'match') {
      console.log('FAIL ' + row.id + ': ' + row.status + ' (node evaluation/' + row.id + '.mjs --json)');
      continue;
    }
    const metrics = Object.entries(row.summary).map(([label, value]) =>
      label + ' ' + (typeof value === 'number' ? value : value.count + '/' + value.total));
    console.log('PASS ' + row.id + ': ' + metrics.join(' | '));
  }
  console.log(report.matched + '/' + report.total + ' synthetic protocol outputs match ' + report.reference.slice(0, 7) + '.');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const report = args.length === 0 || (args.length === 1 && args[0] === '--json')
    ? verify() : { error: 'Usage: node evaluation/verify.mjs [--json]' };
  if (args.includes('--json')) console.log(JSON.stringify(report, null, 2));
  else print(report);
  process.exitCode = report.error ? 2 : report.matched === report.total ? 0 : 1;
}

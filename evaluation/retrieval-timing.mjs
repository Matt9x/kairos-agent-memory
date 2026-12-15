// Publish the finished benchmark's measurements before checking either budget.
// This module does no timing and does not change the measured loop.
import assert from 'node:assert/strict';
import { availableParallelism, cpus } from 'node:os';
import { fileURLToPath } from 'node:url';

const belowMs = Object.freeze({ p95Ms: 300, rebuildMs: 30000 });
const modes = ['lexical', 'device-dense', 'union'];

export function testConcurrency(args) {
  const value = args.find(arg => /^--test-concurrency=\d+$/.test(arg));
  if (!value) return 'unknown';
  const limit = Number(value.split('=')[1]);
  return limit === 0 ? 'default' : limit;
}

export function recordTiming(report, runner) {
  const samples = report.caseTags.length * report.iterations;
  const rows = report.scales.flatMap(scale => modes.map(mode => {
    const { p95Ms, rebuildMs } = scale[mode];
    const missed = Object.keys(belowMs).filter(key =>
      !Number.isFinite(scale[mode][key]) || scale[mode][key] >= belowMs[key]);
    return { size: scale.size, mode, p95Ms, rebuildMs, missed };
  }));
  const receipt = {
    schema: 'kairos-desktop-timing/v1',
    source: runner === 'control' ? 'injected' : 'synthetic-benchmark',
    runner, testConcurrency: runner === 'node:test' ? testConcurrency(process.execArgv) : null,
    node: process.version, platform: process.platform, arch: process.arch,
    cpu: cpus()[0]?.model ?? null, availableParallelism: availableParallelism(),
    cases: report.caseTags.length, iterations: report.iterations,
    samplesPerCell: samples, rank95: Math.ceil(samples * 0.95),
    belowMs, withinBudget: rows.every(row => !row.missed.length), rows,
  };
  const prefix = runner === 'node:test' ? 'SYNTHETIC_TIMING ' : '';
  console.log(prefix + JSON.stringify(receipt));
  return receipt;
}

export function assertTiming(receipt) {
  // Keep the desktop test's strict comparisons distinct from the Android gate.
  const row = receipt.rows.find(r => r.missed.length);
  if (!row) return;
  const [key] = row.missed;
  const budget = key === 'p95Ms' ? 'search' : 'rebuild';
  assert.fail('desktop synthetic ' + budget + ' budget: ' + row.size + ' ' + row.mode
    + '; ' + key + '=' + row[key] + ', required < ' + belowMs[key]);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv.length !== 3 || process.argv[2] !== '--json') {
    console.error('Usage: node evaluation/retrieval-timing.mjs --json');
    process.exitCode = 1;
  } else {
    const { runDisposableBenchmark } = await import('../src/features/retrieval/benchmark.mjs');
    const report = runDisposableBenchmark({ scales: [1000, 10000, 50000], iterations: 3 });
    assertTiming(recordTiming(report, 'standalone'));
  }
}

// Compare two trusted local builds with identical isolated synthetic files.
// Source reads and both review phases are timed, while setup and the initial
// remember are excluded. Do not run against a user's working tree.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { WorkspaceMemoryService } from '../dist/index.js';

if (!process.argv[2]) throw new Error('Pass the path to a trusted, locally built control checkout');
const control = await import(pathToFileURL(resolve(process.argv[2], 'dist', 'index.js')).href);
const implementations = { control: control.WorkspaceMemoryService, current: WorkspaceMemoryService };
const measurements = [];
async function sample(arm) {
  const repoRoot = mkdtempSync(join(tmpdir(), 'kairos-review-timing-'));
  let service;
  try {
    const git = (...args) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=t@example.invalid',
      '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args], { cwd: repoRoot, stdio: 'pipe' });
    git('init', '-q');
    const write = (n) => writeFileSync(join(repoRoot, 'policy.js'), [
      'export function quota() { return ' + n + '; }', 'export function maxRetries() { return quota(); }',
    ].join('\n'));
    write(3);
    git('add', 'policy.js');
    git('commit', '-qm', 'initial');
    service = new implementations[arm]({ repoRoot, requireReview: true });
    const claimId = 'q';
    await service.remember({ claimId, statement: 'maxRetries returns 3',
      sources: ['symbol:policy.js#maxRetries', 'symbol:policy.js#quota'] });
    write(5);
    const proposal = { claimId, statement: 'maxRetries returns 5' };
    const t0 = performance.now();
    const blocked = await service.recall({ query: 'maxRetries' });
    const t1 = performance.now();
    assert.equal(blocked.hits.length, 0);
    assert.equal(blocked.staleHints.length, 1);
    const { reviewId } = await service.reconcile({ ...proposal, mode: 'review' });
    assert.ok(reviewId);
    const result = await service.reconcile({ ...proposal, mode: 'refresh', reviewId });
    const t2 = performance.now();
    assert.equal(result.reviewBound, true);
    assert.equal((await service.recall({ query: 'maxRetries' })).hits[0]?.statement, proposal.statement);
    const ms = n => Number(n.toFixed(3));
    return { arm, recallMs: ms(t1 - t0), reviewAndRefreshMs: ms(t2 - t1) };
  } finally {
    service?.close();
    rmSync(repoRoot, { recursive: true, force: true, maxRetries: 3 });
  }
}
for (let i = 0; i < 8; i++) {
  for (const arm of i % 2 ? ['current', 'control'] : ['control', 'current']) {
    measurements.push({ pair: i + 1, ...await sample(arm) });
  }
}
const medians = {};
for (const arm of Object.keys(implementations)) {
  const median = key => {
    const values = measurements.filter(r => r.arm === arm).map(r => r[key]).sort((a, b) => a - b);
    return (values[3] + values[4]) / 2;
  };
  medians[arm] = { recallMs: median('recallMs'), reviewAndRefreshMs: median('reviewAndRefreshMs') };
}
console.log(JSON.stringify({ environment: { node: process.version, platform: process.platform },
  pairedSamples: 8, evidence: 'synthetic, local, no human or model latency', medians, measurements }, null, 2));

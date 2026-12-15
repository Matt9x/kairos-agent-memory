import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { inspect, next, previous } from '../examples/checkpoint-pair.mjs';

const script = fileURLToPath(new URL('../examples/checkpoint-restart.mjs', import.meta.url));
const oldView = {
  sha256: '33a05069f0c5f35250232d8c9f19a51ebb7a9e386163e6326d3d6fbbb5a62460',
  guide: 'v1', ref: 'v1', status: 'confirmed', context: ['Use port 3000.', 'Test with Vitest.'],
};
const newView = {
  sha256: '2a7a93de1186d20a2cc0ef32bed64c6e3a6b35c378a78f5c5c7e1f25567a5a16',
  guide: 'v2', ref: 'v1', status: 'needs_review', context: ['Test with Vitest.'],
};

function run(t, ...args) {
  const cwd = mkdtempSync(join(tmpdir(), 'kairos local check-'));
  t.after(() => rmdirSync(cwd));
  const processResult = spawnSync(process.execPath, [script, ...args], {
    cwd, timeout: 30000, encoding: 'utf8',
    env: { ...process.env, TMPDIR: cwd, TMP: cwd, TEMP: cwd },
  });
  assert.deepEqual(readdirSync(cwd), [], 'the temporary checkpoint must be removed');
  return processResult;
}

test('the historical guide ref survives replacement; truncated or mixed projections are not recovered', async () => {
  assert.deepEqual(await inspect(previous), oldView);
  assert.deepEqual(await inspect(next), newView);
  const [port] = JSON.parse(next).memoryClaims;
  assert.deepEqual(JSON.parse(port.source_refs_json), [
    { sourceId: 'service-guide', sourceVersion: 'v1', sourceDigest: null },
  ]);
  const mixed = { ...JSON.parse(previous), memoryClaims: JSON.parse(next).memoryClaims };
  for (const bytes of [Buffer.alloc(0), next.subarray(0, -1), Buffer.from(JSON.stringify(mixed))]) {
    assert.deepEqual(await inspect(bytes), { error: 'unknown_checkpoint' });
  }
});

test('abrupt writer stops bracket the rename; distinct reader processes reopen only the live name', t => {
  const child = run(t, '--json');
  assert.equal(child.status, 0, child.stderr);
  const { trials, mixed } = JSON.parse(child.stdout);
  assert.deepEqual(trials.map(row => row.stop), ['partial', 'before-rename', 'after-rename']);
  assert.deepEqual(trials.map(row => row.pendingBytes), [Math.floor(next.length / 2), next.length, 0]);
  assert.deepEqual(trials.map(row => row.recovered), [oldView, oldView, newView]);
  for (const row of trials) {
    assert.equal(row.signal, 'SIGKILL');
    assert.ok(row.writerPid > 0 && row.readerPid > 0 && row.writerPid !== row.readerPid);
  }
  assert.deepEqual(mixed.recovered, { error: 'unknown_checkpoint' });
});

test('the public command accepts no paths or direct worker roles', t => {
  for (const args of [['other.json'], ['--worker', 'partial'], ['--worker', 'read']]) {
    const result = run(t, ...args);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /^Usage:/);
  }
});

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { digest, next, previous } from '../examples/checkpoint-pair.mjs';
import { scope } from '../examples/project-memory.mjs';
import { assess } from '../examples/recovery-reader.mjs';

const independent = { origin: 'independent', relationshipId: scope.relationshipId, generation: 42 };
const tests = [{ id: 'tests', statement: 'Test with Vitest.' }];

function run(t, entry, args) {
  const cwd = mkdtempSync(join(tmpdir(), 'kairos recovery check-'));
  t.after(() => rmdirSync(cwd));
  const file = fileURLToPath(new URL('../examples/' + entry, import.meta.url));
  const child = spawnSync(process.execPath, [file, ...args], {
    cwd, timeout: 30000, encoding: 'utf8', env: { ...process.env, TMPDIR: cwd, TMP: cwd, TEMP: cwd },
  });
  assert.deepEqual(readdirSync(cwd), []);
  return child;
}

test('the same path moves 41 → 42 → 41: the host minimum is outside every reopened file', t => {
  const child = run(t, 'recovery-floor.mjs', ['--json']);
  assert.equal(child.status, 0, child.stderr);
  const rows = JSON.parse(child.stdout);
  assert.equal(new Set(rows.map(row => row.readerPid)).size, 6);
  assert.deepEqual(rows.map(r => [r.step, r.generation, r.minimum, r.freshness, r.reason]), [
    ['pending', 41, 42, 'below_floor', 'below_floor'],
    ['committed', 42, 42, 'floor_met', 'floor_met'],
    ['committed', 42, null, 'unknown', 'missing_checkpoint'],
    ['restored', 41, 42, 'below_floor', 'below_floor'],
    ['restored', 41, null, 'unknown', 'missing_checkpoint'],
    ['restored', 41, null, 'unknown', 'not_independent'],
  ]);
  for (const row of rows) {
    const admitted = row.freshness === 'floor_met';
    assert.equal(row.decision, admitted ? 'admitted' : 'withheld');
    assert.equal(row.sha256, digest(row.generation === 41 ? previous : next));
    assert.deepEqual(row.items, admitted ? tests : null);
  }
  assert.doesNotMatch(child.stdout, /Use port 3000/);
});

test('the checker distinguishes unknown bytes and scope errors from a known stale generation', async () => {
  const unrecognised = await assess(Buffer.concat([next, Buffer.from(' ')]), independent);
  assert.equal(unrecognised.reason, 'unrecognized_checkpoint');
  assert.equal(unrecognised.generation, null);
  const wrongScope = await assess(next, { ...independent, relationshipId: 'other' });
  assert.equal(wrongScope.reason, 'scope_mismatch');
  for (const result of [unrecognised, wrongScope]) {
    assert.equal(result.freshness, 'unknown');
    assert.equal(result.items, null);
  }
  const weak = await assess(previous, { ...independent, generation: 41 });
  assert.equal(weak.freshness, 'floor_met');
  assert.deepEqual(weak.items.map(i => i.id), ['port', 'tests']);
});

test('neither command accepts a checkpoint path or floor override', t => {
  for (const [entry, args] of [
    ['recovery-floor.mjs', ['checkpoint.json']], ['recovery-floor.mjs', ['--floor', '41']],
    ['recovery-reader.mjs', []],
  ]) {
    const result = run(t, entry, args);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
  }
});

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fixtureState, originals } from '../examples/file-replay.mjs';
import { refreshIndex, replayIndex } from '../examples/index-refresh.mjs';
import { scan } from '../examples/project-files.mjs';
import { buildMemoryIndex } from '../src/features/memory/memoryCore.mjs';

const result = replayIndex();
const { steps, droppedEvent, fileHintsOnly } = result;
const sha = value => createHash('sha256').update(value).digest('hex');
function directory(t) {
  const dir = mkdtempSync(join(tmpdir(), 'kairos-refresh-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('the same full scans feed both indexes; edited and missing sources affect just their own notes', () => {
  assert.deepEqual(steps.map(s => s.filesRead.length), [3, 3, 2, 3, 3, 3, 3]);
  assert.deepEqual(steps.map(s => s.refresh.parsed), [
    ['tests', 'style', 'port'], ['port'], ['style'], ['style'], ['style', 'port'], [], [],
  ]);
  assert.deepEqual(steps[1].revisions['port.txt'], { version: 2, sha256: sha('Project: use port 8080.\n') });
  assert.deepEqual(steps[2].revisions['style.txt'], { version: 2, sha256: null });
  assert.deepEqual(steps[3].revisions['style.txt'], { version: 3, sha256: sha('Project: format with Biome.\n') });
  for (const step of steps) {
    assert.equal(step.full.parsed.length, 3);
    assert.deepEqual(step.refresh.hits, step.full.hits);
    assert.ok(step.refresh.hits.project.includes('tests'));
    assert.equal(step.refresh.mode, step === steps[0] ? 'initial' : 'incremental');
  }
  assert.deepEqual(steps.map(s => s.refresh.hits.project), [
    ['port', 'style', 'tests'], ['style', 'tests'], ['tests'], ['tests'], ['tests'],
    ['port', 'tests'], ['port', 'style', 'tests'],
  ]);
});

test('a rebind changes index inputs with zero file events; confirmation changes retrieval with zero parses', () => {
  const [restore, bind, port, both] = steps.slice(3);
  for (const step of [bind, port, both]) {
    assert.deepEqual(step.changed, []);
    assert.deepEqual(step.revisions, restore.revisions);
  }
  assert.deepEqual(bind.claims.filter(c => c.status === 'needs_review').map(c => c.id), ['style', 'port']);
  for (const step of steps.slice(1)) assert.deepEqual(step.refresh.hits['port 3000'], []);
  for (const step of steps.slice(2)) assert.deepEqual(step.refresh.hits.prettier, []);
  for (const step of steps.slice(0, 5)) assert.deepEqual(step.refresh.hits['port 8080'], []);
  for (const step of steps.slice(0, 6)) assert.deepEqual(step.refresh.hits.biome, []);
  assert.deepEqual(port.refresh.hits['port 8080'], ['port']);
  assert.deepEqual(both.refresh.hits.biome, ['style']);
  assert.deepEqual(fileHintsOnly.project, ['tests']);
  assert.deepEqual(fileHintsOnly['port 8080'], []);
  assert.deepEqual(fileHintsOnly.biome, []);
});

test('a missed hint, unknown manifest or extra hint uses a full build, not a partial cache', t => {
  assert.equal(droppedEvent.mode, 'rebuild');
  assert.deepEqual(droppedEvent.changed, ['style.txt']);
  assert.deepEqual(droppedEvent.hits, steps[2].full.hits);
  assert.deepEqual(droppedEvent.parsed, steps[2].full.parsed);
  const dir = directory(t);
  for (const [id, text] of Object.entries(originals)) writeFileSync(join(dir, id), text);
  const start = scan(dir, result.read.relationshipId);
  const original = fixtureState(start.sources);
  const { cache } = refreshIndex(null, original, start.revisions, []);
  const frozen = structuredClone(cache);
  unlinkSync(join(dir, 'style.txt'));
  writeFileSync(join(dir, 'port.txt'), 'Project: use port 9000.\n');
  const { sources, revisions } = scan(dir, result.read.relationshipId, start.revisions);
  const snapshot = { ...original, sources };
  const hints = ['style.txt', 'port.txt'];
  const full = buildMemoryIndex(snapshot);
  const delta = refreshIndex(cache, snapshot, revisions, hints);
  assert.equal(delta.mode, 'incremental');
  assert.deepEqual(delta.parsed, ['style', 'port']);
  assert.deepEqual(delta.cache.index, full);
  const incomplete = { 'tests.txt': revisions['tests.txt'] };
  for (const args of [
    [cache, revisions, undefined], [cache, revisions, ['port.txt']], [cache, revisions, [...hints, 'tests.txt']],
    [cache, revisions, ['port.txt', 'port.txt']], [cache, incomplete, hints], [cache, start.revisions, hints],
    [{ ...cache, revisions: incomplete }, revisions, hints], [{ ...cache, refs: null }, revisions, hints],
  ]) {
    const retry = refreshIndex(args[0], snapshot, args[1], args[2]);
    assert.equal(retry.mode, 'rebuild');
    assert.deepEqual(retry.parsed, [...full.keys()]);
    assert.deepEqual(retry.cache.index, full);
  }
  assert.deepEqual(cache, frozen);
});

test('the standalone entry point only uses its own disposable files and reproduces the published trace', t => {
  const cwd = new URL('../', import.meta.url);
  const temp = directory(t);
  const run = () => execFileSync(process.execPath, ['examples/index-refresh.mjs', '--json'], {
    cwd, encoding: 'utf8', env: { ...process.env, TMPDIR: temp, TEMP: temp, TMP: temp },
  });
  const output = run();
  assert.equal(output, run());
  assert.deepEqual(JSON.parse(output), result);
  assert.deepEqual(readdirSync(temp), []);
  assert.ok(readFileSync(new URL('examples/INDEX-REFRESH.md', cwd), 'utf8').includes(sha(output)));
});

import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  mkdtempSync, mkdirSync, readFileSync, readdirSync, renameSync, rmdirSync, rmSync, utimesSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { scan } from '../examples/project-files.mjs';
import { fixtureReview, fixtureSelection } from '../examples/file-replay.mjs';
import { recallRanked } from '../examples/ranked-recall.mjs';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const entry = fileURLToPath(new URL('../examples/file-replay.mjs', import.meta.url));
function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), 'kairos test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('the documented file replay runs outside the repo, cleans up and keeps the original hits and refs', t => {
  const dir = scratch(t);
  const run = (...args) => execFileSync(process.execPath, [entry, ...args], {
    cwd: dir, encoding: 'utf8', env: { ...process.env, TMPDIR: dir, TEMP: dir, TMP: dir },
  });
  const text = run().trimEnd();
  assert.equal(text.split('\n').length, 6);
  assert.ok(readFileSync(new URL('../README.md', import.meta.url), 'utf8').includes(text));
  const json = run('--json');
  assert.equal(run('--json'), json);
  assert.deepEqual(readdirSync(dir), []);

  const { historical, rankedIds, reads } = JSON.parse(json);
  assert.deepEqual(rankedIds, ['port', 'style', 'tests']);
  const initial = {
    'port.txt': sha('Project: use port 3000.\n'),
    'style.txt': sha('Project: format with Prettier.\n'),
    'tests.txt': sha('Project: test with Vitest.\n'),
  };
  assert.deepEqual(historical.map(c => c.id).sort(), rankedIds);
  for (const { id, status, sources } of historical) {
    const sourceId = id + '.txt';
    assert.equal(status, 'confirmed');
    assert.deepEqual(sources, [{ sourceId, sourceVersion: 'v1', sourceDigest: initial[sourceId] }]);
  }
  const [first, changed, removed, restored] = reads.map(r => r.revisions);
  for (const [id, digest] of Object.entries(initial)) {
    assert.deepEqual(first[id], { version: 1, sha256: digest });
    assert.deepEqual(restored[id], { version: id === 'tests.txt' ? 1 : 3, sha256: digest });
  }
  assert.deepEqual(changed, { ...first, 'port.txt': { version: 2, sha256: sha('Project: use port 8080.\n') } });
  assert.deepEqual(removed, { ...changed, 'style.txt': { version: 2, sha256: null } });
  assert.deepEqual(reads.map(r => r.ranked.examined), [3, 3, 3, 3]);
  assert.deepEqual(reads.map(r => r.ranked.items.map(i => i.id)),
    [rankedIds, ['style', 'tests'], ['tests'], ['tests']]);
  for (const { ranked } of reads.slice(1)) {
    assert.equal(ranked.outcome, 'partial');
    assert.deepEqual(ranked.items.at(-1), { id: 'tests', statement: 'Project: test with Vitest.' });
    assert.ok(!JSON.stringify(ranked.items).includes('port'));
  }
});

test('byte changes beat equal size and mtime; absent, empty and unobserved changes stay distinct', t => {
  const dir = scratch(t);
  const port = join(dir, 'port.txt');
  const replace = text => { writeFileSync(port, text); utimesSync(port, 100, 100); };
  writeFileSync(join(dir, 'tests.txt'), '');
  replace('3000\r\n');
  const before = scan(dir, 'project');
  assert.deepEqual(before.revisions['tests.txt'], { version: 1, sha256: sha('') });
  assert.deepEqual(before.revisions['style.txt'], { version: 1, sha256: null });
  assert.deepEqual(before.sources.map(s => s.id).sort(), ['port.txt', 'tests.txt']);
  replace('8080\r\n');
  const after = scan(dir, 'project', before.revisions);
  assert.deepEqual(after.revisions, { ...before.revisions,
    'port.txt': { version: 2, sha256: sha('8080\r\n') } });
  replace('3000\r\n');
  replace('8080\r\n');
  assert.deepEqual(scan(dir, 'project', after.revisions), after);
});

test('partial history and read errors never silently become a fresh v1 or a missing source', t => {
  const dir = scratch(t);
  const { revisions } = scan(dir, 'project');
  for (const prior of [null, {}, { ...revisions, 'port.txt': { version: 1, sha256: '' } }]) {
    assert.throws(() => scan(dir, 'project', prior), /invalid observation/);
  }
  writeFileSync(join(dir, 'tests.txt'), 'present');
  const full = { ...revisions, 'tests.txt': { version: Number.MAX_SAFE_INTEGER, sha256: null } };
  assert.throws(() => scan(dir, 'project', full), /Version exhausted/);
  assert.throws(() => scan(join(dir, 'unavailable'), 'project', revisions), { code: 'ENOENT' });
});

test('a failed reader emits no context or revisions; retrying the intact files still admits both notes', t => {
  const dir = scratch(t);
  const style = join(dir, 'style.txt');
  const tests = join(dir, 'tests.txt');
  const stored = join(dir, 'selection.json');
  writeFileSync(style, 'Project: format code.');
  writeFileSync(tests, 'Project: run tests.');
  const { revisions, sources } = scan(dir, 'file-demo');
  const selection = JSON.stringify(fixtureSelection(sources));
  writeFileSync(stored, selection);
  const worker = fileURLToPath(new URL('../examples/project-files.mjs', import.meta.url));
  const read = () => spawnSync(process.execPath, [worker, '--fixture-reader'], {
    cwd: dir, encoding: 'utf8', input: JSON.stringify(revisions),
  });
  const before = read();
  assert.equal(before.status, 0);
  assert.deepEqual(JSON.parse(before.stdout).ranked.items.map(item => item.id), ['style', 'tests']);

  // The scan sees different bytes for tests first. A temporary failure on
  // style must discard that tentative observation too, not record a deletion.
  writeFileSync(tests, 'Project: another value.');
  renameSync(style, style + '.saved');
  mkdirSync(style);
  const failed = read();
  assert.notEqual(failed.status, 0);
  assert.match(failed.stderr, /Cannot verify non-file source: style\.txt/);
  assert.equal(failed.stdout, '');
  assert.equal(readFileSync(stored, 'utf8'), selection);

  rmdirSync(style);
  renameSync(style + '.saved', style);
  writeFileSync(tests, 'Project: run tests.');
  const retry = read();
  assert.equal(retry.status, 0);
  assert.equal(retry.stdout, before.stdout);
});

test('the opt-in CLI keeps the restored files and hit order fixed through two independent confirmations', t => {
  const dir = scratch(t);
  const run = (...args) => execFileSync(process.execPath, [entry, '--recertify', ...args], {
    cwd: dir, encoding: 'utf8', env: { ...process.env, TMPDIR: dir, TEMP: dir, TMP: dir },
  });
  const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
  assert.ok(readme.includes('node examples/file-replay.mjs --recertify'));
  const [before, after] = run().trimEnd().split('\n\n');
  for (const part of [before, after]) assert.ok(readme.includes(part));
  const { review, rankedIds, reads, historical } = JSON.parse(run('--json'));
  assert.deepEqual(readdirSync(dir), []);
  assert.equal(review.mode, 'scripted-fixture-only');
  assert.deepEqual(rankedIds, ['port', 'style', 'tests']);
  const [old, bound, port, both] = review.steps;
  assert.deepEqual(old.ranked, reads.at(-1).ranked);
  assert.deepEqual(review.steps.map(step => step.ranked.items.map(item => item.id)), [
    ['tests'], ['tests'], ['port', 'tests'], rankedIds,
  ]);
  assert.deepEqual(review.steps.map(step => step.commands.map(c => [c.kind, c.claimId])), [
    [], [['edit', 'port'], ['edit', 'style']], [['confirm', 'port']], [['confirm', 'style']],
  ]);
  const claim = (step, id) => step.claims.find(c => c.id === id);
  for (const step of review.steps) {
    assert.deepEqual(step.rankedIds, rankedIds);
    assert.deepEqual(step.revisions, reads.at(-1).revisions);
    assert.deepEqual(claim(step, 'tests'), claim(old, 'tests'));
    assert.equal(step.ranked.examined, 3);
  }
  assert.deepEqual(old.claims.map(({ id, status, sources }) => ({ id, status, sources })), historical);
  for (const id of ['port', 'style']) {
    const original = claim(old, id);
    const refreshed = claim(bound, id);
    const confirmed = claim(both, id);
    assert.equal(original.sources[0].sourceVersion, 'v1');
    assert.equal(refreshed.sources[0].sourceVersion, 'v3');
    assert.equal(refreshed.sources[0].sourceDigest, bound.revisions[id + '.txt'].sha256);
    assert.equal(refreshed.sources[0].sourceDigest, original.sources[0].sourceDigest);
    assert.equal(refreshed.sourceVersion, 'claim-2');
    assert.equal(refreshed.status, 'needs_review');
    assert.deepEqual(confirmed.sources, refreshed.sources);
    assert.deepEqual(confirmed.transitions.map(t => t.to), ['confirmed', 'needs_review', 'confirmed']);
  }
  assert.deepEqual(claim(port, 'style'), claim(bound, 'style'));
  assert.deepEqual(claim(port, 'port'), claim(both, 'port'));
});

test('a second edit before confirmation rejects the old decision, not the other claim', t => {
  const dir = scratch(t);
  const port = join(dir, 'port.txt');
  const style = join(dir, 'style.txt');
  writeFileSync(port, 'Project: port 3000.');
  writeFileSync(style, 'Project: format code.');
  writeFileSync(join(dir, 'tests.txt'), 'Project: run tests.');
  const first = scan(dir, 'file-demo');
  const saved = fixtureSelection(first.sources);
  const unchanged = structuredClone(saved);

  writeFileSync(port, 'Project: port 8080.');
  renameSync(style, style + '.saved');
  const changed = scan(dir, 'file-demo', first.revisions);
  assert.throws(() => fixtureReview(saved, changed.sources, 'Rebind both'), /missing source/);
  assert.deepEqual(saved, unchanged);

  writeFileSync(port, 'Project: port 3000.');
  renameSync(style + '.saved', style);
  const restored = scan(dir, 'file-demo', changed.revisions);
  assert.throws(() => fixtureReview(saved, restored.sources, 'Confirm port'), /Invalid source/);
  const { selection } = fixtureReview(saved, restored.sources, 'Rebind both');
  const pending = structuredClone(selection);
  writeFileSync(port, 'Project: port 9090.');
  const newer = scan(dir, 'file-demo', restored.revisions);
  assert.equal(newer.revisions['port.txt'].version, 4);
  assert.throws(() => fixtureReview(selection, newer.sources, 'Confirm port'), /Invalid source/);
  assert.deepEqual(selection, pending);
  const { selection: approved } = fixtureReview(selection, newer.sources, 'Confirm style');
  const result = recallRanked({ ...approved, sources: newer.sources }, approved.hits, approved.options);
  assert.deepEqual(result.items.map(item => item.id), ['style', 'tests']);
});

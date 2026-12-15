import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { runProjectBoundary } from '../examples/project-boundary.mjs';

const script = fileURLToPath(new URL('../examples/project-boundary.mjs', import.meta.url));
const allEvents = [];
const report = runProjectBoundary({ onProcess: event => allEvents.push(event) });
const rows = Object.fromEntries(report.rows.map(row => [row.id, row]));
const A = 'example-project-a';
const B = 'example-project-b';

test('independent projects share the exact file path, content digest, revision and ranked ID', () => {
  const { a, bSame, bDifferent } = report.observed;
  assert.equal(a.projectId, A);
  assert.equal(bSame.projectId, B);
  assert.deepEqual({ ...bSame, projectId: A }, a);
  assert.equal(bDifferent.relativeSource, a.relativeSource);
  assert.deepEqual(bDifferent.ranked, a.ranked);
  assert.notEqual(bDifferent.digest, a.digest);
  assert.equal(bDifferent.revision, 'v2');
});

test('same bytes do not join A and B; missing host bindings withhold without a second read', () => {
  const reasons = {
    'b-reject-a-same': 'ticket_project_mismatch', 'b-reject-a-different': 'ticket_project_mismatch',
    'active-a-reads-b': 'current_project_mismatch', 'active-missing': 'active_project_unknown',
    'ticket-origin-missing': 'ticket_project_unknown', 'current-binding-missing': 'current_project_unknown',
  };
  for (const [id, reason] of Object.entries(reasons)) {
    const { projectId, outcome, context, blocked, liveSourceReads, reason: got } = rows[id];
    assert.deepEqual([projectId, outcome, got, context, blocked, liveSourceReads],
      [null, 'unverified', reason, null, null, 0], id);
  }
  assert.deepEqual([report.legacyMismatch.reason, report.legacyMismatch.context, report.legacyMismatch.liveSourceReads],
    ['retrieval_failed', null, 0]);
});

test('B can use its own note before and after A is withheld; A remains available on reopening and moving', () => {
  for (const [id, project, observed, word] of [
    ['a-initial', A, 'a', 'teal'], ['a-reopen', A, 'a', 'teal'], ['a-moved', A, 'a', 'teal'],
    ['b-own-same', B, 'bSame', 'teal'], ['b-own-different', B, 'bDifferent', 'plum'],
  ]) {
    const r = rows[id], source = report.observed[observed];
    assert.equal(r.projectId, project);
    assert.equal(r.liveSourceReads, 1);
    assert.equal(r.context.length, 1);
    assert.deepEqual(r.blocked, []);
    assert.equal(r.context[0].id, 'guide');
    assert.ok(r.context[0].statement.startsWith('Preview theme: ' + word + '.'));
    assert.deepEqual(r.context[0].sources,
      [{ sourceId: source.relativeSource, sourceVersion: source.revision, sourceDigest: source.digest }]);
  }
  assert.notEqual(rows['a-initial'].host, rows['a-moved'].host);
  assert.deepEqual(rows['a-initial'].context, rows['a-moved'].context);
});

test('capture, reopen, actual move and provenance checks cross real fresh processes', () => {
  assert.equal(allEvents.length, 15);
  for (const event of allEvents) {
    assert.equal(event.exit, 0);
    assert.ok(Number.isSafeInteger(event.pid) && event.pid > 0 && event.pid !== process.pid);
  }
  assert.equal(new Set(allEvents.map(event => event.pid)).size, allEvents.length);
  assert.notEqual(allEvents.find(event => event.event === 'a-initial').pid,
    allEvents.find(event => event.event === 'a-reopen').pid);
});

test('public CLI uses no caller-supplied paths and leaves its temporary workspace clean', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'Kairos 仓外 # v39 '));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const launch = (args, tz) => spawnSync(process.execPath, [script, ...args], {
    cwd, encoding: 'utf8', timeout: 15000,
    env: { ...process.env, TZ: tz, TMPDIR: cwd, TEMP: cwd, TMP: cwd },
  });
  for (const tz of ['Asia/Shanghai', 'UTC']) {
    const out = launch(['--json'], tz);
    assert.equal(out.status, 0, out.stderr);
    assert.equal(out.stdout, JSON.stringify(report, null, 2) + '\n');
    assert.deepEqual(readdirSync(cwd), []);
    assert.doesNotMatch(out.stdout, /file:\/\/|\/tmp\/|\.mjs/);
  }
  const refused = launch(['--project', '.'], 'UTC');
  assert.equal(refused.status, 1);
  assert.equal(refused.stdout, '');
  assert.match(refused.stderr, /^Usage:/);
  assert.deepEqual(readdirSync(cwd), []);
});

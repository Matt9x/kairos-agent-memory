import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { edited, guide, runWorkflow, tests } from '../examples/local-workflow.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const fixture = JSON.parse(readFileSync(join(root, 'tests/fixtures/local-workflow.json')));
const entry = 'examples/local-workflow.mjs';
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const processes = [];
const steps = runWorkflow({ onProcess: p => processes.push(p) });
const byName = name => steps.rows.find(row => row.event === name);
const run = (project, args, cwd = project, env = process.env) => spawnSync(process.execPath,
  [join(project, entry), ...args], { cwd, env, encoding: 'utf8', timeout: 22000, maxBuffer: 1024 * 1024 });

test('each real external read matches the predeclared view, decision and persisted-state table', () => {
  assert.equal(steps.protocol, fixture.protocol);
  assert.equal(steps.names.guide, fixture.usageFile);
  assert.equal(steps.names.tests, fixture.testFile);
  assert.deepEqual([guide, edited, tests], [fixture.original, fixture.changed, fixture.tests]);
  assert.deepEqual(steps.rows.map(row => [
    row.event, row.host, row.observed?.revisions.guide.version ?? null,
    row.observed?.revisions.tests.version ?? null, row.oldTicket.reason ?? null,
    row.context?.map(item => item.id) ?? null, row.checkpoint.written,
  ]), fixture.expected);
  assert.equal(processes.length, 8);
  assert.deepEqual(processes.map(p => [p.event,p.host,p.exit]), [
    ['initialize','original',0], ...steps.rows.map(row => [row.event,row.host,0]),
  ]);
  assert.equal(new Set(processes.map(p => p.pid)).size, 8);
  assert.ok(processes.every(p => Number.isInteger(p.pid) && p.pid > 0));
});

test('same bytes do not bump a revision; an equal-size edit with the same mtime does', () => {
  const { origin, same, changed } = steps.guideRead;
  assert.equal(origin.sha256, same.sha256);
  assert.notEqual(origin.mtimeMs, same.mtimeMs);
  assert.equal(origin.sha256, sha(fixture.original));
  assert.equal(changed.sha256, sha(fixture.changed));
  assert.notEqual(changed.sha256, same.sha256);
  assert.equal(changed.size, same.size);
  assert.equal(changed.mtimeMs, same.mtimeMs);
  const init = byName('initial'), sameRow = byName('same-bytes'), edit = byName('edited');
  assert.equal(init.checkpoint.before, steps.seed.checkpointSha256);
  assert.deepEqual(init.checkpoint,sameRow.checkpoint);
  assert.equal(edit.checkpoint.before, sameRow.checkpoint.after);
  assert.notEqual(edit.checkpoint.after,edit.checkpoint.before);
  assert.deepEqual(edit.observed.revisions.tests,{ version:1,sha256:sha(fixture.tests) });
  assert.deepEqual(edit.observed.revisions.guide,{ version:2,sha256:changed.sha256 });
  assert.equal(edit.observed.sources[0].content,fixture.changed);
});

test('v26 refuses the old snapshot; a fresh read delivers only the independently supported note', () => {
  for (const key of ['edited','copied-reopen','same-file-returns']) {
    const row = byName(key);
    assert.deepEqual(row.oldTicket.uncheckedCacheIds, ['guide','tests']);
    assert.equal(row.oldTicket.reason, 'snapshot_changed');
    assert.equal(row.oldTicket.context, null);
    assert.deepEqual(row.freshRead.uncheckedCacheIds, ['tests']);
    assert.deepEqual(row.freshRead.context, row.context);
    assert.deepEqual(row.context, [{ id:'tests', statement:fixture.tests.trim(), claimVersion:'claim-1',
      sources:[{ sourceId:'tests', sourceVersion:'v1', sourceDigest:sha(fixture.tests) }] }]);
  }
});

test('the cold copy preserves observed version and history; temporary loss does not reset them', () => {
  const edit=byName('edited'), copy=byName('copied-reopen'), missing=byName('guide-unavailable');
  const returns=byName('same-file-returns'), incomplete=byName('incomplete-checkpoint');
  const cases = [copy,missing,returns];
  assert.deepEqual(steps.transfer.map(row => [row.file,row.from,row.to]), [
    [fixture.usageFile,sha(fixture.changed),sha(fixture.changed)],
    [fixture.testFile,sha(fixture.tests),sha(fixture.tests)],
    [steps.names.checkpoint,edit.checkpoint.after,edit.checkpoint.after],
  ]);
  assert.equal(steps.originalStill,edit.checkpoint.after);
  assert.equal(steps.copiedStill,edit.checkpoint.after);
  for (const row of cases) assert.deepEqual(row.checkpoint,{
    before:edit.checkpoint.after,after:edit.checkpoint.after,written:false,
  });
  assert.deepEqual(copy.observed, edit.observed);
  assert.deepEqual(returns.observed, copy.observed);
  assert.equal(missing.context,null);
  assert.equal(missing.observed,null);
  assert.equal(missing.freshRead,null);
  assert.equal(missing.oldTicket.reason,'snapshot_unavailable');
  assert.equal(incomplete.oldTicket.reason,'checkpoint_invalid');
  assert.equal(incomplete.context,null);
  assert.equal(incomplete.observed,null);
  assert.equal(incomplete.checkpoint.before,incomplete.checkpoint.after);
  assert.equal(incomplete.checkpoint.written,false);
});

test('the public CLI runs from a minimal runtime-only consumer and cleans up fixtures', t => {
  const project = mkdtempSync(join(tmpdir(), 'Kairos 最小 库 '));
  t.after(() => rmSync(project, { recursive:true,force:true }));
  const scratch=join(project,'临时 项目');
  mkdirSync(scratch);
  const files = [
    entry, 'examples/local-workflow-client.mjs', 'examples/context-client.mjs',
    'examples/ranked-recall.mjs', 'examples/handoff-clock.mjs',
    'src/features/memory/memoryCore.mjs', 'src/data/localDataCore.mjs',
  ];
  for (const file of files) {
    const target=join(project,file);
    mkdirSync(dirname(target),{ recursive:true });
    copyFileSync(join(root,file),target);
  }
  const env={ ...process.env, TMPDIR:scratch, TMP:scratch, TEMP:scratch };
  const file=run(project,['--json'],scratch,env);
  assert.equal(file.status,0,file.stderr);
  assert.deepEqual(JSON.parse(file.stdout),steps);
  assert.equal(run(project,['--json'],scratch,env).stdout,file.stdout);
  const plain=run(project,[],scratch,env);
  assert.equal(plain.status,0,plain.stderr);
  assert.match(plain.stdout,/copied-reopen \| copied \| v2\/v1 \| snapshot_changed \| tests/);
  const extra=run(project,['--file','somewhere'],scratch,env);
  assert.equal(extra.status,1);
  assert.equal(extra.stdout,'');
  assert.match(extra.stderr,/Usage/);
  assert.deepEqual(readdirSync(scratch),[]);
});

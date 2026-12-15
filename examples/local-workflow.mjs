import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { names } from './local-workflow-client.mjs';

export const guide = 'Preview theme is teal.\n预览主题用青色。\n';
export const edited = 'Preview theme is cyan.\n预览主题用蓝色。\n';
export const tests = 'Verify the preview with Vitest.\n用 Vitest 检查预览。\n';
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const atom = '应用入口.mjs';
const fileNames = [names.guide, names.tests, names.checkpoint];
const clock = 946684800;

// Always start a new process using the copied app and its own files. Only
// these fixed Kairos modules are imported from outside the fixture.
const url = path => JSON.stringify(new URL(path, import.meta.url).href);
const app = [
  'import { applyMemoryCommand } from ' + url('../src/features/memory/memoryCore.mjs') + ';',
  'import { recallRanked } from ' + url('./ranked-recall.mjs') + ';',
  'import { clockOrder } from ' + url('./handoff-clock.mjs') + ';',
  'import { deliver } from ' + url('./context-client.mjs') + ';',
  "import { initialize, reopen } from './client.mjs';",
  'const api = { applyMemoryCommand, recallRanked, clockOrder, deliver };',
  "console.log(JSON.stringify(process.argv[2] === 'init' ? initialize(api) : reopen(api, { emptyRanking: process.argv[2] === 'empty' })));",
].join('\n');

export function runWorkflow({ onProcess = () => {}, receiptControls = false, timelineControls = false, onRead = null, onRestore = null } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'Kairos 外部 消费者 '));
  try {
    function newHost(kind) {
      const directory = join(dir, kind);
      mkdirSync(directory, { mode: 0o700 });
      writeFileSync(join(directory, atom), app, { flag: 'wx' });
      copyFileSync(new URL('./local-workflow-client.mjs', import.meta.url), join(directory, 'client.mjs'));
      return { kind, directory };
    }
    function child(host, action, event) {
      const p = spawnSync(process.execPath, [join(host.directory, atom), action], {
        cwd: host.directory, encoding: 'utf8', timeout: 6000, killSignal: 'SIGKILL', windowsHide: true,
      });
      if (p.error) throw p.error;
      assert.equal(p.status, 0, p.stderr);
      onProcess({ event, host: host.kind, pid: p.pid, exit: p.status });
      return JSON.parse(p.stdout);
    }
    const bytes = (host, file) => readFileSync(join(host.directory, file));
    const usage = host => join(host.directory, names.guide);
    const metadata = host => {
      const { mtimeMs, size } = statSync(usage(host));
      return { mtimeMs, size, sha256: digest(bytes(host, names.guide)) };
    };
    function record(rows, host, event) {
      const result={ event, host: host.kind, ...child(host, 'read', event) };
      rows.push(result);
      onRead?.(result);
    }
    const original = newHost('original');
    for (const [file, value] of [[names.guide, guide], [names.tests, tests]]) {
      writeFileSync(join(original.directory, file), value, { flag: 'wx' });
    }
    utimesSync(usage(original), clock, clock);
    const origin = metadata(original);
    const seed = child(original, 'init', 'initialize');
    const rows = [];
    record(rows, original, 'initial');

    writeFileSync(usage(original), guide);
    utimesSync(usage(original), clock + 40, clock + 40);
    const same = metadata(original);
    record(rows, original, 'same-bytes');

    writeFileSync(usage(original), edited);
    utimesSync(usage(original), clock + 40, clock + 40);
    const changed = metadata(original);
    record(rows, original, 'edited');

    // Ship only the two generated sources and persisted checkpoint to
    // a clean consumer. The application is recreated at the destination.
    const copied = newHost('copied');
    const transfer = fileNames.map(file => {
      copyFileSync(join(original.directory, file), join(copied.directory, file));
      return { file, from: digest(bytes(original, file)), to: digest(bytes(copied, file)) };
    });
    record(rows, copied, 'copied-reopen');
    const empty = receiptControls ? child(copied, 'empty', 'empty-current-ranking') : null;

    // A required path temporarily disappears on this host. Do not turn
    // it into an observed deletion, discard the ledger, or bump a version.
    const hidden = join(copied.directory, '本次不可读.md');
    renameSync(usage(copied), hidden);
    let unavailable = null;
    if (receiptControls) {
      try { statSync(usage(copied)); } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        unavailable = { sourceId: 'guide', observed: error.code };
      }
      assert.ok(unavailable, 'Deleted fixture path still present');
    }
    record(rows, copied, 'guide-unavailable');
    renameSync(hidden, usage(copied));
    if (onRestore) assert.equal(onRestore({ observedGuideSHA256: metadata(copied).sha256 }), 'request-fresh-read');
    record(rows, copied, 'same-file-returns');
    let timeline = null;
    if (timelineControls) {
      // A later, real change to the source that previously passed.
      // This is a fixture edit only, not a change to a saved approval.
      writeFileSync(join(copied.directory, names.tests), 'Verify the preview with Playwright.\n用 Playwright 检查预览。\n');
      timeline = child(copied, 'read', 'later-independent-source-edit');
    }

    const bad = newHost('incomplete');
    for (const file of fileNames.slice(0, 2)) {
      copyFileSync(join(copied.directory, file), join(bad.directory, file));
    }
    const state = JSON.parse(bytes(copied, names.checkpoint));
    delete state.observations;
    writeFileSync(join(bad.directory, names.checkpoint), JSON.stringify(state) + '\n', { flag: 'wx' });
    record(rows, bad, 'incomplete-checkpoint');

    return { protocol: 'synthetic-local-consumer/v1', names, seed, guideRead: { origin, same, changed }, transfer, rows,
      originalStill: digest(bytes(original, names.checkpoint)), copiedStill: digest(bytes(copied, names.checkpoint)),
      ...(receiptControls ? { receiptControls: { empty, unavailable } } : {}),
      ...(timelineControls ? { timeline } : {}) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function print(report) {
  console.log('Disposable bilingual project only. Fresh Node consumer for each read. No actions executed from the notes.');
  console.log('Read | Host | Guide / Tests | Old ticket | Delivered context');
  for (const row of report.rows) {
    const s = row.observed?.revisions;
    const versions = s ? 'v' + s.guide.version + '/v' + s.tests.version : 'unknown';
    const ids = row.context?.map(i => i.id).join(', ') ?? 'withheld';
    console.log([row.event, row.host, versions, row.oldTicket.reason ?? row.oldTicket.outcome, ids].join(' | '));
  }
  console.log('Edit: same size and timestamp as the preceding write; different SHA-256.');
  console.log('No automatic reconfirmation. --json includes transfer hashes, live versions, and the independent citation.');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (!args.length) print(runWorkflow());
  else if (args.length === 1 && args[0] === '--json') console.log(JSON.stringify(runWorkflow(), null, 2));
  else {
    console.error('Usage: node examples/local-workflow.mjs [--json]');
    process.exitCode = 1;
  }
}

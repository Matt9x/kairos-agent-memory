import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { next, previous } from './checkpoint-pair.mjs';
import { scope } from './project-memory.mjs';

// Simulated host input. Keep this fixed across fresh processes and independent
// of which projection is currently on disk. Never persist it with the demo.
const { relationshipId } = scope;
const known = { relationshipId, origin: 'independent', generation: 42 };
const coRestored = { relationshipId, origin: 'same_store', generation: 41 };

async function reopen(directory, step, floor) {
  const child = fork(new URL('./recovery-reader.mjs', import.meta.url), [], {
    cwd: directory, execArgv: [], timeout: 10000, stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
  });
  let row;
  child.once('message', result => { row = result; });
  const closed = once(child, 'close');
  child.send({ floor });
  const [code] = await closed;
  assert.equal(code, 0);
  assert.ok(row);
  return { step, readerPid: child.pid, authority: floor?.origin ?? 'missing', ...row };
}

export async function runDemo() {
  const directory = mkdtempSync(join(tmpdir(), 'kairos-recovery-'));
  const live = join(directory, 'checkpoint.json');
  const pending = join(directory, 'pending.json');
  const backup = join(directory, 'backup.json');
  const create = (path, bytes) => writeFileSync(path, bytes, { flag: 'wx', mode: 0o600 });
  try {
    create(live, previous);
    create(backup, previous);
    create(pending, next);
    const rows = [await reopen(directory, 'pending', known)];

    renameSync(pending, live);
    rows.push(await reopen(directory, 'committed', known));
    rows.push(await reopen(directory, 'committed', null));

    renameSync(backup, live);
    rows.push(await reopen(directory, 'restored', known));
    rows.push(await reopen(directory, 'restored', null));
    rows.push(await reopen(directory, 'restored', coRestored));
    return rows;
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

function print(rows) {
  console.log('Step      | Host        | View | Min | Freshness   | Result');
  for (const row of rows) {
    const result = row.items ? row.items.map(i => i.id).join(', ') : 'Withheld: ' + row.reason;
    console.log([row.step.padEnd(9), row.authority.padEnd(11), String(row.generation).padEnd(4),
      String(row.minimum ?? '-').padEnd(3), row.freshness.padEnd(11), result].join(' | '));
  }
  console.log('Synthetic whole-view floor. Meeting a minimum does not prove this is the latest view.');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args.length === 0 || (args.length === 1 && args[0] === '--json')) {
    const rows = await runDemo();
    if (args.length) console.log(JSON.stringify(rows, null, 2));
    else print(rows);
  } else {
    console.error('Usage: node examples/recovery-floor.mjs [--json]');
    process.exitCode = 1;
  }
}

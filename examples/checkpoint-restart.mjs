import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import {
  mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { digest, inspect, next, previous } from './checkpoint-pair.mjs';

const script = fileURLToPath(import.meta.url);
const live = 'checkpoint.json';
const staged = 'pending.json';
const stops = ['partial', 'before-rename', 'after-rename'];
const create = (path, bytes) => writeFileSync(path, bytes, { flag: 'wx', mode: 0o600, flush: true });
const prefix = next.subarray(0, Math.floor(next.length / 2));

// The writer parks at an exact boundary. No sleeps or races with the reader.
async function worker(role) {
  assert.equal(dirname(process.cwd()), realpathSync(tmpdir()));
  assert.match(basename(process.cwd()), /^kairos-restart-[A-Za-z0-9]{6}$/);
  if (role === 'read') {
    const result = await inspect(readFileSync(live));
    process.send(result, () => process.disconnect());
    return;
  }
  assert.ok(stops.includes(role));
  assert.ok(readFileSync(live).equals(previous));
  create(staged, role === 'partial' ? prefix : next);
  if (role === 'after-rename') renameSync(staged, live);
  process.on('disconnect', () => process.exit(1));
  process.send({ reached: role });
}

async function launch(directory, role) {
  const child = fork(script, ['--worker', role], {
    cwd: directory, execArgv: [], timeout: 10000, stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
  });
  let response;
  child.once('message', message => {
    response = message;
    if (role !== 'read' && message.reached === role) child.kill('SIGKILL');
  });
  const [code, signal] = await once(child, 'close');
  if (role === 'read') {
    assert.equal(code, 0);
    assert.ok(response);
    return { readerPid: child.pid, recovered: response };
  }
  assert.deepEqual(response, { reached: role });
  assert.equal(signal, 'SIGKILL');
  return { writerPid: child.pid, signal };
}

async function trial(stop) {
  const directory = mkdtempSync(join(tmpdir(), 'kairos-restart-'));
  try {
    create(join(directory, live), previous);
    const writer = await launch(directory, stop);
    const reader = await launch(directory, 'read');
    const committed = stop === 'after-rename';
    const expected = committed ? next : previous;
    const files = readdirSync(directory).sort();
    assert.deepEqual(files, committed ? [live] : [live, staged]);
    assert.ok(readFileSync(join(directory, live)).equals(expected));
    assert.equal(reader.recovered.sha256, digest(expected));
    const pending = committed ? null : readFileSync(join(directory, staged));
    if (pending) assert.ok(pending.equals(stop === 'partial' ? prefix : next));
    return { stop, ...writer, ...reader, pendingBytes: pending?.length ?? 0 };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

// A syntactically valid mixture of rows from different generations must not
// pass this fixture's exact-byte check, even with a complete pending file.
async function negativeControl() {
  const directory = mkdtempSync(join(tmpdir(), 'kairos-restart-'));
  try {
    const mixed = { ...JSON.parse(next), memoryClaims: JSON.parse(previous).memoryClaims };
    create(join(directory, live), JSON.stringify(mixed));
    create(join(directory, staged), next);
    const result = await launch(directory, 'read');
    assert.deepEqual(result.recovered, { error: 'unknown_checkpoint' });
    return result;
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

export async function runDemo() {
  const trials = [];
  for (const stop of stops) trials.push(await trial(stop));
  return { trials, mixed: await negativeControl() };
}

function print({ trials, mixed }) {
  console.log('Writer stopped | Guide | Port ref | Status       | Recovered context');
  for (const { stop, recovered: r } of trials) {
    console.log([stop.padEnd(14), r.guide.padEnd(5), r.ref.padEnd(8),
      r.status.padEnd(12), r.context.join(' ')].join(' | '));
  }
  console.log('Mixed live rows + complete pending file: ' + mixed.recovered.error);
  console.log('Synthetic, one local writer. Process interruption only, not a power-loss test.');
}

if (process.argv[1] === script) {
  const args = process.argv.slice(2);
  if (process.send && args.length === 2 && args[0] === '--worker') {
    await worker(args[1]);
  } else if (!args.length || (args.length === 1 && args[0] === '--json')) {
    const result = await runDemo();
    if (args.length) console.log(JSON.stringify(result, null, 2));
    else print(result);
  } else {
    console.error('Usage: node examples/checkpoint-restart.mjs [--json]');
    process.exitCode = 1;
  }
}

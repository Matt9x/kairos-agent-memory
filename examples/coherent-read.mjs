import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fixture, prepare } from './coherent-read-worker.mjs';

const pins = fixture.publications.map(({generation, manifestSHA256, sourceSHA256}) =>
  ({ generation, manifestSHA256, sourceSHA256 }));
const workerFile = new URL('./coherent-read-worker.mjs',import.meta.url);

// No sleep-based interleaving. Register the result listener before giving
// permission for the next operation, and treat early process exit as failure.
function step(child, request, expected) {
  return new Promise((resolve,reject) => {
    function clear() {
      child.off('message',received); child.off('exit',exited); child.off('error',failed);
    }
    function received(row) {
      clear();
      if (row?.stage !== expected) reject(new Error('Unexpected fixture IPC step'));
      else resolve(row);
    }
    function exited(code,signal) { clear(); reject(new Error('Fixture worker stopped: ' + code + ' / ' + signal)); }
    function failed(error) { clear(); reject(error); }
    child.once('message',received); child.once('exit',exited); child.once('error',failed);
    child.send(request,error => { if (error) failed(error); });
  });
}

async function trial(spec, onChildren) {
  const directory=mkdtempSync(join(tmpdir(),'kairos-published-'));
  const running=[];
  function launch(role) {
    const child=fork(workerFile,[role], { cwd:directory, stdio:['ignore','ignore','inherit','ipc'],
      timeout:7000, killSignal:'SIGKILL', execArgv:[] });
    const finished=once(child,'close').catch(error=>[null,error?.code ?? 'process-error']);
    running.push({ child, finished });
    return { child, finished };
  }
  try {
    prepare(directory,spec);
    const reader=launch('reader'), writer=launch('writer');
    const supplied=spec.authority === false ? null : pins;
    const left=await step(reader.child,{stage:'begin',pins:supplied},'left-read');
    const written=await step(writer.child,{stage:'write',action:spec.action},'writes-complete');
    const { stage, observed, plain, bound } = await step(reader.child,{stage:'continue'},'right-read');
    const [readerExit,writerExit]=await Promise.all([reader.finished,writer.finished]);
    assert.deepEqual(readerExit,[0,null]); assert.deepEqual(writerExit,[0,null]);
    onChildren({name:spec.name,reader:reader.child.pid,writer:writer.child.pid,readerExit,writerExit});
    return {
      name:spec.name, pins:supplied !== null, action:spec.action,
      barrier:[left,written,{stage,manifestSHA256:observed.after.sha256 ?? null,swatchSHA256:observed.swatch.sha256 ?? null}],
      observed, plain, bound,
    };
  } finally {
    const done = running.map(async ({child,finished}) => {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      await finished;
    });
    await Promise.allSettled(done);
    rmSync(directory,{recursive:true,force:true});
  }
}

export async function runExperiment({ onChildren = () => {}, caseName = null } = {}) {
  const rows=[];
  const cases = caseName === null ? fixture.cases : fixture.cases.filter(spec => spec.name === caseName);
  if (!cases.length) throw new Error("Unknown synthetic publication case");
  for (const spec of cases) rows.push(await trial(spec,onChildren));
  return { protocol:fixture.protocol, fileNames:fixture.files, trustedCapsule:pins, rows };
}

function print(result) {
  console.log('Two separate files, one published palette. Read guide → writer barrier → read swatch.');
  console.log('Case | Individually eligible notes (comparison only) | Bound release');
  for (const row of result.rows) {
    const shown=row.plain.items.map(x=>x.id).join(', ') || 'none';
    const release=row.bound.generation ?? 'withheld: '+row.bound.reason;
    console.log(row.name+' | '+shown+' | '+release);
  }
  console.log('Read-only decisions for these synthetic inputs. No multi-file transaction is claimed.');
  console.log('--json includes actual source digests, captured manifests and IPC ordering.');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args=process.argv.slice(2);
  if (!args.length) print(await runExperiment());
  else if (args.length===1 && args[0]==='--json') console.log(JSON.stringify(await runExperiment(),null,2));
  else {
    console.error('Usage: node examples/coherent-read.mjs [--json]');
    process.exitCode=1;
  }
}

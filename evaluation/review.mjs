import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { processFailure } from './reproduce.mjs';

const root = fileURLToPath(new URL('../',import.meta.url));
const schema = 'kairos-review/v1';
const variants = {
  legacy: { name:'evaluation/evidence-baseline.json', schema:'kairos-evidence/v1' },
  later: { name:'evaluation/reproduction-baseline.json', schema:'kairos-reproduction/v1' },
  files: { name:'evaluation/review-file-baseline.json', schema:'kairos-review-files/v1' },
};
const legacy = ['source-drift','reconciliation','ranked-window','paired-budget','neutral-edit','stale-index'];
const later = ['handoff','external-caller','context-conflict','conflict-lookup','lab','order-sensitivity','ranking-stability'];
const files = ['local-workflow','coherent-read'];
const groups = { smoke:['source-drift','handoff'], legacy, later, files, all:[...legacy,...later,...files] };

function command(group,id,kind='simulation',path='evaluation/'+id+'.mjs',args=['--json']) {
  return { id,group,kind,args:[path,...args] };
}
const routes = new Map([
  ...legacy.map(id => command('legacy',id)),
  command('later','handoff'),
  command('later','external-caller','local-files','examples/external-caller.mjs',[]),
  command('later','context-conflict','simulation','examples/context-conflict.mjs'),
  command('later','conflict-lookup'),
  command('later','lab','offline-replay','examples/recovery/build.mjs',['--lab']),
  command('later','order-sensitivity'),
  command('later','ranking-stability'),
  ...files.map(id => command('files',id,'local-files','examples/'+id+'.mjs')),
].map(spec => [spec.id,spec]));

const invocation = spec => 'node ' + spec.args.join(' ');
const knownRef = (value,length) => typeof value==='string' && value.length===length && /^[0-9a-f]+$/.test(value);
const labBytes = [
  "import { capture, captureLookup, page } from './examples/recovery/build.mjs';",
  'process.stdout.write(page(await capture(), await captureLookup()));',
].join('\n');

function referenceFor(group) {
  const { name,schema:expectedSchema } = variants[group];
  if (!existsSync(join(root,name))) return { status:'missing-reference', referenceFile:name };
  try {
    const data=JSON.parse(readFileSync(join(root,name),'utf8'));
    const ids=groups[group];
    if (data?.schema!==expectedSchema || !Array.isArray(data.checks) || data.checks.length!==ids.length
        || (group==='legacy' && !knownRef(data.reference,40))
        || data.checks.some((x,i)=>x?.id!==ids[i] || !knownRef(x.sha256,64)
          || (group!=='legacy' && !knownRef(x.revision,40)))) throw new Error('Invalid reference');
    return { name,data };
  } catch {
    return { status:'invalid-reference', referenceFile:name };
  }
}

function inspect(spec, state) {
  const row={ id:spec.id, group:spec.group, kind:spec.kind, rerun:invocation(spec) };
  if (state.status) return { ...row,...state };
  const expected=state.data.checks.find(r=>r.id===spec.id);
  const baseline={ ...row, referenceFile:state.name,
    revision:spec.group==='legacy'?state.data.reference:expected.revision, expected:expected.sha256 };
  const [entry,...args]=spec.args;
  if (!existsSync(join(root,entry))) return { ...baseline,status:'missing-runner' };
  // Use the existing Lab's renderer in memory. Its capture still runs its
  // own disposable local fixtures; unlike the manual rerun it writes no dist.
  const lab=spec.id==='lab';
  const exec=lab?['--input-type=module','--eval',labBytes]:[join(root,entry),...args];
  const child=spawnSync(process.execPath,exec,{
    cwd:root,timeout:lab?15000:10000,maxBuffer:2*1024*1024,killSignal:'SIGKILL',windowsHide:true,
    stdio:['ignore','pipe','pipe'],
  });
  const error=processFailure(child);
  if (error) return { ...baseline,...error };
  const bytes=child.stdout;
  const actual=createHash('sha256').update(bytes).digest('hex');
  const measured={ ...baseline, actual, bytes:bytes.length };
  if (!lab) {
    try { JSON.parse(bytes.toString('utf8')); }
    catch { return { ...measured,status:'invalid-json' }; }
  }
  return { ...measured,status:actual===expected.sha256?'match':'digest-mismatch' };
}

function list() {
  return { schema,selection:'list',groups,
    checks:[...routes.values()].map(spec=>({id:spec.id,group:spec.group,kind:spec.kind,rerun:invocation(spec)})) };
}

function execute(name) {
  const ids=Object.hasOwn(groups,name)?groups[name]:routes.has(name)?[name]:null;
  if (!ids) return { schema,error:usage };
  // Unselected groups neither run nor load their manifest.
  const states=new Map();
  const checks=ids.map(id=>{
    const spec=routes.get(id);
    if (!states.has(spec.group)) states.set(spec.group,referenceFor(spec.group));
    return inspect(spec,states.get(spec.group));
  });
  return { schema,selection:name,matched:checks.filter(row=>row.status==='match').length,total:checks.length,checks };
}

const usage='Usage: node evaluation/review.mjs [--list | smoke | legacy | later | files | all | check-id] [--json]';
function print(result) {
  if (result.error) return console.error(result.error);
  if (result.selection==='list') {
    console.log('Choose one named check or a group; listing runs no checks.');
    console.log('Groups: '+Object.entries(groups).map(([name,ids])=>name+' ('+ids.length+')').join(', '));
    for (const row of result.checks) console.log(row.id+' ['+row.kind+']');
    return;
  }
  for (const row of result.checks) {
    const match=row.status==='match';
    const origin=row.revision?' @'+row.revision.slice(0,12):'';
    console.log((match?'PASS ':'FAIL ')+row.id+' ['+row.kind+']'+origin+': '+row.status);
    if (!match) console.log('  Rerun: '+row.rerun);
  }
  console.log(result.matched+'/'+result.total+' selected outputs match; no unselected check ran.');
}

if (process.argv[1]===fileURLToPath(import.meta.url)) {
  const args=process.argv.slice(2);
  const json=args.at(-1)==='--json';
  if (json) args.pop();
  const name=args[0]??'--list';
  const report=args.length>1?{ schema,error:usage }:name==='--list'?list():execute(name);
  if (json) console.log(JSON.stringify(report,null,2)); else print(report);
  process.exitCode=report.error?2:report.selection==='list'||report.matched===report.total?0:1;
}

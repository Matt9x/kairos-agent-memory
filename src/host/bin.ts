#!/usr/bin/env node
import { createInterface } from 'node:readline';
import { isAbsolute } from 'node:path';
import { DeliveryHost } from './delivery.js';
import { HostError } from './inspector.js';
import { KairosWorkspaceError } from '../workspace/memoryService.js';

function failure(err: unknown) {
  return err instanceof HostError || err instanceof KairosWorkspaceError ? err.code : 'HOST_UNAVAILABLE';
}

function options(argv: string[]) {
  if (argv.length!==6) throw new HostError('BAD_OPTIONS');
  const opts=new Map<string,string>();
  for (let i=0;i<argv.length;i+=2) {
    const key=argv[i]!, value=argv[i+1]!;
    if (!['--repo','--db','--python'].includes(key) || opts.has(key) || !isAbsolute(value)) throw new HostError('BAD_OPTIONS');
    opts.set(key,value);
  }
  return {repoRoot:opts.get('--repo')!,dbPath:opts.get('--db')!,python:opts.get('--python')!};
}

async function dispatch(host:DeliveryHost,method:string,p:any) {
  if (!p || Array.isArray(p) || typeof p!=='object') throw new HostError('INVALID_REQUEST');
  const only=(...fields:string[])=>{
    if (Object.keys(p).some(k=>!fields.includes(k))) throw new HostError('INVALID_REQUEST');
  };
  switch(method) {
    case 'remember': only('key','sourceId','example','mode');return host.remember(p);
    case 'deliver': only('key','intent');return host.deliver(p.key,p.intent);
    case 'current': only('sourceId');return host.current(p.sourceId);
    case 'guardCurrent': only('sourceId');return host.current(p.sourceId,true);
    case 'checkCall': only('sourceId','example');return host.checkCall(p.sourceId,p.example);
    case 'retire': only('key');return host.retire(p.key);
    case 'status': only();return host.status();
    default:throw new HostError('UNKNOWN_METHOD');
  }
}

async function main(){
  if(process.argv.includes('--help')){
    process.stdout.write('kairos-host --repo <absolute root> --db <absolute private database> --python <absolute python 3.10+ executable>\n');
    return;
  }
  const host=new DeliveryHost(options(process.argv.slice(2)));
  const reader=createInterface({input:process.stdin,crlfDelay:Infinity});
  try {
    for await (const line of reader) {
      let id:string|number|null=null;
      try {
        if (line.length>16384) throw new HostError('REQUEST_TOO_LARGE');
        let r;
        try {r=JSON.parse(line);}catch{throw new HostError('INVALID_REQUEST');}
        if (!r || !(Number.isSafeInteger(r.id) || typeof r.id==='string' && /^[a-zA-Z0-9_-]{1,80}$/.test(r.id))) {
          throw new HostError('INVALID_REQUEST');
        }
        id=r.id;
        const result=await dispatch(host,r.method,r.params===undefined ? {} : r.params);
        process.stdout.write(JSON.stringify({id,ok:true,result})+'\n');
      } catch(err){
        process.stdout.write(JSON.stringify({id,ok:false,error:{code:failure(err)}})+'\n');
      }
    }
  } finally {
    reader.close();
    host.close();
  }
}
main().catch(err=>{
  process.stderr.write('kairos-host: '+failure(err)+'\n');
  process.exitCode=1;
});

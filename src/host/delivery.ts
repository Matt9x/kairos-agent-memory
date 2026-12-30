import { randomUUID } from 'node:crypto';
import { closeSync, fstatSync, lstatSync, openSync, readFileSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { WorkspaceMemoryService, CALL_HOST_SCOPE } from '../workspace/memoryService.js';
import { explainMemoryEligibility } from '../core/memoryCore.js';
import { sha256Hex } from '../code-provenance/fileResolver.js';
import { parseSourceId, resolveRepoPath } from '../code-provenance/sourceUri.js';
import { builtinSymbolExtractor } from '../code-provenance/symbolResolver.js';
import { HostError, PythonInspector, validPlan, type Inspection, type Inspector, type Plan } from './inspector.js';

export type ScopeMode = 'binding' | 'symbol';
export type Intent = 'repeat' | 'adapt';
export type RecordCall = { key: string; sourceId: string; example: string; mode?: ScopeMode };
export type Delivery = {
  key: string;
  status: 'eligible' | 'changed' | 'unavailable' | 'not_found' | 'retired';
  mode?: ScopeMode;
  sourceId?: string;
  flags: string[];
  example?: string;
  evidence?: { sourceId: string; signature: string };
};

type Entry = {
  key: string; sourceId: string; claim: string; plan: Plan; mode: ScopeMode;
  defaultsId: string; flags: string[]; original: string; proof: string;
};
type Observation = { text: string; digest: string; symbol: string; relpath: string };
type HostOptions = { repoRoot: string; dbPath: string; python: string };
const SCOPE = CALL_HOST_SCOPE;
const KEY = /^[a-zA-Z_]\w{0,95}$/;
const META = 'call-v1/';
const MAX_FILE = 2*1024*1024;

function identifier(key: string) {
  if (typeof key !== 'string' || !KEY.test(key)) throw new HostError('INVALID_KEY');
  return key;
}
function isHash(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
}
function canonical(e: Omit<Entry,'proof'>) {
  return JSON.stringify([SCOPE,e.key,e.sourceId,e.claim,e.mode,e.plan.positional,e.plan.keywords,e.defaultsId,e.flags,e.original]);
}
function proofOf(e: Omit<Entry,'proof'>, example: string) {
  return sha256Hex(JSON.stringify([canonical(e),example]));
}
function symbolDigest(o: Observation) {
  const symbols = builtinSymbolExtractor.extractSymbols(o.relpath,o.text).filter(x => x.symbolPath === o.symbol);
  if (symbols.length !== 1) throw new HostError('AMBIGUOUS_SYMBOL');
  const s = symbols[0]!;
  return sha256Hex(builtinSymbolExtractor.normalizeSymbol(o.text.slice(s.startIndex,s.endIndex),o.relpath));
}
function observationId(data: Inspection, mode: ScopeMode, observed: Observation) {
  if (!data.projection) return null;
  return sha256Hex(JSON.stringify(['host/1',mode,data.projection,mode==='symbol' ? symbolDigest(observed) : null]));
}
function safeSourceId(raw: string) {
  if (typeof raw !== 'string' || raw.length > 1024 || !/^symbol:[^:#]+\.py#[A-Za-z_]\w*(\.[A-Za-z_]\w*)?$/.test(raw)) {
    throw new HostError('INVALID_SOURCE');
  }
  let parsed;
  try { parsed=parseSourceId(raw); } catch { throw new HostError('INVALID_SOURCE'); }
  if (parsed.raw !== raw || !parsed.symbolPath ||
      parsed.relpath.split('/').some(s => s.startsWith('.') || s.endsWith('.') ||
        /^(?:node_modules|__pycache__|venv|dist|build|credentials?|secrets?|private|tokens?)(?:\.|$)/i.test(s))) {
    throw new HostError('INVALID_SOURCE');
  }
  return { relpath:parsed.relpath, symbol:parsed.symbolPath };
}

/**
 * One opt-in, local call registry per physical worktree. No full-repo scan,
 * lexical search or model calls. Only explicit, validated Python anchors.
 * A delivery observes the file again even if the timestamp has not changed.
 */
export class DeliveryHost {
  private readonly service: WorkspaceMemoryService;
  private readonly inspector: Inspector;
  private queue: Promise<void> = Promise.resolve();
  private closed=false;

  constructor(opts: HostOptions, inspector?: Inspector) {
    this.inspector=inspector ?? new PythonInspector(opts.python);
    this.service=new WorkspaceMemoryService({repoRoot:opts.repoRoot,dbPath:opts.dbPath,scopeId:SCOPE,
      defaultPolicy:'strict',requireReview:true},'call-host');
  }
  close() {
    if (this.closed) return;
    this.closed=true;
    this.inspector.close();
    this.service.close();
  }
  status() {
    return this.serial(async()=>{
      const data=await this.inspector.inspect({text:'def check(value): pass\n',symbol:'check'});
      if (data.signature!=='api(value)') throw new HostError('INSPECTOR_UNAVAILABLE');
      return {protocol:1,ready:true};
    });
  }
  private serial<T>(task:()=>Promise<T>): Promise<T> {
    const result=this.queue.then(async()=>{
      if (this.closed) throw new HostError('HOST_CLOSED');
      this.service.assertWorkspace();
      return task();
    });
    this.queue=result.then(()=>{},()=>{});
    return result;
  }
  private observe(id: string): Observation {
    const {relpath,symbol}=safeSourceId(id);
    const root=this.service.repoRoot;
    try {
      let cursor=root;
      for (const part of relpath.split('/')) {
        cursor=join(cursor,part);
        if (lstatSync(cursor).isSymbolicLink()) throw new HostError('SOURCE_LINK');
      }
      if (this.service.syncer.excludes(relpath)) throw new HostError('SOURCE_EXCLUDED');
      const path=resolveRepoPath(root,relpath);
      if (realpathSync.native(path)!==resolve(root,relpath)) throw new HostError('SOURCE_ALIAS');
      const fd=openSync(path,'r');
      try {
        const st=fstatSync(fd);
        if (!st.isFile() || st.size>MAX_FILE || st.nlink!==1) throw new HostError('SOURCE_UNAVAILABLE');
        const bytes=readFileSync(fd);
        if (bytes.length!==st.size || bytes.includes(0)) throw new HostError('SOURCE_UNAVAILABLE');
        const text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);
        return {text,digest:sha256Hex(text),symbol,relpath};
      } finally { closeSync(fd); }
    } catch { throw new HostError('SOURCE_UNAVAILABLE'); }
  }
  private unchanged(id:string, observed:Observation) {
    this.service.assertWorkspace();
    if (this.observe(id).digest!==observed.digest) throw new HostError('SOURCE_CHANGED');
  }
  private lookup(key:string) {
    const raw=this.service.store.getMeta(SCOPE,META+identifier(key))?.value;
    if (raw===undefined) return null;
    let e:Entry;
    try {e=JSON.parse(raw);} catch {throw new HostError('CORRUPT_RECORD');}
    if (e?.key!==key || !validPlan(e.plan) || typeof e.claim!=='string' ||
        !/^call-[\da-f-]{36}$/.test(e.claim) || !Array.isArray(e.flags) ||
        !['binding','symbol'].includes(e.mode) || !isHash(e.defaultsId) || !isHash(e.original) || !isHash(e.proof)) {
      throw new HostError('CORRUPT_RECORD');
    }
    const snapshot=this.service.store.readLocalSnapshot(SCOPE,[e.claim]);
    const claim=snapshot.claims.find(row=>row.id===e.claim);
    if (!claim) return {raw,entry:e,visible:false as const};
    if (proofOf(e,claim.statement)!==e.proof || claim.scopeId!==SCOPE || claim.sources.length!==1 ||
        claim.sources[0]?.sourceId!==e.claim+'/evidence' || claim.sources[0]?.sourceDigest!==e.original) {
      throw new HostError('CORRUPT_RECORD');
    }
    return {raw,entry:e,visible:true as const,claim,snapshot};
  }

  remember(input:RecordCall) {
    const {key,sourceId,example,mode='binding'}=input;
    return this.serial(async()=>{
      const previous=this.lookup(key);
      if (previous?.visible) throw new HostError('KEY_EXISTS');
      if (typeof example!=='string' || !example.trim() || example.length>2048 ||
          !/^[a-zA-Z_][A-Za-z_0-9]*\s*\([A-Za-z_0-9,= \t]*\)$/.test(example.trim()) ||
          !['binding','symbol'].includes(mode)) throw new HostError('INVALID_EXAMPLE');
      const observed=this.observe(sourceId);
      const data=await this.inspector.inspect({text:observed.text,symbol:observed.symbol,example:example.trim()});
      this.unchanged(sourceId,observed);
      const original=observationId(data,mode,observed);
      if (!original || !data.plan) throw new HostError('EXAMPLE_NOT_BINDABLE');
      const claim='call-'+randomUUID();
      const draft={key,sourceId,mode,claim,plan:data.plan,defaultsId:data.defaultsId,flags:data.flags,original};
      const entry={...draft,proof:proofOf(draft,example.trim())};
      const id=claim+'/evidence';
      const now=new Date().toISOString();
      const store=this.service.store;
      const value=JSON.stringify(entry);
      store.registerHostCall(
        {kind:'upsert_source',scopeId:SCOPE,commandId:randomUUID(),now,
          source:{id,content:'Explicit Python call binding',sourceDigest:original,sourceVersion:'binding-1'}},
        {kind:'propose_claim',commandId:randomUUID(),scopeId:SCOPE,now,
          confirmationPolicy:'grounded',claimId:claim,statement:example.trim(),sourceVersion:'binding-1',
          sourceDigest:original,sources:[{sourceId:id,sourceVersion:'binding-1',sourceDigest:original}]},
        {key:META+key,previous:previous?.raw,value},
        ()=>{
          this.unchanged(sourceId,observed);
          const saved=this.lookup(key);
          return saved?.raw===value && saved.visible && explainMemoryEligibility(saved.snapshot,
            {scopeId:SCOPE,claimId:claim,now}).eligible;
        });
      return {key,status:'recorded' as const,sourceId,mode};
    });
  }

  retire(key:string) {
    return this.serial(async()=>{
      const item=this.lookup(key);
      if (!item) return {key,status:'not_found' as const};
      if (item.visible) {
        await this.service.adapter.execute({kind:'delete',claimId:item.entry.claim,commandId:randomUUID(),
          receiptId:randomUUID(),scopeId:SCOPE,now:new Date().toISOString()});
      }
      return {key,status:'retired' as const};
    });
  }

  /** A preview must bind against live source. Do not persist the proposed call or look up an example. */
  checkCall(sourceId:string, example:string) {
    return this.serial(async()=>{
      if (typeof example!=='string' || !example.trim() || example.length>2048) throw new HostError('INVALID_EXAMPLE');
      const o=this.observe(sourceId);
      const data=await this.inspector.inspect({text:o.text,symbol:o.symbol,example});
      this.unchanged(sourceId,o);
      return {binds:data.projection!==null};
    });
  }

  /** Explicit evidence-only control. This never reads a stored example. */
  current(sourceId:string, includeRevision=false) {
    return this.serial(async()=>{
      const o=this.observe(sourceId);
      const data=await this.inspector.inspect({text:o.text,symbol:o.symbol});
      this.unchanged(sourceId,o);
      return {status:'current' as const,evidence:{sourceId,signature:data.signature},flags:data.flags,
        ...(includeRevision?{revision:o.digest}:{})};
    });
  }

  deliver(key:string,intent:Intent='repeat'):Promise<Delivery> {
    return this.serial<Delivery>(async()=>{
      if (intent!=='repeat' && intent!=='adapt') throw new HostError('INVALID_INTENT');
      const prior=this.lookup(key);
      if (!prior || !prior.visible) return {key,status:prior?'retired':'not_found',flags:[]};
      const e=prior.entry;
      const limited:Delivery={key,status:'unavailable',flags:[]};
      const invalidate=()=>{
        const id=e.claim+'/evidence';
        const src=this.service.store.readLocalSnapshot(SCOPE,[e.claim]).sources.find(s=>s.id===id);
        if (src && src.invalidatedAt==null) {
          this.service.store.applySourceSync(SCOPE,[],[id],new Date().toISOString());
        }
      };
      try {
        const before=this.observe(e.sourceId);
        const info=await this.inspector.inspect({text:before.text,symbol:before.symbol,plan:e.plan});
        this.unchanged(e.sourceId,before);
        const current=this.lookup(key);
        if (!current?.visible || current.raw!==prior.raw) return limited;
        const flags=[...info.flags];
        if (info.projection && info.defaultsId!==e.defaultsId) flags.push('defaults-changed');
        const digest=observationId(info,e.mode,before);
        const match=digest===e.original;
        const advice={sourceId:e.sourceId,signature:info.signature};
        const decision=explainMemoryEligibility(current.snapshot,{scopeId:SCOPE,claimId:e.claim,now:new Date().toISOString()});
        if (!match || !decision.eligible) {
          // Never leak payloads on a lifecycle or visibility failure.
          if (decision.blockers.some(b=>b.code!=='source-invalidated')) return limited;
          if (!match) invalidate();
          return {key,status:'changed',mode:e.mode,sourceId:e.sourceId,flags,evidence:advice};
        }
        const supplement=intent==='adapt' || flags.includes('defaults-changed') || flags.includes('deprecated');
        return {key,status:'eligible',mode:e.mode,sourceId:e.sourceId,flags,example:current.claim.statement,
          ...(supplement?{evidence:advice}:{})};
      } catch(error) {
        if (!(error instanceof HostError)) throw error;
        if (['SOURCE_UNAVAILABLE','INVALID_SOURCE','SYMBOL_NOT_FOUND','AMBIGUOUS_SYMBOL','UNSUPPORTED_SYMBOL'].includes(error.code)) {
          this.service.assertWorkspace();
          invalidate();
        }
        return limited;
      }
    });
  }
}

// Seen-sample regression only. Label functions and all old assertions are immutable inputs.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync,readFileSync,mkdirSync,writeFileSync,realpathSync} from 'node:fs';
import {createRequire} from 'node:module';
import {resolve,dirname,relative,isAbsolute,sep} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {parseArgs} from 'node:util';

const HERE=fileURLToPath(new URL('.',import.meta.url));
const ROOT=existsSync(resolve(HERE,'../../src/code-provenance'))?resolve(HERE,'../..'):resolve(HERE,'../hold');
const SEM=resolve(HERE,'../new-semantic'),PROBES=resolve(HERE,'../new-probes');
const RUN=resolve(HERE,'cache/runtime'),OUT=resolve(HERE,'evidence');
const {values}=parseArgs({options:{cache:{type:'string'},check:{type:'boolean'}}});
const INPUT=realpathSync(values.cache??resolve(SEM,'cache'));
const SHA='5b905eb9baba67490e1890f080deed2c50ea70cc';
const hash=b=>createHash('sha256').update(b).digest('hex');
const digest=p=>hash(readFileSync(p));
const read=p=>JSON.parse(readFileSync(p,'utf8'));
const load=p=>import(pathToFileURL(p));
function save(file,buf) {
  mkdirSync(dirname(file),{recursive:true});
  const rel=relative(realpathSync(HERE),realpathSync(dirname(file)));
  assert.ok(!isAbsolute(rel) && rel.split(sep)[0]!=='..');
  if(existsSync(file))assert.equal(digest(file),hash(buf),'immutable output mismatch');
  else writeFileSync(file,buf,{flag:'wx'});
  return hash(buf);
}
const store=(name,obj)=>save(resolve(OUT,name),JSON.stringify(obj,null,2)+'\n');
const pinned=(file,h)=>{assert.equal(digest(file),h,'frozen input changed');return read(file);};
const OLD=resolve(SEM,'evidence/holdout');
const sealHash='2e49b0b017db3fdc4ebb6f67faee681f85a757e650e707902e4c5e695fb03e7d';
const observationsHash='13d5557e2fb1b5550e4e4ce8ea9e018dfbd1578841184eb3777afab50c16f6f1';
const seal=pinned(resolve(OLD,'seal.json'),sealHash);
const prior=pinned(resolve(OLD,'observations.json'),observationsHash);
const blind=pinned(resolve(OLD,'blind.json'),seal.blindHash).units;
const plans=pinned(resolve(OLD,'plans.json'),seal.planHash).plans;
const previousEngine=pinned(resolve(SEM,'evidence/engine.json'),seal.engineHash);
assert.equal(prior.sealHash,sealHash);
assert.equal(blind.length,2484);
assert.equal(prior.results.length,blind.length);
assert.equal(plans.length,blind.length);
for(const [folder,items] of [[SEM,seal.scripts],[SEM,seal.pins],[PROBES,seal.shared]]) {
  for(const [file,h] of Object.entries(items))assert.equal(digest(resolve(folder,file)),h);
}
const tsPath=createRequire(resolve(ROOT,'package.json')).resolve('typescript');
assert.equal(digest(tsPath),previousEngine.files['node_modules/typescript/lib/typescript.js']);
const ts=createRequire(import.meta.url)(tsPath);
assert.equal(ts.version,'5.9.3');
const {checked}=await load(resolve(PROBES,'contract.mjs'));
const {model,truth}=await load(resolve(SEM,'facts.mjs'));
const {key}=await load(resolve(SEM,'common.mjs'));

function source(path) {
  return execFileSync('git',['--no-optional-locks','-C',ROOT,'show',SHA+':'+path],{
    maxBuffer:4<<20,windowsHide:true,env:{PATH:process.env.PATH,SystemRoot:process.env.SystemRoot,
      GIT_NO_LAZY_FETCH:'1',GIT_OPTIONAL_LOCKS:'0',GIT_CONFIG_NOSYSTEM:'1',
      GIT_CONFIG_GLOBAL:process.platform==='win32'?'NUL':'/dev/null'}});
}

async function runtime() {
  const files={};
  const put=(f,b)=>{files[f]=save(resolve(RUN,f),b);};
  put('package.json','{"type":"module","private":true}\n');
  put('package-lock.json',source('package-lock.json'));
  put('node_modules/typescript/package.json','{"main":"./lib/typescript.js","type":"commonjs"}\n');
  put('node_modules/typescript/lib/typescript.js',readFileSync(tsPath));
  const modules=['src/core/memoryCore','src/core/lifecycle','src/core/provenance',
    ...['resolver','fileResolver','markdownResolver','sourceSuggestions','symbolResolver','sourceUri']
      .map(f=>'src/code-provenance/'+f),'examples/compiler-suggestions','examples/review-guide'];
  for(const module of modules) {
    const file=module+'.ts',text=source(file);
    put(file,text);
    const js=ts.transpileModule(text.toString('utf8'),{fileName:file,reportDiagnostics:true,
      compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,strict:true,
        sourceMap:true,newLine:ts.NewLineKind.LineFeed}});
    assert.equal(js.diagnostics.length,0);
    put('dist-test/'+module+'.js',js.outputText);
    if(!module.endsWith('symbolResolver')) {
      const guide=module.startsWith('examples/');
      assert.equal(files[file],previousEngine.files[(guide?'guide/':'')+file]);
      assert.equal(files['dist-test/'+module+'.js'],previousEngine.files[(guide?'guide/':'dist-test/')+module+'.js']);
    }
  }
  for(const file of ['gate.mjs','contract.mjs','design.json']) {
    const name='research/new-probes/'+file;
    const content=readFileSync(resolve(PROBES,file));
    assert.equal(hash(content),previousEngine.files[name]);
    put(name,content);
  }
  // Keep the exact sealed six-arm implementation below the imports. Both advisors now use
  // the same fixed integrated runtime. The original arm module and all old locks stay untouched.
  const adapter=readFileSync(resolve(SEM,'arms.mjs'),'utf8');
  const bodyAt=adapter.indexOf('export {resolver,normalization};');
  assert.ok(bodyAt>0 && hash(adapter)===seal.scripts['arms.mjs']);
  const body=adapter.slice(bodyAt);
  put('integrated-arms.mjs',[
    "import assert from 'node:assert/strict';",
    "import {createHash} from 'node:crypto';",
    "import {oldAdvisor,resolver,normalization} from './research/new-probes/gate.mjs';",
    "import {createDirectReviewAdvisor} from './dist-test/examples/review-guide.js';",
    "import {applyMemoryCommand,explainMemoryEligibility} from './dist-test/src/core/memoryCore.js';",
    "const hash=x=>createHash('sha256').update(x).digest('hex');",
    'const key=(...args)=>hash(JSON.stringify(['+JSON.stringify(read(resolve(SEM,'design.json')).seed)+',...args]));',
    body,
  ].join('\n'));
  const api=await load(resolve(RUN,'integrated-arms.mjs'));
  const symbols=await load(resolve(RUN,'dist-test/src/code-provenance/symbolResolver.js'));
  assert.equal(symbols.BUILTIN_JS_CALLABLE_BOUNDARY_VERSION,'kairos-js-callable-v2');
  assert.equal(api.normalization,seal.normalization);
  const engine={commit:SHA,baseline:seal.candidate,typescript:ts.version,files,adapterBody:hash(body),
    boundary:symbols.BUILTIN_JS_CALLABLE_BOUNDARY_VERSION,normalization:api.normalization,
    replay:digest(fileURLToPath(import.meta.url)),sealHash,observationsHash};
  return {api,engine};
}
const {api,engine}=await runtime();
const stages={};
for(const era of ['old','next']) {
  const snapshot=pinned(resolve(OLD,era+'.json'),seal[era+'Hash']);
  assert.equal(snapshot.releaseLockSha256,seal.releaseHash);
  stages[era]=new Map(snapshot.rows.map(r=>[r.slot,r]));
}
function input(era,slot,path) {
  const row=stages[era].get(slot);
  const file=row.files?.find(f=>f.path===path), reason=row.excluded||row.missing?.[path];
  assert.ok(Boolean(file)!==Boolean(reason));
  if(reason==='absent-path')return {missing:true,resolveNext:()=>({status:'absent',value:null})};
  if(reason)return {unknown:'unknown-'+reason};
  const root=resolve(INPUT,era,String(slot)), text=checked(root,file);
  const tree=model(path,text);
  if(!tree)return {unknown:'unknown-parse'};
  return {text,tree,root,sourceHash:file.sha256};
}

function restore(u,model) {
  const names=line=>[...model.parsed.fns].filter(([,decl])=>decl?.position.line===line).map(([name])=>name);
  const choices=[];
  for(const caller of names(u.callerLine)) {
    for(const helper of u.kind==='neighbor'?[null]:names(u.subjectLine)) {
      if(key('id',u.slot,u.path,caller,helper).slice(0,24)===u.edge)choices.push({caller,helper});
    }
  }
  assert.equal(choices.length,1,'cannot recover the frozen direct relation');
  assert.equal(key('unit',u.edge,u.kind,u.expected).slice(0,24),u.id);
  const unit={...u,...choices[0]};
  assert.deepEqual(truth(model,unit),{status:'retained',value:'true'});
  return unit;
}

function currentLabel(next,u) {
  if(next.unknown)return {status:next.unknown,value:next.unknown};
  if(next.missing)return {status:'absent-path',value:'false'};
  return truth(next.tree,u);
}

const files=new Map();
for(const [i,u] of blind.entries()) {
  assert.equal(u.id,prior.results[i].id);
  assert.equal(u.id,plans[i].id);
  const f=u.slot+'|'+u.path;
  if(!files.has(f))files.set(f,[]);
  files.get(f).push(i);
}
const results=Array.from({length:blind.length});
let seen=0,changed=0;
for(const indices of files.values()) {
  const {slot,path}=blind[indices[0]];
  const old=input('old',slot,path), next=input('next',slot,path);
  const prepare=api.prepare(old.root,path,old.text,old.tree);
  const resolver=next.tree?api.resolver(next.root,path,next.text,next.tree.parsed):next.resolveNext;
  for(const i of indices) {
    assert.equal(blind[i].fileSha256,old.sourceHash);
    const u=restore(blind[i],old.tree);
    const label=currentLabel(next,u), before=prior.results[i];
    assert.equal(label.status,before.status,'changed edge classification');
    assert.equal(label.value,before.value,'changed label');
    if(!next.unknown) {
      const start=old.tree.parsed.fns.get(u.caller), after=next.tree?.parsed.fns.get(u.caller);
      const same=!!after && old.text.slice(start.start,start.end)===next.text.slice(after.start,after.end);
      assert.equal(same,before.callerUnchanged);
    }
    const prepared=prepare(u);
    const decision=next.unknown?{invalid:prepared.plan.invalid}:api.evaluate(prepared,resolver);
    const changedPlan=JSON.stringify(prepared.plan)!==JSON.stringify(plans[i]);
    const mask=api.arms.map(a=>typeof decision.allowed?.[a]!=='boolean'?'-':decision.allowed[a]?'1':'0').join('');
    results[i]={id:u.id,mask,invalid:decision.invalid,...(changedPlan?{plan:prepared.plan}:{})};
    if(changedPlan)changed++;
  }
  if(++seen%50===0)console.log('verified files',seen,'of',files.size);
  if(values.check)break;
}
if(values.check)console.log('Path and first-file compatibility check passed');
else {
  assert.ok(results.every(Boolean));
  const engineHash=store('engine.json',engine);
  const replayHash=store('decisions.json',{kind:'seen-sample-regression',engineHash,
    arms:api.arms,files:files.size,changedPlans:changed,results});
  console.log(JSON.stringify({commit:SHA,files:files.size,rows:results.length,changedPlans:changed,replayHash}));
}

import assert from 'node:assert/strict';
import {resolve,dirname} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {readFileSync,existsSync,writeFileSync,mkdirSync} from 'node:fs';
import {constants,setPriority} from 'node:os';
import {createHash} from 'node:crypto';
setPriority(0,constants.priority.PRIORITY_BELOW_NORMAL);
const here=dirname(fileURLToPath(import.meta.url));
const research=resolve(here,existsSync(resolve(here,'../../src/code-provenance'))?'..':'../qualified/research');
const read=p=>JSON.parse(readFileSync(p,'utf8'));
const revision=process.argv[4]?.toLowerCase();
if(revision!==undefined)assert.match(revision,/^[a-f0-9]{40}$/);
const dest=revision?resolve(here,'runs',revision.slice(0,12)):here;
const target=revision?'candidate':'v4';
const prior=read(resolve(research,'new-v3audit/result.json')),current=read(resolve(dest,'result.json'));
if(revision)assert.equal(current.commit,revision);
const root=resolve(dest,'cache/first/cache/build/after');
const load=async (p,digest)=>{
  const f=resolve(root,p);
  if(digest)assert.equal(createHash('sha256').update(readFileSync(f)).digest('hex'),digest);
  return import(pathToFileURL(f));
};
const {default:ts}=await load('../node_modules/typescript/lib/typescript.js','3ae902c92cc44dace175c0e69e13a4b0899f6983c6121d76b9ab8dd5795e7675');
const {checked,key}=await load('research/new-probes/contract.mjs');
// The inherited scratch filename has the v2 suffix. Its content is pinned to the v3 build.
const old=await load('dist-test/src/code-provenance/symbolResolver.v2.js',prior.compiled);
const next=await load('dist-test/src/code-provenance/symbolResolver.js',current.compiled);
assert.equal(old.BUILTIN_JS_CALLABLE_BOUNDARY_VERSION,prior.boundary);
assert.equal(next.BUILTIN_JS_CALLABLE_BOUNDARY_VERSION,current.boundary);
function diagnose(file,text,name,desc) {
  if(!desc)return {verdict:'absent'};
  const tree=ts.createSourceFile(file,text,ts.ScriptTarget.Latest,true);
  if(tree.parseDiagnostics.length)return {verdict:'syntax-unknown'};
  const items=[];
  for(const n of tree.statements) {
    if(ts.isFunctionDeclaration(n) && n.name?.text===name)items.push([n,'function',1]);
    if(ts.isVariableStatement(n))for(const d of n.declarationList.declarations)
      if(ts.isIdentifier(d.name) && d.name.text===name)items.push([n,'variable',n.declarationList.declarations.length]);
    if(ts.isClassDeclaration(n) && n.name)for(const member of n.members)
      if(member.name?.text && n.name.text+'.'+member.name.text===name)
        items.push([member,ts.isPropertyDeclaration(member)?'field':'member',1]);
  }
  const hit=items.find(([n])=>n.getStart(tree)===desc.startIndex);
  if(!hit)return {verdict:'outside-reference',declarations:items.length};
  const [n,kind,width]=hit,offset=desc.endIndex-n.end;
  const verdict=items.length>1?'same-name':width>1?'multi-variable':offset<0?'truncated':offset>0?'overrun':'exact';
  return {verdict,kind,offset,declarations:items.length,width};
}
const synthetic=[];
for(const [label,body,name] of [
  ['same-var','var quota=()=>3; var quota=other;','quota'],
  ['second-variable','function quota(){return 1;} var a=3,quota=other;','quota'],
  ['method-field','class Shelf { quota(){return 3;} quota=other; }','Shelf.quota'],
  ['same-field','class Shelf { quota=()=>3; quota=()=>2; }','Shelf.quota'],
  ['variable-continuation','const quota=()=>typeof\ntype;','quota'],
  ['field-continuation','class Shelf { quota=()=>flag\nin source; }','Shelf.quota'],
  ['clear-variable','const quota=()=>typeof\n input;','quota'],
  ['clear-field','class Shelf { quota=()=>this.count; }','Shelf.quota'],
]) {
  const text=body+'\nexport function nearby(){ return 1; }';
  const sample=api=>{
    const items=api.builtinSymbolExtractor.extractSymbols('exercise.ts',text);
    assert.equal(diagnose('exercise.ts',text,'nearby',items.find(d=>d.symbolPath==='nearby')).verdict,'exact');
    return diagnose('exercise.ts',text,name,items.find(d=>d.symbolPath===name)).verdict;
  };
  synthetic.push({label,v3:sample(old),[target]:sample(next)});
}
const changes=[];
for(const u of current.anchors.unexpected) {
  const first=u.prefix==='first',group=first?'new-probes':'new-semantic';
  const data=read(resolve(research,group,'evidence/holdout',u.era+'.json'));
  const files=data.rows.find(row=>row.slot===u.slot).files.filter(f=>f.sha256===u.source);
  const cache=resolve(process.argv[first?2:3]??resolve(here,'..',group,'cache'),u.era,String(u.slot));
  let result;
  for(const f of files) {
    const text=checked(cache,f);
    const get=api=>api.builtinSymbolExtractor.extractSymbols(f.path,text)
      .find(d=>key('anchor',u.slot,'symbol:'+f.path+'#'+d.symbolPath)===u.id);
    const a=get(old),b=get(next);
    if(!a&&!b)continue;
    const name=(a??b).symbolPath;
    result={id:u.id,era:u.era,v3:diagnose(f.path,text,name,a),[target]:diagnose(f.path,text,name,b)};
    break;
  }
  assert.ok(result);
  changes.push(result);
}
const out=resolve(dest,'checks.json'),content=JSON.stringify({synthetic,changes},null,2)+'\n';
if(existsSync(out))assert.equal(readFileSync(out,'utf8'),content);
else writeFileSync(out,content,{flag:'wx'});
console.log(JSON.stringify({synthetic,changes:changes.length}));

// Independent follow-up after the frozen replays. This never enters either sample denominator.
const {parseSourceId}=await load('dist-test/src/code-provenance/sourceUri.js');
const repoRoot=resolve(dest,'cache/fixtures');
mkdirSync(repoRoot,{recursive:true});
const generic=[];
for(const [id,params,order] of [
  ['no-default','T, U','before'],['default','T, U = string','before'],
  ['reverse','T, U = string','after'],['constrained','T, U extends string = "x"','before'],
]) {
  const f='function U(){return 2;}',decl='const pick = <'+params+'>(a:T,b?:U)=>a;';
  const text=(order==='before'?[f,decl]:[decl,f]).join('\n')+'\nfunction nearby(){return 1;}\n';
  const name=id+'.ts',file=resolve(repoRoot,name);
  if(existsSync(file))assert.equal(readFileSync(file,'utf8'),text);
  else writeFileSync(file,text,{flag:'wx'});
  const tree=ts.createSourceFile(name,text,ts.ScriptTarget.Latest,true);
  const program=ts.createProgram([name],{noLib:true,noResolve:true,types:[],typeRoots:[],strict:true,noEmit:true},{
    getSourceFile:n=>n===name?tree:undefined,getDefaultLibFileName:()=>'/unused.d.ts',
    getCurrentDirectory:()=>'',getNewLine:()=>'\n',useCaseSensitiveFileNames:()=>true,getCanonicalFileName:n=>n,
    fileExists:n=>n===name,readFile:n=>n===name?text:undefined,writeFile:()=>assert.fail('no emit')});
  assert.equal(program.getSyntacticDiagnostics(tree).length+program.getSemanticDiagnostics(tree).length,0);
  const kept=api=>['U','pick','nearby'].filter(label=>{
    const value=api.resolveSymbolSource(parseSourceId('symbol:'+name+'#'+label),{repoRoot});
    if(!value)return false;
    const descriptor=api.builtinSymbolExtractor.extractSymbols(name,text).find(x=>x.symbolPath===label);
    assert.equal(diagnose(name,text,label,descriptor).verdict,'exact');
    assert.equal(value.content,api.builtinSymbolExtractor.normalizeSymbol(
      text.slice(descriptor.startIndex,descriptor.endIndex),name));
    return true;
  });
  generic.push({id,v3:kept(old),[target]:kept(next)});
}
const extra=resolve(dest,'generic.json'),bytes=JSON.stringify(generic,null,2)+'\n';
if(existsSync(extra))assert.equal(readFileSync(extra,'utf8'),bytes);
else writeFileSync(extra,bytes,{flag:'wx'});
console.log(JSON.stringify({generic}));

// Isolated old-only reader. Do not import selection modules that depend on other study directories.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync,realpathSync} from 'node:fs';
import {dirname,resolve,relative,isAbsolute,sep} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {constants,setPriority} from 'node:os';

setPriority(0,constants.priority.PRIORITY_BELOW_NORMAL);
export const HERE=dirname(fileURLToPath(import.meta.url));
const study=resolve(HERE,'../qualified/research/new-semantic');
const oldRoot=realpathSync(resolve(HERE,'../new-semantic/cache/old'));
export const digest=buf=>createHash('sha256').update(buf).digest('hex');
export const pins={
  'pure.mjs':'fb5eaac3ebbfeb1a707a3b669ca18f4faa3c80718f3fc4dfa2e38c0fbe7d80e3',
  'common.mjs':'03cb609ea1be70f1099df10ea9bfd13bcbb7fe23c4bc7432c88e35f1e78bfe65',
  'facts.mjs':'c28ad1bf7b52721971e90528010c93af01206ba3127bb8c10e6b2da4443726aa',
  'design.json':'dc6483a11b743e8120427a3500def97bc218cb3719e16905f700ca65a08e3fbe',
  'PROTOCOL.zh-CN.md':'3a4ea9f6da152020d6e31cab676bbc75851d3d1c13636ea8a51815c675197702',
  'old.json':'87f4d04dad8b4325b9c9d0a3077fe9c5e4bdc14d6558237a2fcfe4dc613f673c',
  'plans.json':'d419c5a2290f441a6efcacc87d720969ab2a58de0a25ff3a0eb2c84ec02274fd',
  'blind.json':'a21edaf032e285544a31dc4fbaa10a7f219590f59cd0a1fe60d40bad65a6384d',
};
const paths={};
for(const [f,expected] of Object.entries(pins)) {
  paths[f]=resolve(study,['old.json','plans.json','blind.json'].includes(f)?'evidence/holdout':'.',f);
  assert.equal(digest(readFileSync(paths[f])),expected,'frozen old input drift');
}
const dep=resolve(study,'../../node_modules/typescript/lib/typescript.js');
assert.equal(digest(readFileSync(dep)),'3ae902c92cc44dace175c0e69e13a4b0899f6983c6121d76b9ab8dd5795e7675');
export const {ts,key,rank,design}=await import(pathToFileURL(paths['common.mjs']));
export const {runPure,firstProbe}=await import(pathToFileURL(paths['pure.mjs']));
const load=name=>JSON.parse(readFileSync(paths[name],'utf8'));
const rows=load('old.json').rows;
const selection=load('plans.json').selection;
const blind=load('blind.json').units;
assert.deepEqual(rows.map(r=>r.slot),selection.map(r=>r.slot));

function bytes(slot,file) {
  assert.ok(Number.isInteger(slot) && /^[a-zA-Z0-9_.@/-]+$/.test(file.path));
  const p=realpathSync(resolve(oldRoot,''+slot,file.path));
  const rel=relative(oldRoot,p);
  assert.ok(!isAbsolute(rel) && rel.split(sep)[0]===String(slot));
  const raw=readFileSync(p);
  assert.equal(digest(raw),file.sha256,'old file identity mismatch');
  return raw.toString('utf8').replaceAll(/\r\n?/g,'\n');
}

function calls(fn,visit) {
  const stack=[fn.body];
  while(stack.length) {
    const item=stack.pop();
    if(ts.isFunctionLike(item)||ts.isClassLike(item))continue;
    if(ts.isCallExpression(item)&&!item.questionDotToken&&ts.isIdentifier(item.expression))visit(item);
    ts.forEachChild(item,x=>{stack.push(x);});
  }
}

function candidates(slot,file) {
  const tree=ts.createSourceFile(file.path,bytes(slot,file),ts.ScriptTarget.Latest,false,
    /\.[cm]?js$/i.test(file.path)?ts.ScriptKind.JS:ts.ScriptKind.TS);
  if(tree.parseDiagnostics.length)return null;
  const decl=new Map();
  for(const fn of tree.statements) {
    if(!ts.isFunctionDeclaration(fn)||!fn.name)continue;
    const n=fn.name.text;
    decl.set(n,fn.body&&!decl.has(n)?fn:null);
  }
  const links=[];
  for(const [caller,fn] of decl) {
    if(!fn)continue;
    const names=new Set();
    calls(fn,item=>{
      const helper=item.expression.text;
      if(helper!==caller&&decl.get(helper))names.add(helper);
    });
    for(const helper of names)links.push({caller,helper,rank:key('edge',slot,file.path,caller,helper)});
  }
  return {file,links,rank:key('path',slot,file.path)};
}

export function parse(path,text) {
  const name='/unit.'+path.split('.').at(-1).toLowerCase();
  const tree=ts.createSourceFile(name,text,ts.ScriptTarget.Latest,true);
  const program=ts.createProgram([name],{
    target:ts.ScriptTarget.Latest,module:ts.ModuleKind.ESNext,noEmit:true,noResolve:true,noLib:true,
    allowJs:true,types:[],typeRoots:[],
  },{
    getSourceFile:n=>n===name?tree:undefined,fileExists:n=>n===name,readFile:n=>n===name?text:undefined,
    getDefaultLibFileName:()=>'/unused.d.ts',getCurrentDirectory:()=>'/',getCanonicalFileName:n=>n,
    useCaseSensitiveFileNames:()=>true,getNewLine:()=>'\n',writeFile:()=>assert.fail('no emit'),
  });
  if(program.getSyntacticDiagnostics(tree).length)return null;
  const checker=program.getTypeChecker(), fns=new Map();
  for(const fn of tree.statements) {
    if(!ts.isFunctionDeclaration(fn)||!fn.name)continue;
    const name=fn.name.text,owners=checker.getSymbolAtLocation(fn.name)?.declarations;
    fns.set(name,fn.body&&!fns.has(name)&&owners?.length===1&&owners[0]===fn?fn:null);
  }
  return {fns,checker};
}

export function reconstruct(handle) {
  const all=new Set(),expected=new Set(),baseline=new Set(),saved=new Map();
  for(const u of blind)if(u.kind!=='neighbor') {
    expected.add(u.edge);
    if(u.kind==='behavior')saved.set(u.edge,u.expected);
  }
  let files=0;
  for(const [index,row] of rows.entries()) {
    const slot=row.slot;
    if(row.excluded) {
      assert.equal(row.excluded,selection[index].excluded);
      continue;
    }
    const counts=selection[index].counts;
    const sources=row.files.map(f=>candidates(slot,f)).filter(f=>f?.links.length);
    files+=row.files.length;
    assert.equal(sources.length,counts.filesWithEdges);
    assert.equal(sources.reduce((n,f)=>n+f.links.length,0),counts.candidateEdges??0);
    const top=sources.sort((a,b)=>b.links.length-a.links.length||rank(a,b)).slice(0,design.screen.filePairs);
    const links=[];
    for(const {file,links:edges} of top) {
      const model=parse(file.path,bytes(slot,file));
      if(!model)continue;
      const {checker,fns}=model;
      for(const e of edges) {
        const c=fns.get(e.caller), h=fns.get(e.helper);
        if(!c||!h)continue;
        const sites=[];
        calls(c,n=>{
          if(n.expression.text!==e.helper)return;
          const defs=checker.getSymbolAtLocation(n.expression)?.declarations;
          if(defs?.length===1&&defs[0]===h)sites.push(n);
        });
        if(sites.length)links.push({...e,slot,file,c,h,sites,checker});
      }
    }
    assert.equal(links.length,counts.verifiedEdges);
    const chosen=links.sort(rank).slice(0,design.screen.edgesPerRepo);
    assert.equal(chosen.length,counts.selectedEdges);
    for(const e of chosen) {
      const edge=key('id',slot,e.file.path,e.caller,e.helper).slice(0,24);
      assert.ok(!all.has(edge));
      all.add(edge);
      const probe=firstProbe(e.c,e.h,e.checker);
      assert.ok(JSON.stringify(probe)===JSON.stringify(saved.get(edge)??null),'old behavior probe drift');
      if(probe)baseline.add(edge);
      handle(e,!!probe,expected.has(edge));
    }
  }
  assert.ok([...expected].every(e=>all.has(e)));
  assert.equal(all.size,1187);
  assert.equal(baseline.size,7);
  return {oldFiles:files,selectedEdges:all.size,previouslyMaterialized:expected.size,
          outsideOldBlindTable:all.size-expected.size,originalBehavior:baseline.size};
}

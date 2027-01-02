// Seen-sample follow-up. Only verified local text, a static AST and already frozen inputs are used.
import assert from 'node:assert/strict';
import {existsSync,readFileSync,writeFileSync,realpathSync} from 'node:fs';
import {resolve,relative,sep} from 'node:path';
import {here,study,check,seal,plan,load,mount,sha} from './paths.mjs';

const cache=mount(process.argv[2]);
const {ts,parse,key,pins}=await load('old');
const {guarded}=await load('guard');
const {siteInfo}=await load('probe');
const root=resolve(study,'evidence/holdout');
const input=(name,hash)=>JSON.parse(check(resolve(root,name+'.json'),hash));
const oldInputs=input('old',plan.oldManifest);
const old=new Map(oldInputs.rows.map(r=>[r.slot,r]));
const blind=input('blind',pins['blind.json']).units;
const previous=input('plans',pins['plans.json']).plans;
const outputKey=v=>key('primitive',typeof v,Object.is(v,-0)?'negative-zero':v);

function open(file,slot,era) {
  const dir=realpathSync(resolve(cache,era));
  const p=realpathSync(resolve(dir,''+slot,file.path));
  assert.equal(relative(dir,p).split(sep)[0],String(slot));
  const text=check(p,file.sha256).toString('utf8').replace(/\r\n?/g,'\n');
  const tree=parse(file.path,text);
  if(tree)tree.file=[...tree.fns.values()].find(Boolean)?.getSourceFile() ??
    ts.createSourceFile(file.path,text,ts.ScriptTarget.Latest,true);
  return tree;
}

function direct(tree,c,h) {
  const sites=[];
  let uncertain=false;
  function visit(n) {
    if(ts.isFunctionLike(n)||ts.isClassLike(n)||ts.isTypeNode(n))return;
    if(ts.isCallExpression(n)&&!n.questionDotToken&&ts.isIdentifier(n.expression)&&n.expression.text===h.name.text) {
      const d=tree.checker.getSymbolAtLocation(n.expression)?.declarations;
      if(d?.length!==1)uncertain=true;
      else if(d[0]===h)sites.push(n);
    }
    ts.forEachChild(n,visit);
  }
  visit(c.body);
  return {status:sites.length?'retained':uncertain?'unresolved-binding':'missing-edge',
          arityMatch:siteInfo(sites,h.parameters.length).compatible};
}

function signature(fn) {
  // Ignore local parameter names. Keep type text, default expressions and literal contents token by token.
  const syntax=n=>!n?null:n.getChildCount()?[n.kind,...n.getChildren().map(syntax)]:[n.kind,n.getText()];
  return sha(JSON.stringify({
    async:!!fn.modifiers?.some(n=>n.kind===ts.SyntaxKind.AsyncKeyword),generator:!!fn.asteriskToken,
    generics:fn.typeParameters?.map(syntax)??[],
    parameters:fn.parameters.map(p=>[ts.isIdentifier(p.name)?'simple':syntax(p.name),!!p.questionToken,
      !!p.dotDotDotToken,syntax(p.initializer),syntax(p.type)]),result:syntax(fn.type),
  }));
}
const line=n=>n.getSourceFile().getLineAndCharacterOfPosition(n.getStart()).line+1;
function test(tree,h,p) {
  const verdict=guarded(h,tree.checker,p.input);
  if(!verdict)return {status:'unsupported-path'};
  assert.equal(verdict.calls,0);
  const current=outputKey(verdict.value);
  return {status:current===p.outputDigest?'same':'changed',digest:current};
}

// Verify every old representative and every scheduled input before opening a current source file.
function restore(row) {
  const record=old.get(row.slot);
  assert.ok(!record.excluded && record.archiveSha256===record.receivedSha256);
  for(const f of record.files.filter(f=>f.sha256===row.fileSha256)) {
    const tree=open(f,row.slot,'old');
    if(!tree)continue;
    for(const [helper,h] of tree.fns) {
      if(h?.getStart()!==row.offset||key('unique-helper',row.slot,f.path,helper)!==row.id)continue;
      for(const [caller,c] of tree.fns) {
        if(!c||key('id',row.slot,f.path,caller,helper).slice(0,24)!==row.representativeEdge)continue;
        const site=direct(tree,c,h);
        assert.equal(site.status,'retained');
        assert.equal(site.arityMatch,row.arityMatched);
        for(const probe of [row.first,...(row.contrast??[])]) {
          assert.equal(test(tree,h,probe).status,'same','original probe could not be verified');
        }
        return {path:f.path,caller,helper,cLine:line(c),hLine:line(h),cSignature:signature(c),hSignature:signature(h)};
      }
    }
  }
  throw Error('cannot recover a unique old witness');
}
const before=plan.rows.map(restore);
assert.equal(before.length,49);
const historicalSeal='2e49b0b017db3fdc4ebb6f67faee681f85a757e650e707902e4c5e695fb03e7d';
const registration=input('seal',historicalSeal);
assert.equal(registration.oldHash,plan.oldManifest);
assert.equal(registration.planHash,pins['plans.json']);
assert.equal(registration.blindHash,pins['blind.json']);
const nextInputs=input('next',registration.nextHash);
assert.equal(nextInputs.releaseLockSha256,oldInputs.releaseLockSha256);
const after=new Map(nextInputs.rows.map(r=>[r.slot,r]));
const historyHash='13d5557e2fb1b5550e4e4ce8ea9e018dfbd1578841184eb3777afab50c16f6f1';
const history=input('observations',historyHash);
assert.equal(history.sealHash,historicalSeal);
assert.equal(history.results.length,blind.length);
function decisions(row,ref) {
  const family=blind.map((u,i)=>({u,i})).filter(({u})=>u.edge===row.representativeEdge);
  if(!family.length)return {status:'no-exact-history'};
  const choices=[];
  for(const {u,i} of family) {
    const p=previous[i],past=history.results[i];
    if(u.kind==='neighbor'||u.slot!==row.slot||u.path!==ref.path||u.fileSha256!==row.fileSha256||
      u.callerLine!==ref.cLine||u.subjectLine!==ref.hLine||past.id!==u.id||p.id!==u.id||
      past.slot!==row.slot||past.edge!==row.representativeEdge)return {status:'history-identity-mismatch'};
    if(past.status!=='retained'||!['true','false'].includes(past.value)||
       Object.keys(past.invalid??{}).length||Object.keys(p.invalid).length)return {status:'history-unpaired'};
    const {file,symbol,directed}=past.allowed??{};
    if(![file,symbol,directed].every(b=>typeof b==='boolean'))return {status:'history-incomplete'};
    choices.push({file,symbol,directed,targeted:p.suggestions.directed.count===1});
  }
  if(new Set(choices.map(c=>JSON.stringify(c))).size!==1)return {status:'history-inconsistent'};
  return {status:'matched',...choices[0],records:choices.length};
}
function declaration(tree,name,role) {
  if(tree.fns.get(name))return 'unique';
  if(tree.fns.has(name))return 'ambiguous-'+role;
  if(tree.file.statements.some(n=>n.name?.text===name || (ts.isVariableStatement(n) &&
    n.declarationList.declarations.some(d=>d.name?.text===name))))return 'different-kind-'+role;
  return 'missing-'+role;
}
function verdict(probes) {
  if(probes.some(p=>p.status==='unsupported-path'))return 'unsupported-path';
  return probes.some(p=>p.status==='changed')?'changed':'same';
}
function checkRow(row,i) {
  const ref=before[i],record=after.get(row.slot);
  assert.equal(record.package,old.get(row.slot).package);
  const result={id:row.id,slot:row.slot,representativeEdge:row.representativeEdge,wholeBodyClosed:row.wholeBodyClosed,
    pair:!!row.contrast,oldArityMatch:row.arityMatched};
  const unavailable=why=>({...result,relation:why,local:why,main:why,
    ...(row.contrast?{localContrast:why,mainContrast:why}:{})});
  if(record.excluded)return unavailable('ineligible-'+record.excluded);
  assert.equal(record.archiveSha256,record.receivedSha256);
  const missing=record.missing?.[ref.path];
  const file=record.files.find(f=>f.path===ref.path);
  assert.notEqual(!!file,!!missing);
  if(missing)return unavailable(missing==='absent-path'?'missing-path':'ineligible-'+missing);
  const tree=open(file,row.slot,'next');
  if(!tree)return unavailable('syntax-unknown');
  result.currentFileSha256=file.sha256;
  const h=tree.fns.get(ref.helper),c=tree.fns.get(ref.caller);
  result.helper=declaration(tree,ref.helper,'helper');
  result.caller=declaration(tree,ref.caller,'caller');
  if(!h)return unavailable(result.helper);
  result.signatureChanged=signature(h)!==ref.hSignature;
  if(c)result.callerSignatureChanged=signature(c)!==ref.cSignature;
  const edge=c?direct(tree,c,h):{status:result.caller,arityMatch:null};
  result.relation=edge.status;
  result.newArityMatch=edge.arityMatch;
  const outputs=new Map();
  const compute=p=>{
    if(!outputs.has(p.index))outputs.set(p.index,test(tree,h,p));
    return outputs.get(p.index);
  };
  if(result.signatureChanged)result.local='signature-changed';
  else {
    result.first=compute(row.first);
    result.local=result.first.status;
  }
  result.main=result.relation==='retained'?result.local:result.relation;
  if(row.contrast) {
    if(result.signatureChanged)result.localContrast='signature-changed';
    else {
      result.probes=row.contrast.map(compute);
      result.localContrast=verdict(result.probes);
    }
    result.mainContrast=result.relation==='retained'?result.localContrast:result.relation;
  }
  if(result.relation==='retained')result.history=decisions(row,ref);
  return result;
}
const results=plan.rows.map(checkRow);
const report={schema:'seen-helper-check/1',seal:sha(readFileSync(resolve(here,'SEAL.json'))),
  node:process.version,typescript:ts.version,previousStudySeal:historicalSeal,historyHash,
  currentManifest:registration.nextHash,implementation:Object.fromEntries(['paths.mjs','check.mjs']
    .map(f=>[f,sha(readFileSync(resolve(here,f)))])),results};
const file=resolve(here,'results.json'),body=JSON.stringify(report,null,2)+'\n';
if(existsSync(file))assert.equal(sha(readFileSync(file)),sha(body),'different sealed result');
else writeFileSync(file,body,{flag:'wx'});
const counts={};
for(const r of results)counts[r.main]=(counts[r.main]??0)+1;
console.log(JSON.stringify({verified:before.length,counts,sha:sha(body)}));

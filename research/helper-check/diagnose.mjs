// Post-hoc explanation of the local change. Reuse only the locked first input of that row.
import assert from 'node:assert/strict';
import {existsSync,readFileSync,writeFileSync,realpathSync} from 'node:fs';
import {resolve,relative,sep} from 'node:path';
import {here,study,load,mount,check,plan,sha} from './paths.mjs';
const cache=mount(process.argv[2]);
const {ts,parse,key,runPure}=await load('old');
const {guarded}=await load('guard');
const results=JSON.parse(check(resolve(here,'results.json'),
  '03c4ac01e728e97b254b8a2de5db8e69c33fdae89b190e0ae352f3c49403f9f8'));
const changes=results.results.filter(r=>r.local==='changed');
assert.equal(changes.length,1);
const changed=changes[0],unit=plan.rows.find(u=>u.id===changed.id);
assert.equal(changed.main,'missing-caller');
const projections=[];
const inspect=(era,checksum,fileSha256,expected)=>{
  const manifest=JSON.parse(check(resolve(study,'evidence/holdout',era+'.json'),checksum));
  const files=manifest.rows.find(r=>r.slot===unit.slot).files.filter(f=>f.sha256===fileSha256);
  for(const file of files) {
    const dir=realpathSync(resolve(cache,era));
    const path=realpathSync(resolve(dir,String(unit.slot),file.path));
    assert.equal(relative(dir,path).split(sep)[0],String(unit.slot));
    const tree=parse(file.path,check(path,fileSha256).toString('utf8').replace(/\r\n?/g,'\n'));
    const h=[...tree.fns].find(([name,fn])=>fn&&key('unique-helper',unit.slot,file.path,name)===unit.id)?.[1];
    if(!h)continue;
    const input=unit.first.input;
    const safe=guarded(h,tree.checker,input);
    assert.ok(safe&&safe.calls===0);
    const probe={readCount:0,underTypeof:false,underCondition:false,containsMember:false,containsCall:false};
    let shortCircuitOperand=false;
    const tracked=runPure(h,Symbol(),input,{getSymbolAtLocation(n){
      probe.readCount++;
      for(let p=n.parent;p&&p!==h;p=p.parent) {
        if(ts.isTypeOfExpression(p))probe.underTypeof=true;
        if(ts.isConditionalExpression(p)||ts.isIfStatement(p))probe.underCondition=true;
        if(ts.isBinaryExpression(p)&&[ts.SyntaxKind.AmpersandAmpersandToken,ts.SyntaxKind.BarBarToken,
          ts.SyntaxKind.QuestionQuestionToken].includes(p.operatorToken.kind))shortCircuitOperand=true;
      }
      return tree.checker.getSymbolAtLocation(n);
    }});
    assert.ok(tracked&&Object.is(tracked.value,safe.value));
    assert.equal(key('primitive',typeof safe.value,Object.is(safe.value,-0)?'negative-zero':safe.value),expected);
    function scan(n){
      if(ts.isFunctionLike(n)||ts.isClassLike(n)||ts.isTypeNode(n))return;
      if(ts.isPropertyAccessExpression(n)||ts.isElementAccessExpression(n))probe.containsMember=true;
      if(ts.isCallExpression(n)||ts.isNewExpression(n))probe.containsCall=true;
      ts.forEachChild(n,scan);
    }
    scan(h.body);
    projections.push({boolean:Boolean(safe.value),shortCircuitOperand});
    return {...probe,returnType:safe.value===null?'null':typeof safe.value};
  }
  throw Error('cannot relocate local change');
};
const data={scope:'post-hoc-local-only',id:unit.id,originalEdge:unit.representativeEdge,
  relation:changed.relation,inputDomain:unit.first.domain,oldWholeBodyClosed:unit.wholeBodyClosed,
  old:inspect('old',plan.oldManifest,unit.fileSha256,unit.first.outputDigest),
  current:inspect('next',results.currentManifest,changed.currentFileSha256,changed.first.digest)};
const out=resolve(here,'local-diagnostic.json'),body=JSON.stringify(data,null,2)+'\n';
if(existsSync(out))assert.equal(sha(readFileSync(out)),sha(body));
else writeFileSync(out,body,{flag:'wx'});
console.log(JSON.stringify({localDiagnostic:sha(body),
  sameBooleanProjection:projections[0].boolean===projections[1].boolean,
  readUnderLogicalOperator:projections.map(p=>p.shortCircuitOperand)}));

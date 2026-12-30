// Resolve only opaque witness IDs against the frozen old files, independently of the ranking loop.
import assert from 'node:assert/strict';
import {resolve,relative,sep} from 'node:path';
import {existsSync,readFileSync,writeFileSync,realpathSync} from 'node:fs';
import {HERE,key,parse,design,ts,pins,digest} from './old.mjs';
import {guarded} from './guard.mjs';
const data=resolve(HERE,'../qualified/research/new-semantic/evidence/holdout');
const cache=realpathSync(resolve(HERE,'../new-semantic/cache/old'));
const read=f=>JSON.parse(readFileSync(f,'utf8'));
const summary=read(resolve(HERE,'summary.json'));
const witness=read(resolve(HERE,'witnesses.json'));
const old=new Map(read(resolve(data,'old.json')).rows.map(row=>[row.slot,row]));
const blind=read(resolve(data,'blind.json')).units.filter(u=>u.kind==='behavior');
const oldBehavior=new Set(blind.map(u=>u.edge));
const rows=witness.rows;
const sha=name=>digest(readFileSync(resolve(HERE,name)));
for(const [f,h] of Object.entries({...summary.methods,...witness.method}))assert.equal(sha(f),h,'script drift');
assert.equal(witness.oldManifest,pins['old.json']);
assert.equal(witness.originalInterpreter,pins['pure.mjs']);
const t=x=>x===null?'null':typeof x;
const encode=x=>key('primitive',typeof x,Object.is(x,-0)?'negative-zero':x);
const add=(r,k)=>{r[k]=(r[k]??0)+1;};
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);

function locate(r) {
  for(const f of old.get(r.slot).files.filter(f=>f.sha256===r.fileSha256)) {
    const p=realpathSync(resolve(cache,String(r.slot),f.path));
    assert.equal(relative(cache,p).split(sep)[0],String(r.slot));
    const buf=readFileSync(p);
    assert.equal(digest(buf),r.fileSha256);
    const model=parse(f.path,buf.toString('utf8').replace(/\r\n?/g,'\n'));
    for(const [name,h] of model.fns) {
      if(h?.getStart()===r.offset && key('unique-helper',r.slot,f.path,name)===r.id)
        return {model,h,path:f.path};
    }
  }
  throw Error('stale witness identity');
}
function linked(r,{model,h,path}) {
  const observed=new Map();
  for(const [caller,c] of model.fns) {
    if(!c||c===h)continue;
    const visit=node=>{
      if(ts.isClassLike(node)||ts.isFunctionLike(node)||ts.isTypeNode(node))return;
      if(ts.isCallExpression(node) && !node.questionDotToken && ts.isIdentifier(node.expression) &&
         node.expression.text===h.name.text) {
        const defs=model.checker.getSymbolAtLocation(node.expression)?.declarations;
        if(defs?.length===1&&defs[0]===h) {
          const id=key('id',r.slot,path,caller,h.name.text).slice(0,24);
          const exact=node.arguments.length===h.parameters.length&&!node.arguments.some(ts.isSpreadElement);
          observed.set(id,observed.get(id)||exact);
        }
      }
      ts.forEachChild(node,visit);
    };
    visit(c.body);
  }
  for(const e of r.edges) {
    assert.equal(observed.get(e.edge),e.arityMatch);
    assert.equal(oldBehavior.has(e.edge),e.original);
  }
  const matched=r.edges.filter(e=>e.arityMatch);
  assert.equal(r.representativeEdge,(matched.length?matched:r.edges).map(x=>x.edge).sort()[0]);
}

function permitted(type,value) {
  if(!type)return true;
  if(ts.isParenthesizedTypeNode(type))return permitted(type.type,value);
  if(ts.isUnionTypeNode(type))return type.types.some(x=>permitted(x,value));
  if(type.kind===ts.SyntaxKind.NumberKeyword)return t(value)==='number';
  if(type.kind===ts.SyntaxKind.BooleanKeyword)return t(value)==='boolean';
  if(type.kind===ts.SyntaxKind.StringKeyword)return t(value)==='string';
  if(ts.isLiteralTypeNode(type)) {
    if(type.literal.kind===ts.SyntaxKind.NullKeyword)return value===null;
    if(ts.isStringLiteral(type.literal))return value===type.literal.text;
    if(ts.isNumericLiteral(type.literal))return value===Number(type.literal.text);
    if(type.literal.kind===ts.SyntaxKind.TrueKeyword)return value===true;
    if(type.literal.kind===ts.SyntaxKind.FalseKeyword)return value===false;
  }
  return false;
}

const output={helpers:rows.length,edges:0,owners:new Set(rows.map(r=>r.slot)).size,
  attemptsOnTheseHelpers:0,unsupported:0,explicitTypeConflict:0,accepted:0,returnKinds:{},inputKinds:{},
  firstInputKinds:{},firstIndex:{},firstRequiredFiltering:0,fullBodyAndAllInputs:0,contrasts:0};
const rowIds=new Set(),edgeIds=new Set();
for(const r of rows) {
  const item=locate(r),{model,h}=item;
  linked(r,item);
  assert.ok(!rowIds.has(r.id));
  rowIds.add(r.id);
  for(const e of r.edges){assert.ok(!edgeIds.has(e.edge));edgeIds.add(e.edge);}
  output.edges+=r.edges.length;
  const good=[],limit=h.parameters.length?12:1;
  let earliest=-1;
  for(let i=0;i<limit;i++) {
    const input=h.parameters.map((_,j)=>design.inputs[(i+3*j)%12]);
    const value=guarded(h,model.checker,input);
    output.attemptsOnTheseHelpers++;
    if(!value){output.unsupported++;continue;}
    if(earliest<0)earliest=i;
    if(!input.every((x,j)=>permitted(h.parameters[j].type,x))){output.explicitTypeConflict++;continue;}
    const category=input.length===0?'empty':input.every(x=>t(x)===t(input[0]))?t(input[0]):'mixed';
    output.accepted++;
    add(output.returnKinds,t(value.value));
    add(output.inputKinds,category);
    if(!good.length){add(output.firstInputKinds,category);add(output.firstIndex,i);}
    good.push({index:i,input,returnKind:t(value.value),outputDigest:encode(value.value)});
  }
  assert.equal(good.length,r.guardedInputs);
  assert.equal(new Set(good.map(e=>e.outputDigest)).size>1,r.outputsVary);
  assert.equal(good[0].index,r.first.index);
  if(earliest!==r.first.index)output.firstRequiredFiltering++;
  function check(e) {
    const probe=good.find(x=>x.index===e.index);
    assert.ok(probe&&same(e.input,probe.input)&&e.outputDigest===probe.outputDigest&&e.returnKind===probe.returnKind);
  }
  check(r.first);
  if(r.wholeBodyClosed&&good.length===limit)output.fullBodyAndAllInputs++;
  if(r.contrast) {
    assert.ok(r.wholeBodyClosed&&r.edges.some(x=>x.arityMatch));
    assert.equal(r.contrast.length,2);
    r.contrast.forEach(check);
    const [a,b]=r.contrast;
    assert.ok(a.index<b.index&&a.outputDigest!==b.outputDigest);
    assert.ok(a.input.concat(b.input).every(x=>x!==null&&t(x)===t(a.input[0])));
    output.contrasts++;
  }
}
assert.equal(output.accepted,witness.totals.guardedReturns);
assert.equal(output.edges,witness.subsets.any.edges);
assert.equal(output.contrasts,witness.subsets.closedContrast.helpers);
assert.ok([...oldBehavior].every(id=>edgeIds.has(id)));
const audit={summarySha256:sha('summary.json'),witnessesSha256:sha('witnesses.json'),output};
const dest=resolve(HERE,'audit.json'),body=JSON.stringify(audit,null,2)+'\n';
if(existsSync(dest))assert.equal(sha('audit.json'),digest(body),'evidence drift');
else writeFileSync(dest,body,{flag:'wx'});
console.log(JSON.stringify(audit));

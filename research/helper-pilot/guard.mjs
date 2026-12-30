// This adapter can only remove admissible paths from the frozen interpreter.
import assert from 'node:assert/strict';
import {ts,runPure,design,key,digest} from './old.mjs';
import {measure} from './probe.mjs';
const sentinel=Symbol('denied below H');
const kind=x=>x===null?'null':typeof x;
const encode=x=>Object.is(x,-0)?'number:negative-zero':kind(x)+':'+JSON.stringify(x);
const contained=(owner,n)=>{
  for(let p=n;p;p=p.parent)if(p===owner)return true;
  return false;
};

function scope(fn,checker) {
  const names=new Map();
  function add(name,decl) {
    if(!name)return;
    if(ts.isIdentifier(name)) {
      names.set(name.text,names.has(name.text)?null:decl);
    } else if(ts.isObjectBindingPattern(name)||ts.isArrayBindingPattern(name)) {
      for(const element of name.elements)if(ts.isBindingElement(element))add(element.name,decl);
    }
  }
  for(const param of fn.parameters)add(param.name,param);
  function collect(n) {
    if(ts.isTypeNode(n))return;
    if(ts.isFunctionDeclaration(n)||ts.isClassDeclaration(n)||ts.isEnumDeclaration(n))add(n.name,n);
    if(ts.isFunctionLike(n)||ts.isClassLike(n))return;
    if(ts.isVariableDeclaration(n))add(n.name,n);
    ts.forEachChild(n,collect);
  }
  collect(fn.body);
  function safeBinding(node) {
    if(!ts.isIdentifier(node))return;
    const d=names.get(node.text);
    if(!d||!ts.isIdentifier(d.name))return;
    const symbol=checker.getSymbolAtLocation(node);
    if(symbol?.declarations?.length!==1||symbol.declarations[0]!==d)return;
    if(ts.isParameter(d)&&d.parent===fn)return symbol;
    if(!ts.isVariableDeclaration(d)||!d.initializer||!ts.isVariableDeclarationList(d.parent))return;
    const list=d.parent,statement=list.parent;
    if(!(list.flags&ts.NodeFlags.Const)||(list.flags&ts.NodeFlags.Using)||
       !ts.isVariableStatement(statement)||!ts.isBlock(statement.parent))return;
    // A later declaration in a closer block never inherits a same-named outer value.
    if(node.getStart()<d.end||!contained(statement.parent,node))return;
    return symbol;
  }
  let complete=true;
  function check(n) {
    if(!complete||ts.isTypeNode(n))return;
    if(ts.isVariableDeclaration(n)){if(n.initializer)check(n.initializer);return;}
    if(ts.isIdentifier(n)&&!safeBinding(n))complete=false;
    ts.forEachChild(n,check);
  }
  check(fn.body);
  return {complete,checked:{getSymbolAtLocation:safeBinding}};
}

export function guarded(fn,checker,args) {
  return runPure(fn,sentinel,args,scope(fn,checker).checked);
}

export function fixed(fn,checker) {
  const info=measure(fn,checker);
  const pool=design.inputs;
  const entries=info.attempts.filter(x=>x.baseline);
  const outcome={safe:[],attempted:entries.length,unsupported:0,domainConflict:0,
    rejectedByBinding:0,preliminary:0,closed:false,dynamicStructure:false,arity:info.arity};
  if(!entries.some(x=>x.ok)){outcome.unsupported=entries.length;return outcome;}
  const s=scope(fn,checker);
  outcome.closed=info.closed&&s.complete;
  outcome.dynamicStructure=info.flags.includes('memberAccess')||info.flags.includes('callOrConstructor');
  for(const [i,entry] of entries.entries()) {
    const args=Array.from({length:info.arity},(_,j)=>pool[(i+3*j)%pool.length]);
    assert.equal(entry.id,digest(JSON.stringify(args.map(encode))));
    if(!entry.ok){outcome.unsupported++;continue;}
    outcome.preliminary++;
    if(entry.mismatch){outcome.domainConflict++;continue;}
    const result=runPure(fn,sentinel,args,s.checked);
    if(!result){outcome.rejectedByBinding++;continue;}
    assert.equal(result.calls,0);
    assert.equal(digest(encode(result.value)),entry.valueId,'guarded value mismatch');
    const domain=entry.checked?'primitive-annotation':info.typed?'unresolved-annotation':'unannotated';
    outcome.safe.push({index:i,input:args,domain,returnKind:kind(result.value),
      outputDigest:key('primitive',typeof result.value,Object.is(result.value,-0)?'negative-zero':result.value)});
  }
  assert.equal(entries.length,outcome.safe.length+outcome.unsupported+outcome.domainConflict+outcome.rejectedByBinding);
  return outcome;
}

export function contrast(safe) {
  for(const first of safe) {
    if(!first.input.length||first.input.some(x=>x===null||kind(x)!==kind(first.input[0])))continue;
    const other=safe.find(t=>t.index>first.index&&t.outputDigest!==first.outputDigest&&
      t.input.every(x=>x!==null&&kind(x)===kind(first.input[0])));
    if(other)return [first,other];
  }
  return null;
}

// Never give the frozen interpreter a callable target below H. The sentinel cannot equal a TS declaration.
import assert from 'node:assert/strict';
import {ts,design,runPure,digest} from './old.mjs';
const K=ts.SyntaxKind,stop=Symbol('no nested calls');
const kinds=['number','string','boolean','null'];
const bindable=new Set([K.PlusToken,K.MinusToken,K.AsteriskToken,K.SlashToken,K.PercentToken,
  K.LessThanToken,K.LessThanEqualsToken,K.GreaterThanToken,K.GreaterThanEqualsToken,
  K.EqualsEqualsEqualsToken,K.ExclamationEqualsEqualsToken,K.AmpersandAmpersandToken,K.BarBarToken,K.QuestionQuestionToken]);
const kind=x=>x===null?'null':typeof x;
const encode=x=>Object.is(x,-0)?'number:negative-zero':kind(x)+':'+JSON.stringify(x);
const token=xs=>digest(JSON.stringify(xs.map(encode)));
const distinct=list=>new Set(list).size;
const skip=Symbol('no literal');

function simpleLiteral(n) {
  if(!n)return skip;
  if(ts.isParenthesizedExpression(n))return simpleLiteral(n.expression);
  if(n.kind===K.NullKeyword)return null;
  if(n.kind===K.TrueKeyword)return true;
  if(n.kind===K.FalseKeyword)return false;
  if(ts.isNumericLiteral(n))return Number(n.text);
  if(ts.isStringLiteral(n)||ts.isNoSubstitutionTemplateLiteral(n))return n.text;
  if(ts.isPrefixUnaryExpression(n)&&ts.isNumericLiteral(n.operand)&&n.operator===K.MinusToken)return -Number(n.operand.text);
  return skip;
}

function annotation(type,x) {
  if(!type)return 'unknown';
  if(ts.isParenthesizedTypeNode(type))return annotation(type.type,x);
  if(ts.isUnionTypeNode(type)) {
    const states=type.types.map(t=>annotation(t,x));
    return states.includes('yes')?'yes':states.includes('unknown')?'unknown':'no';
  }
  if(ts.isLiteralTypeNode(type)) {
    const value=simpleLiteral(type.literal);
    return value===skip?'unknown':Object.is(x,value)?'yes':'no';
  }
  if([K.StringKeyword,K.BooleanKeyword,K.NumberKeyword].includes(type.kind)) {
    const name=type.kind===K.StringKeyword?'string':type.kind===K.BooleanKeyword?'boolean':'number';
    return name===kind(x)?'yes':'no';
  }
  if([K.ObjectKeyword,K.ArrayType,K.TupleType,K.FunctionType,K.SymbolKeyword,K.BigIntKeyword,
      K.NeverKeyword,K.UndefinedKeyword].includes(type.kind))return 'no';
  return 'unknown';
}
function signature(fn) {
  const out=new Set(),args=fn.parameters;
  if(fn.asteriskToken||fn.modifiers?.some(m=>m.kind===K.AsyncKeyword))out.add('asyncOrGenerator');
  if(args.length>3)out.add('arityOverThree');
  if(args.some(p=>p.initializer||p.questionToken||p.dotDotDotToken))out.add('defaultOptionalRest');
  if(args.some(p=>!ts.isIdentifier(p.name)||p.name.text==='this'))out.add('nonSimpleParameter');
  else if(distinct(args.map(p=>p.name.text))!==args.length)out.add('duplicateParameter');
  return [...out];
}

// A separate, conservative all-branches structural screen. It does not diagnose the exact failed step.
function audit(fn,checker) {
  const flags=new Set(),seenNames=new Set(fn.parameters.map(p=>p.name.text));
  let hasReturn=false;
  function walk(n) {
    if(!n){flags.add('missingExpression');return;}
    if(ts.isBlock(n)) {for(const s of n.statements)walk(s);return;}
    if(ts.isVariableStatement(n)) {
      if(!(n.declarationList.flags & ts.NodeFlags.Const))flags.add('mutableOrAssignment');
      for(const decl of n.declarationList.declarations) {
        walk(decl.initializer);
        if(!ts.isIdentifier(decl.name)||seenNames.has(decl.name.text))flags.add('complexBinding');
        else seenNames.add(decl.name.text);
      }
      return;
    }
    if(ts.isReturnStatement(n)){hasReturn=true;walk(n.expression);return;}
    if(ts.isIfStatement(n)){walk(n.expression);walk(n.thenStatement);if(n.elseStatement)walk(n.elseStatement);return;}
    if(ts.isConditionalExpression(n)){walk(n.condition);walk(n.whenTrue);walk(n.whenFalse);return;}
    if(ts.isParenthesizedExpression(n)||ts.isTypeOfExpression(n)){walk(n.expression);return;}
    if(ts.isIdentifier(n)) {
      const declarations=checker.getSymbolAtLocation(n)?.declarations;
      if(!seenNames.has(n.text)||declarations?.length!==1||
         !(ts.isVariableDeclaration(declarations[0]) || ts.isParameter(declarations[0])))flags.add('nonlocalReference');
      return;
    }
    if(simpleLiteral(n)!==skip) {
      const v=simpleLiteral(n);
      if((typeof v==='string' && v.length>256) ||
          (typeof v==='number' && (!Number.isFinite(v)||Math.abs(v)>Number.MAX_SAFE_INTEGER)))flags.add('literalLimit');
      return;
    }
    if(ts.isBinaryExpression(n)) {
      if(!bindable.has(n.operatorToken.kind)) {
        const op=n.operatorToken.kind;
        flags.add(op>=K.FirstAssignment&&op<=K.LastAssignment?'mutableOrAssignment':'otherOperator');
      }
      walk(n.left);walk(n.right);return;
    }
    if(ts.isPrefixUnaryExpression(n)) {
      if(![K.PlusToken,K.MinusToken,K.ExclamationToken].includes(n.operator))flags.add('otherOperator');
      walk(n.operand);return;
    }
    if(ts.isPostfixUnaryExpression(n)){flags.add('mutableOrAssignment');walk(n.operand);return;}
    if(ts.isCallExpression(n)||ts.isNewExpression(n)) {
      flags.add('callOrConstructor');walk(n.expression);
      for(const x of n.arguments??[])walk(x);
      return;
    }
    if(ts.isPropertyAccessExpression(n)||ts.isElementAccessExpression(n)) {
      flags.add('memberAccess');walk(n.expression);
      if(ts.isElementAccessExpression(n))walk(n.argumentExpression);
      return;
    }
    if(ts.isFunctionLike(n)||ts.isClassLike(n)){flags.add('nestedFunctionOrClass');return;}
    if(ts.isArrayLiteralExpression(n)||ts.isObjectLiteralExpression(n)){flags.add('aggregate');return;}
    if(ts.isForStatement(n)||ts.isForOfStatement(n)||ts.isForInStatement(n)||ts.isWhileStatement(n)||
       ts.isDoStatement(n))flags.add('loop');
    else if(ts.isSwitchStatement(n))flags.add('switch');
    else if(ts.isThrowStatement(n)||ts.isTryStatement(n))flags.add('throwOrTry');
    else flags.add('otherSyntax');
    ts.forEachChild(n,c=>{if(!ts.isTypeNode(c))walk(c);});
  }
  walk(fn.body);
  if(!hasReturn)flags.add('noExplicitReturn');
  return [...flags].sort();
}

function grid(n) {
  const old=design.inputs;
  const table=new Map();
  function add(args,baseline) {
    const id=token(args);
    if(table.has(id))return;
    const types=args.map(kind);
    const category=n===0?'empty':distinct(types)===1?types[0]:'mixed';
    table.set(id,{id,args,category,baseline,containsNull:args.includes(null)});
  }
  for(let i=0;i<old.length;i++)add(Array.from({length:n},(_,j)=>old[(i+3*j)%old.length]),true);
  for(const type of kinds) {
    const values=old.filter(x=>kind(x)===type);
    function extend(args) {
      if(args.length===n){add(args,false);return;}
      for(const x of values)extend([...args,x]);
    }
    extend([]);
  }
  return [...table.values()];
}
const grids=[0,1,2,3].map(grid);
export const gridSizes=grids.map((g,arity)=>({arity,primary:g.filter(x=>x.baseline).length,expanded:g.length}));

export function measure(fn,checker) {
  const params=fn.parameters,n=params.length,declined=signature(fn),flags=audit(fn,checker);
  const attempts=[];
  if(!declined.length)for(const {args,...entry} of grids[n]) {
    const response=runPure(fn,stop,args,checker);
    const status=args.map((x,i)=>annotation(params[i].type,x));
    if(response)assert.equal(response.calls,0);
    const item={...entry,ok:response!==null,checked:n>0&&status.every(s=>s==='yes'),mismatch:status.includes('no')};
    if(response) {
      item.valueId=digest(encode(response.value));
      item.kind=kind(response.value);
      item.echo=args.some(a=>Object.is(response.value,a));
    }
    attempts.push(item);
  }
  return {arity:n,declined,flags,attempts,typed:params.some(p=>p.type),
    closed:!flags.length&&!declined.length};
}

export function siteInfo(sites,n) {
  const observed=new Set();
  let compatible=false;
  for(const s of sites) {
    if(s.arguments.length!==n||s.arguments.some(ts.isSpreadElement))continue;
    compatible=true;
    const args=s.arguments.map(simpleLiteral);
    if(args.every(x=>x!==skip))observed.add(token(args));
  }
  return {compatible,observed};
}

export function assess(info,expanded) {
  const attempted=info.attempts.filter(t=>expanded||t.baseline);
  const ok=attempted.filter(t=>t.ok);
  const varies=xs=>distinct(xs.map(t=>t.valueId))>1;
  const noNull=ok.filter(t=>!t.containsNull && !t.mismatch);
  const homogeneous=noNull.filter(t=>t.category!=='mixed');
  const withinDomain=kinds.slice(0,3).some(type=>varies(homogeneous.filter(t=>t.category===type)));
  const usable=info.closed && withinDomain;
  const domainSensitive=usable && kinds.slice(0,3).some(type=>{
    const group=homogeneous.filter(t=>t.category===type);
    return varies(group)&&group.some(t=>!t.echo);
  });
  return {attempted,ok,any:!!ok.length,varies:varies(ok),noNull:!!noNull.length,
    typed:ok.some(t=>t.checked),homogeneous:!!homogeneous.length,withinDomain,usable,domainSensitive,
    closedAny:info.closed&&!!ok.length,closedVaries:info.closed&&varies(ok),
    allSuccess:!!ok.length&&ok.length===attempted.length,
    unsupportedOnly:!!ok.length&&!info.closed,onlyNull:!!ok.length&&ok.every(t=>t.containsNull),
    onlyMismatch:!!ok.length&&ok.every(t=>t.mismatch),onlyEcho:!!ok.length&&ok.every(t=>t.echo)};
}

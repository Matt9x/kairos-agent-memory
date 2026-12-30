// A finite AST interpreter, not a JS VM. No globals, dynamic calls, methods, objects, I/O or imports.
import {ts,design,key} from './common.mjs';
const K=ts.SyntaxKind;
const unsupported=Symbol('outside primitive subset');
function insist(ok) { if(!ok) throw unsupported; }
function primitive(v) {
  insist(v===null || typeof v==='boolean' || (typeof v==='string' && v.length<=256) ||
    (typeof v==='number' && Number.isFinite(v) && Math.abs(v)<=Number.MAX_SAFE_INTEGER));
  return v;
}
function signature(fn) {
  return !fn.asteriskToken && !fn.modifiers?.some(m=>m.kind===K.AsyncKeyword) &&
    fn.parameters.length<=3 && fn.parameters.every(p=>ts.isIdentifier(p.name) && !p.dotDotDotToken &&
      !p.initializer && !p.questionToken && p.name.text!=='this') &&
    new Set(fn.parameters.map(p=>p.name.text)).size===fn.parameters.length;
}

export function runPure(caller,helper,inputs,checker) {
  let calls=0, budget=180;
  function invoke(fn,args,depth) {
    insist(signature(fn) && args.length===fn.parameters.length && depth<=1);
    const initial=new Map(fn.parameters.map((p,i)=>[p.name.text,primitive(args[i])]));
    function expr(e,locals) {
      insist(e && --budget>=0);
      const sub=x=>expr(x,locals);
      if(ts.isIdentifier(e)) {
        insist(locals.has(e.text));
        const d=checker.getSymbolAtLocation(e)?.declarations;
        insist(d?.length===1 && (ts.isVariableDeclaration(d[0]) || ts.isParameter(d[0])));
        return locals.get(e.text);
      }
      if(ts.isNumericLiteral(e))return primitive(Number(e.text));
      if(ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e))return primitive(e.text);
      if(e.kind===K.TrueKeyword)return true;
      if(e.kind===K.FalseKeyword)return false;
      if(e.kind===K.NullKeyword)return null;
      if(ts.isParenthesizedExpression(e))return sub(e.expression);
      if(ts.isConditionalExpression(e))return sub(e.condition)?sub(e.whenTrue):sub(e.whenFalse);
      if(ts.isPrefixUnaryExpression(e)) {
        const v=sub(e.operand);
        if(e.operator===K.ExclamationToken)return !v;
        insist(typeof v==='number');
        if(e.operator===K.MinusToken)return primitive(-v);
        if(e.operator===K.PlusToken)return v;
      }
      if(ts.isTypeOfExpression(e))return typeof sub(e.expression);
      if(ts.isCallExpression(e)) {
        insist(depth===0 && ts.isIdentifier(e.expression) && !e.questionDotToken &&
          checker.getSymbolAtLocation(e.expression)?.declarations?.[0]===helper && ++calls<=4);
        return invoke(helper,e.arguments.map(sub),depth+1);
      }
      if(ts.isBinaryExpression(e)) {
        const left=sub(e.left),op=e.operatorToken.kind;
        if(op===K.AmpersandAmpersandToken)return left && sub(e.right);
        if(op===K.BarBarToken)return left || sub(e.right);
        if(op===K.QuestionQuestionToken)return left ?? sub(e.right);
        const right=sub(e.right);
        if(op===K.EqualsEqualsEqualsToken)return left===right;
        if(op===K.ExclamationEqualsEqualsToken)return left!==right;
        insist(typeof left===typeof right && (typeof left==='number' || typeof left==='string'));
        if(op===K.PlusToken)return primitive(left+right);
        if(op===K.LessThanToken)return left<right;
        if(op===K.LessThanEqualsToken)return left<=right;
        if(op===K.GreaterThanToken)return left>right;
        if(op===K.GreaterThanEqualsToken)return left>=right;
        insist(typeof left==='number');
        if(op===K.MinusToken)return primitive(left-right);
        if(op===K.AsteriskToken)return primitive(left*right);
        if(op===K.SlashToken)return primitive(left/right);
        if(op===K.PercentToken)return primitive(left%right);
      }
      throw unsupported;
    }
    function statement(node,locals) {
      insist(--budget>=0);
      if(ts.isReturnStatement(node))return {value:expr(node.expression,locals)};
      if(ts.isVariableStatement(node)) {
        insist(node.declarationList.flags & ts.NodeFlags.Const);
        for(const d of node.declarationList.declarations) {
          insist(ts.isIdentifier(d.name) && !locals.has(d.name.text));
          locals.set(d.name.text,expr(d.initializer,locals));
        }
        return;
      }
      if(ts.isBlock(node)) {
        const local=new Map(locals);
        for(const item of node.statements) {
          const out=statement(item,local);
          if(out)return out;
        }
        return;
      }
      if(ts.isIfStatement(node)) {
        const part=expr(node.expression,locals)?node.thenStatement:node.elseStatement;
        return part?statement(part,locals):undefined;
      }
      throw unsupported;
    }
    const out=statement(fn.body,initial);
    insist(out);
    return primitive(out.value);
  }
  try {
    const value=invoke(caller,inputs,0);
    return {value,calls};
  } catch(e) {
    if(e===unsupported || e instanceof RangeError)return null;
    throw e;
  }
}

function inputs(n,i) {
  return Array.from({length:n},(_,j)=>design.inputs[(i+3*j)%design.inputs.length]);
}
function fingerprint(v) {
  return key('primitive',typeof v,Object.is(v,-0)?'negative-zero':v);
}
export function firstProbe(caller,helper,checker) {
  if(!signature(caller) || !signature(helper))return null;
  for(let i=0;i<design.inputs.length;i++) {
    const args=inputs(caller.parameters.length,i);
    const result=runPure(caller,helper,args,checker);
    if(result?.calls)return {args,output:fingerprint(result.value)};
  }
  return null;
}
export function recheckProbe(caller,helper,checker,expected) {
  const result=runPure(caller,helper,expected.args,checker);
  if(!result)return 'unknown-outside-interpreter';
  return fingerprint(result.value)===expected.output?'true':'false';
}

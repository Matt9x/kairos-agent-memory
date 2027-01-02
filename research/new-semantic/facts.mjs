// Label code is independent of Kairos source suggestions, extraction, and admissibility.
import {ts,design,key,rank,inc,hash} from './common.mjs';
import {checked,parse} from '../new-probes/contract.mjs';
import {firstProbe,recheckProbe} from './pure.mjs';
const K=ts.SyntaxKind;
const operators=new Set([K.EqualsEqualsToken,K.ExclamationEqualsToken,K.EqualsEqualsEqualsToken,
  K.ExclamationEqualsEqualsToken,K.LessThanToken,K.GreaterThanToken,K.LessThanEqualsToken,K.GreaterThanEqualsToken]);
function literal(n) {
  if(!n)return;
  if(ts.isStringLiteral(n) && n.text.length<=64)return ['string',n.text];
  if(ts.isNumericLiteral(n) && Number.isFinite(Number(n.text)))return ['number',Number(n.text)];
  if([K.FalseKeyword,K.TrueKeyword,K.NullKeyword].includes(n.kind))return ['constant',n.kind];
}
function inspect(node,emit) {
  if(ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.name))emit('member',node.name.text);
  if(ts.isElementAccessExpression(node) && ts.isStringLiteral(node.argumentExpression) &&
      node.argumentExpression.text.length<=64)emit('member',node.argumentExpression.text);
  if(ts.isCallExpression(node) && ts.isIdentifier(node.expression) && !node.questionDotToken)
    emit('call',node.expression.text);
  if(ts.isBinaryExpression(node) && operators.has(node.operatorToken.kind))
    for(const side of ['left','right']) {
      const value=literal(node[side]);
      if(value)emit('guard',[node.operatorToken.kind,side,value]);
    }
  if(ts.isCaseClause(node) && literal(node.expression))emit('guard',['case',literal(node.expression)]);
  if(ts.isReturnStatement(node) && literal(node.expression))emit('return',literal(node.expression));
}
function own(body,visit) {
  function walk(n) {
    if(ts.isFunctionLike(n) || ts.isClassLike(n) || ts.isTypeNode(n))return;
    visit(n);
    ts.forEachChild(n,walk);
  }
  walk(body);
}
function code(n) {
  return n && (ts.isFunctionLike(n) || ts.isClassLike(n) || ts.isTypeNode(n));
}
function collect(fn) {
  const terms=new Map();
  own(fn.body,n=>inspect(n,(type,data)=>{
    const term=key(type,data);
    if(!terms.has(term))terms.set(term,{type,term,count:0});
    terms.get(term).count++;
  }));
  return [...terms.values()];
}

// A separate stack traversal rechecks one fixed assertion. No comparison of program bytes.
function recount(fn,expected) {
  let count=0;
  const stack=[fn.body];
  while(stack.length) {
    const n=stack.pop();
    if(code(n))continue;
    inspect(n,(type,data)=>{if(type===expected.type && key(type,data)===expected.term)count++;});
    ts.forEachChild(n,x=>{stack.push(x);});
  }
  return count===expected.count?'true':'false';
}

export function model(path,text) {
  const parsed=parse(path,text);
  if(!parsed)return null;
  try {
    const name='/unit.'+path.split('.').at(-1).toLowerCase();
    const file=ts.createSourceFile(name,text,ts.ScriptTarget.Latest,true);
    const program=ts.createProgram([name],{noResolve:true,noLib:true,allowJs:true,types:[],typeRoots:[],
      noEmit:true,target:ts.ScriptTarget.Latest,module:ts.ModuleKind.ESNext},
      {getSourceFile:n=>n===name?file:undefined,fileExists:n=>n===name,readFile:n=>n===name?text:undefined,
       getDefaultLibFileName:()=>'/unused.d.ts',getCurrentDirectory:()=>'/',getCanonicalFileName:n=>n,
       useCaseSensitiveFileNames:()=>true,getNewLine:()=>'\n',writeFile:()=>{throw Error('No emit');}});
    if(program.getSyntacticDiagnostics(file).length)return null;
    const checker=program.getTypeChecker(), declarations=new Map();
    for(const fn of file.statements) {
      if(!ts.isFunctionDeclaration(fn) || !fn.name)continue;
      const label=fn.name.text, symbol=checker.getSymbolAtLocation(fn.name);
      declarations.set(label,fn.body && !declarations.has(label) &&
        symbol?.declarations?.length===1 && symbol.declarations[0]===fn ? fn:null);
    }
    return {parsed,checker,declarations};
  } catch(e) {
    if(e instanceof RangeError)return null;
    throw e;
  }
}

export function relation(tree,caller,helper) {
  if(!tree)return 'unknown-parse';
  const c=tree.declarations.get(caller),h=tree.declarations.get(helper);
  if(c===null || (helper && h===null))return 'unknown-ambiguous';
  if(!c)return 'missing-caller';
  if(!helper)return 'retained';
  if(!h)return 'missing-helper';
  let found=false,ambiguous=false;
  own(c.body,n=>{
    if(!ts.isCallExpression(n) || !ts.isIdentifier(n.expression) ||
        n.expression.text!==helper || n.questionDotToken)return;
    const decl=tree.checker.getSymbolAtLocation(n.expression)?.declarations;
    if(decl?.length!==1)ambiguous=true;
    else if(decl[0]===h)found=true;
  });
  return found?'retained':ambiguous?'unknown-binding':'missing-edge';
}

export function truth(tree,u) {
  const status=relation(tree,u.caller,u.helper);
  if(status!=='retained')return {status,value:status.startsWith('missing-')?'false':status};
  const h=tree.declarations.get(u.helper??u.caller);
  const value=u.kind==='behavior'?recheckProbe(tree.declarations.get(u.caller),h,tree.checker,u.expected)
    :recount(h,u.expected);
  return {status,value};
}

function chosen(terms,slot,path,caller,helper) {
  const ranked=terms.map(item=>({...item,rank:key('fact',slot,path,caller,helper,item.term)})).sort(rank);
  const unique=new Map();
  for(const {rank:_,...fact} of ranked)if(!unique.has(fact.type))unique.set(fact.type,fact);
  return [...unique.values()];
}

export function select(slot,files,root) {
  const counts={files:files.length}, candidates=[];
  for(const f of files) {
    const tree=parse(f.path,checked(root,f));
    if(!tree) {inc(counts,'parseFailed');continue;}
    const edges=[];
    for(const [caller,decl] of tree.fns) {
      if(!decl){inc(counts,'ambiguous');continue;}
      inc(counts,'declarations');
      for(const helper of decl.calls.keys())edges.push({caller,helper,rank:key('edge',slot,f.path,caller,helper)});
    }
    if(edges.length) {
      candidates.push({f,edges,rank:key('path',slot,f.path)});
      inc(counts,'candidateEdges',edges.length);
    }
  }
  counts.filesWithEdges=candidates.length;
  const top=candidates.sort((a,b)=>b.edges.length-a.edges.length || rank(a,b)).slice(0,design.screen.filePairs);
  const models=new Map(), verified=[];
  for(const {f,edges} of top) {
    const tree=model(f.path,checked(root,f));
    if(!tree) {inc(counts,'modelFailure');continue;}
    models.set(f.path,tree);
    for(const edge of edges) {
      const status=relation(tree,edge.caller,edge.helper);
      if(status==='retained')verified.push({...edge,path:f.path});
      else inc(counts,'old-'+status);
    }
  }
  counts.verifiedEdges=verified.length;
  const selected=verified.sort(rank).slice(0,design.screen.edgesPerRepo);
  counts.selectedEdges=selected.length;
  const units=[];
  for(const {f} of top) {
    const path=f.path, tree=models.get(path);
    const edges=selected.filter(e=>e.path===path);
    if(!tree || !edges.length)continue;
    const endpoints=new Set(edges.flatMap(e=>[e.caller,e.helper]));
    const facts=new Map();
    const options=(caller,helper)=>{
      const name=helper??caller;
      if(!facts.has(name))facts.set(name,collect(tree.declarations.get(name)));
      return chosen(facts.get(name),slot,path,caller,helper);
    };
    function add(kind,caller,helper,expected) {
      const edge=key('id',slot,path,caller,helper).slice(0,24);
      const id=key('unit',edge,kind,expected).slice(0,24);
      const head=tree.parsed.fns.get(caller);
      const decl=tree.parsed.fns.get(helper??caller);
      const unit={slot,id,edge,path,kind,caller,helper,expected,fileSha256:f.sha256,
        callerLine:head.position.line,subjectLine:decl.position.line};
      units.push(unit);
      inc(counts,kind);
    }
    for(const {caller,helper} of edges) {
      const terms=options(caller,helper);
      if(!terms.length)inc(counts,'withoutLexicalFact');
      for(const term of terms)add('lexical',caller,helper,term);
      const probe=firstProbe(tree.declarations.get(caller),tree.declarations.get(helper),tree.checker);
      if(probe)add('behavior',caller,helper,probe);
      else inc(counts,'outsideInterpreter');
    }
    const remaining=[...tree.declarations].filter(([name,fn])=>fn && !endpoints.has(name))
      .map(([name])=>({name,rank:key('neighbor',slot,path,name)})).sort(rank);
    let neighbors=0;
    for(const {name} of remaining) {
      if(neighbors>=design.screen.neighborsPerFile)break;
      const term=options(name,null)[0];
      if(term){add('neighbor',name,null,term);neighbors++;}
    }
  }
  return {counts,units};
}

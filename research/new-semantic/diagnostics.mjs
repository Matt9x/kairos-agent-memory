// Post-registration diagnostics only. Reconstruct the observable counts behind the failures.
import assert from 'node:assert/strict';
import {resolve} from 'node:path';
import {DIR,EVIDENCE,read,digest,lock,key,ts,CACHE,inc} from './common.mjs';
import {checked} from '../new-probes/contract.mjs';

const obs=read(resolve(DIR,'observations.json')).results;
const blind=read(resolve(DIR,'blind.json')).units;
const plans=read(resolve(DIR,'plans.json')).plans;
const releases=read(resolve(EVIDENCE,'releases.json')).rows;
const summary=read(resolve(EVIDENCE,'summary.json'));
assert.equal(summary.observationsHash,digest(resolve(DIR,'observations.json')));
const stage=era=>new Map(read(resolve(DIR,era+'.json')).rows.map(row=>[row.slot,row]));
const byEra={old:stage('old'),next:stage('next')};

function inspect(u,era,before) {
  const file=byEra[era].get(u.slot).files.find(item=>item.path===u.path);
  const source=checked(resolve(CACHE,era,String(u.slot)),file);
  const tree=ts.createSourceFile(u.path,source,ts.ScriptTarget.Latest,true);
  assert.equal(tree.parseDiagnostics.length,0);
  const functions=tree.statements.filter(n=>ts.isFunctionDeclaration(n) && n.name && n.body);
  const line=n=>tree.getLineAndCharacterOfPosition(n.getStart(tree)).line+1;
  function target(location,old) {
    const matches=functions.filter(n=>old?n.name.text===old:line(n)===location);
    assert.equal(matches.length,1);
    return matches[0];
  }
  const caller=target(u.callerLine,before?.caller), helper=target(u.subjectLine,before?.helper);
  const wanted=u.expected.term, type=u.expected.type;
  assert.ok(['member','call','return'].includes(type));
  let count=0;
  // Iterate via getChildren, not the selection/label module's forEachChild traversal.
  function visit(node) {
    if(ts.isClassLike(node)||ts.isFunctionLike(node)||ts.isTypeNode(node))return;
    if(type==='member') {
      if(ts.isPropertyAccessExpression(node) && key(type,node.name.text)===wanted)count++;
      if(ts.isElementAccessExpression(node) && ts.isStringLiteral(node.argumentExpression) &&
         key(type,node.argumentExpression.text)===wanted)count++;
    }
    if(type==='call' && ts.isCallExpression(node) && !node.questionDotToken && ts.isIdentifier(node.expression) &&
       key(type,node.expression.text)===wanted)count++;
    if(type==='return' && ts.isReturnStatement(node) && node.expression) {
      const t=node.expression;
      const value=ts.isStringLiteral(t)?['string',t.text]:ts.isNumericLiteral(t)?
        ['number',Number(t.text)]:['constant',t.kind];
      if(key(type,value)===wanted)count++;
    }
    for(const child of node.getChildren(tree))visit(child);
  }
  visit(helper.body);
  return {caller:caller.name.text,helper:helper.name.text,callerText:caller.getText(tree),
          callerLine:line(caller),helperLine:line(helper),count};
}
const evidence=[],reasons={}, edges=new Set();
let directedDiff=0,compilerOnlyBlocks=0,directedOnlyBlocks=0;
const slots=new Map();
for(const [i,r] of obs.entries()) {
  const u=blind[i], plan=plans[i];
  assert.ok(u.id===r.id && plan.id===r.id);
  const a=r.allowed;
  if(!a || Object.keys(a).length!==6 || !['true','false'].includes(r.value))continue;
  if(r.kind==='lexical' && r.status==='retained') {
    if(!edges.has(u.edge)) {
      edges.add(u.edge);
      inc(reasons,plan.suggestions.builtin.reason??'suggested');
    }
    directedDiff+=Number(a.reference!==a.directed);
    if(r.value==='true') {
      compilerOnlyBlocks+=Number(!a.compiler && a.directed);
      directedOnlyBlocks+=Number(a.compiler && !a.directed);
    }
    if(!slots.has(u.slot))slots.set(u.slot,{file:0,compiler:0,directed:0,stale:0});
    const total=slots.get(u.slot);
    if(r.value==='true')for(const name of ['file','compiler','directed'])total[name]+=Number(!a[name]);
    else total.stale+=Number(a.symbol);
  }
  const leak=r.kind==='lexical' && r.value==='false' && a.symbol;
  const extra=r.kind==='neighbor' && r.value==='true' && a.symbol && !a.compiler;
  if(!leak && !extra)continue;
  const old=inspect(u,'old'),next=inspect(u,'next',old);
  assert.equal(old.count,u.expected.count);
  assert.equal(next.count!==old.count,leak);
  const callerTextEqual=old.callerText===next.callerText;
  assert.equal(callerTextEqual,r.callerUnchanged);
  if(leak)assert.ok(callerTextEqual);
  evidence.push({id:r.id,slot:r.slot,package:releases[r.slot].package,kind:leak?'stale':'neighbor-extra',
    oldCallerLine:old.callerLine,newCallerLine:next.callerLine,oldSubjectLine:old.helperLine,
    newSubjectLine:next.helperLine,type:u.expected.type,oldCount:old.count,newCount:next.count,
    callerTextEqual,compilerAdded:plan.suggestions.compiler.count});
}
const periods=summary.main.metrics;
const unpaired=summary.coverage.lexical.unpaired;
const missed=periods.stale.arms.symbol.errors;
const estimates={};
for(const arm of ['compiler','directed']) {
  const values=[...slots.values()].map(ex=>1-(periods.extra.arms[arm].errors-ex[arm])/
    (periods.extra.arms.file.errors-ex.file));
  estimates[arm]={leaveOneOwnerOut:[Math.min(...values),Math.max(...values)]};
}
// Feasible adverse scenario for nested anchors, separate from the preregistered loose outer bounds.
assert.ok(missed>0 && periods.stale.arms.directed.errors===0);
const minAdditionalSharedFailures=Math.floor(missed/.30-missed)+1;
const report={schema:'kairos/m6-helper-facts-diagnostics/1',preRegistered:false,
  summarySha256:digest(resolve(EVIDENCE,'summary.json')),cases:evidence,builtinReasons:reasons,
  directedDiff,compilerOnlyBlocks,directedOnlyBlocks,estimates,
  sharedFailureScenario:{omitted:unpaired,minAdditionalSharedFailures,
    adverseRelativeReduction:missed/(missed+unpaired)}};
console.log(JSON.stringify({...report,cases:evidence.length}));
lock(resolve(EVIDENCE,'diagnostics.json'),report);

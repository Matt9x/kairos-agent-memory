/** Static, generated stress inputs. No external examples or runtime behavior.
 * node matrices.mjs PATH/TO/V5/dist PATH/TO/V6/dist > matrices.json
 */
import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';
assert.equal(process.argv.length, 4);
assert.equal(ts.version, '5.9.3');
const readers = [];
for (const [i, arg] of process.argv.slice(2).entries()) {
  const { BUILTIN_JS_CALLABLE_BOUNDARY_VERSION: version, builtinSymbolExtractor } =
    await import(pathToFileURL(join(resolve(arg), 'code-provenance/symbolResolver.js')));
  assert.equal(version, 'kairos-js-callable-v' + (i + 5));
  readers.push(builtinSymbolExtractor);
}

const report = { typescript: ts.version, inputs: 'synthetic-parse-only', groups: {} };
function runGroup(name, expected) {
  const stats = {
    expected: expected ? 'preserve' : 'withdraw', generated: 0, parseable: 0, comparable: 0,
    v5Error: 0, v6Error: 0, addedErrors: 0, stableChecks: 0, v5MissingStable: 0, v6MissingStable: 0,
  };
  report.groups[name] = stats;
  return function compare(text, target, stable, check) {
    stats.generated++;
    const tree = ts.createSourceFile('x.ts', text, ts.ScriptTarget.Latest, true);
    if (tree.parseDiagnostics.length) return;
    stats.parseable++;
    if (!check(tree)) return;
    stats.comparable++;
    const [a, b] = readers.map(reader => reader.listSymbols('x.ts', text));
    stats.v5Error += a.includes(target) !== expected;
    stats.v6Error += b.includes(target) !== expected;
    stats.addedErrors += a.includes(target) === expected && b.includes(target) !== expected;
    if (stable) {
      stats.stableChecks++;
      stats.v5MissingStable += !a.includes(stable);
      stats.v6MissingStable += !b.includes(stable);
    }
  };
}

const suffixes=['','?','!: number',': number[]',':readonly Row[]',': T<X,Y>',': {value:number}',': {x:()=>void}',': () => number',': typeof source',': string | number',': Promise<number>',': Promise<{x: number}>',': T\n | A',': T\n& A', ': T\nextends F ? A : B', ': readonly\n string[]', '= ()=>3', ': (()=>number) = ()=>3',': {a:number} = {a:4}',': <X,Y=N>(x:X)=>Y'];
const modifiers=['','private ','public ','readonly ','static ','declare ','static readonly '];
const tails=['','\nstable(){return 7;}', '\n other = () => 5;\n stable(){return 7;}', ';\n stable(){return 7;}'];

for (const preserve of [false, true]) {
  const compare = runGroup(preserve ? 'separateField' : 'shadowingField', preserve);
  for (const pre of modifiers) for (const suf of suffixes) for (const end of tails) {
    const pair = preserve
      ? pre + 'spare' + suf + '\nquota(){return 3;}'
      : 'quota(){return 3;}\n' + pre + 'quota' + suf;
    compare('class A{' + pair + end + '\n}', 'A.quota', end ? 'A.stable' : undefined, tree => {
      const member = tree.statements[0]?.members?.[1];
      return member?.name?.text === 'quota' &&
        (preserve ? ts.isMethodDeclaration(member) : ts.isPropertyDeclaration(member));
    });
  }
}

const writers=['quota','quota: number','quota: () => number', '{quota}', '{prop:quota}', '{alias:{prop: quota}}','{[key()]: [quota]}', '[,quota]', '[...quota]', '[{a, b:quota}]', '{a: other=x, ...quota}', '{quota = fn<X,Y>()}', '{a=fn<X,Y>(),quota}', '{f = <A,B=string>(x:A)=>x,quota}', '{[idx]: quota = 2}', '{q: quota = (a,b)=>a+b}', '[, {x: [,quota]}]'];
const prefixes=['','spare, ', 'spare = 2, ', 'spare = <T,U=number>(a:T)=>a, ', '{x} = value, ', 'x, y, ', '[x] = value, y: number, ', 'x = a < b, ', 'x: Pair<A,B> = value, ', 'x = foo<X,Y,Z>(), ', 'x = () => {return a;}, '];
const assignments=['= ()=>5;', '= other;', '= a > (b);', '= other, spare2 = () => 3;', '= values;'];
const controls=['alias','spare2: typeof quota','spare2: () => typeof quota', '{quota: local}', '{prop: local = quota}', '{alias:{quota: local}}','{[quota()]: [local]}','[local = quota]', '[...other]', '[{a, quota:local}]', '{a: other=quota, ...local}', '{local = fn<X,quota>()}', '{a=fn<X,quota,Y>(),local}', '{f = <A,quota=string>(x:A)=>x,local}', '{[quota]: local = 2}', '{q: local = (a,quota)=>a+quota}', '[, {quota: [,local]}]'];

function bindingNames(node, names) {
  if (ts.isIdentifier(node)) names.push(node.text);
  else node.elements.forEach(x => { if (ts.isBindingElement(x)) bindingNames(x.name, names); });
}
for (const preserve of [false, true]) {
  const compare = runGroup(preserve ? 'otherNames' : 'variableRebinding', preserve);
  const forms = preserve ? controls : writers;
  for (const form of forms) for (const prefix of prefixes) for (const tail of assignments) {
    const source = 'var quota = () => 3;\nvar ' + prefix + form + ' ' + tail + '\nfunction beside(){return 7;}';
    compare(source, 'quota', 'beside', tree => {
      const body = tree.statements[1];
      if (!ts.isVariableStatement(body)) return false;
      const names = [];
      for (const d of body.declarationList.declarations) if (d.initializer) bindingNames(d.name, names);
      return names.includes('quota') !== preserve;
    });
  }
}
console.log(JSON.stringify(report, null, 2));

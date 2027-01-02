// Only generated fixtures. No third-party source is evaluated or imported.
import assert from 'node:assert/strict';
import {parse,runPure} from './old.mjs';
import {guarded,fixed,contrast} from './guard.mjs';
let checks=0;
function probe(src,args) {
  const tree=parse('exercise.ts',src);
  assert.ok(tree);
  const h=tree.fns.get('h');
  assert.ok(h);
  checks++;
  return {raw:runPure(h,Symbol(),args,tree.checker),value:guarded(h,tree.checker,args),info:()=>fixed(h,tree.checker)};
}
for(const body of ['return x.a;','return x["n"];','return x?.n;','return f(x);',
    'return h(x);','return () => x;','return y;','return 1/0;','return v; const v=x;',
    'let y=x; return y;','return Date.now();','return this;','return [x];',
    'return x.constructor;','return new Thing(x);','return x=1;']) {
  assert.equal(probe('function h(x){'+body+'}',[1]).value,null);
}
for(const body of ['{ return x; const x=2; }','{ const x=x; return x; }',
    'if (true) {return x; let x=3;}','if (true) {return x; var x=3;}']) {
  assert.equal(probe('function h(x){'+body+'}',[1]).value,null);
}
const shadow=probe('function h(x){ if(true){return x; const x=1;} }',[1]);
assert.ok(shadow.raw && !shadow.value);
const partial=probe('function h(x){if(x===0)return true;return x.n;}',[0]);
assert.ok(partial.value && !partial.info().closed);
const simple=probe('function h(x){const twice=x+x;return twice;}',[1]);
assert.ok(simple.value && simple.info().closed);
assert.ok(contrast(simple.info().safe));
const typed=probe('function h(x:number){return x;}',[1]);
assert.ok(typed.info().domainConflict>0 && typed.info().safe.every(t=>t.domain==='primitive-annotation'));
assert.equal(probe('function h(x=1){return x;}',[1]).value,null);
assert.equal(probe('function h(...x){return x;}',[1]).value,null);
console.log(JSON.stringify({syntheticChecks:checks,status:'ok'}));

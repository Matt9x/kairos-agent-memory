// Map only the two pinned, project-owned pilot modules, never the source data.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync,existsSync,realpathSync} from 'node:fs';
import {dirname,resolve,relative,sep} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {registerHooks} from 'node:module';
import {setPriority,constants} from 'node:os';
setPriority(0,constants.priority.PRIORITY_BELOW_NORMAL);
export const here=dirname(fileURLToPath(import.meta.url));
export const installed=existsSync(resolve(here,'../helper-pilot'));
export const pilot=resolve(here,installed?'../helper-pilot':'../new-helper-pilot');
export const study=resolve(here,installed?'../new-semantic':'../qualified/research/new-semantic');
export const sha=raw=>createHash('sha256').update(raw).digest('hex');
export function check(file,digest) {
  const data=readFileSync(file);
  assert.equal(sha(data),digest,'pinned input mismatch');
  return data;
}
export const seal=JSON.parse(check(resolve(here,'SEAL.json'),'c1460b7e8ca138e822ecd62d0b765e4ca91a5f83f27a5581571388ba3368e556'));
check(resolve(here,'freeze.mjs'),seal.freezer);
check(resolve(here,'PLAN.zh-CN.md'),seal.rules);
export const plan=JSON.parse(check(resolve(here,'PLAN.json'),seal.plan));
assert.equal(plan.rules,seal.rules);
for(const [file,hash] of Object.entries(plan.inputs))check(resolve(pilot,file),hash);
export const load=name=>import(pathToFileURL(resolve(pilot,name+'.mjs')));

export function mount(root) {
  const cache=realpathSync(root??resolve(here,'../new-semantic/cache'));
  const replacements=new Map();
  for(const name of ['old.mjs','verify.mjs']) {
    const file=resolve(pilot,name);
    const source=check(file,plan.inputs[name]).toString('utf8');
    // Only the location literals change. The disk bytes used in the original seals do not.
    assert.equal(source.split('../qualified/research/new-semantic').length,2);
    assert.equal(source.split('../new-semantic/cache/old').length,2);
    const fixed=source.replace('../qualified/research/new-semantic',()=>relative(pilot,study).split(sep).join('/'))
      .replace("'../new-semantic/cache/old'",()=>JSON.stringify(resolve(cache,'old')));
    replacements.set(pathToFileURL(file).href,fixed);
  }
  registerHooks({load(url,context,next) {
    return replacements.has(url)?{format:'module',shortCircuit:true,source:replacements.get(url)}:next(url,context);
  }});
  return cache;
}

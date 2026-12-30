import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {existsSync, readFileSync, writeFileSync, mkdirSync} from 'node:fs';
import {resolve, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';

export const HERE = fileURLToPath(new URL('.',import.meta.url));
export const ROOT = existsSync(resolve(HERE,'../../src/code-provenance'))?resolve(HERE,'../..'):resolve(HERE,'../hold');
export const CACHE = resolve(HERE,'cache');
export const RUN = resolve(CACHE,'runtime');
export const EVIDENCE = resolve(HERE,'evidence');
export const DIR = resolve(EVIDENCE,'holdout');
export const PREVIOUS = resolve(HERE,'../new-probes');
export const tsPath = createRequire(resolve(ROOT,'package.json')).resolve('typescript');
export const ts = createRequire(import.meta.url)(tsPath);
assert.equal(ts.version,'5.9.3');
export const hash = x=>createHash('sha256').update(x).digest('hex');
export const digest = p=>hash(readFileSync(p));
export const read = p=>JSON.parse(readFileSync(p,'utf8'));
export const design = read(resolve(HERE,'design.json'));
export const key = (...fields)=>hash(JSON.stringify([design.seed,...fields]));
export const rank = (a,b)=>a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : 0;
export const inc = (o,k,n=1)=>{o[k]=(o[k]??0)+n;};
export function save(p,buf) {
  mkdirSync(dirname(p),{recursive:true});
  if(existsSync(p))assert.equal(digest(p),hash(buf),'Frozen output drift: '+p.split(/[\\/]/).at(-1));
  else writeFileSync(p,buf,{flag:'wx'});
  return hash(buf);
}
export const lock = (p,data)=>save(p,JSON.stringify(data,null,2)+'\n');
export const directoryHashes = (dir,files)=>Object.fromEntries(files.map(p=>[p,digest(resolve(dir,p))]));
export const pins = {
  'design.json': 'dc6483a11b743e8120427a3500def97bc218cb3719e16905f700ca65a08e3fbe',
  'PROTOCOL.zh-CN.md': '3a4ea9f6da152020d6e31cab676bbc75851d3d1c13636ea8a51815c675197702',
};
assert.deepEqual(directoryHashes(HERE,Object.keys(pins)),pins);

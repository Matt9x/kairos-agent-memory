// Only adapt pinned project-owned runners in our ignored cache. The historical files stay read-only.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {existsSync,readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {resolve,dirname,relative} from 'node:path';
import {execFileSync} from 'node:child_process';
import {fileURLToPath,pathToFileURL} from 'node:url';
const here=dirname(fileURLToPath(import.meta.url));
const research=resolve(here,existsSync(resolve(here,'../../src/code-provenance'))?'..':'../qualified/research');
const v3='9557eb99c9753b10fe842ca6cc7aaa04e6657068',v4='43b9889ca924fe8dbd70baa8480767ddf69bc03f';
const onlyPrepare=process.argv.at(-1)==='--prepare-only';
if(onlyPrepare)process.argv.pop();
assert.ok(process.argv.length<=5);
const revision=process.argv[4]?.toLowerCase(),commit=revision??v4;
assert.match(commit,/^[a-f0-9]{40}$/);
const dest=revision?resolve(here,onlyPrepare?'cache':'runs',revision.slice(0,12)):here;
const out=resolve(dest,'cache');
const sha=data=>createHash('sha256').update(data).digest('hex');
const input=(file,digest)=>{
  const data=readFileSync(resolve(research,'new-v3audit',file));
  assert.equal(sha(data),digest,file);
  return data.toString('utf8');
};
const prior=JSON.parse(input('result.json','c46155e8a47fd04b8005d2d822224b42302127b1759363c31e06771b18b88af3'));
assert.equal(prior.commit,v3);
mkdirSync(out,{recursive:true});
const src=execFileSync('git',['--no-optional-locks','--no-replace-objects','-C',dirname(research),
  '-c','protocol.allow=never','show',commit+':src/code-provenance/symbolResolver.ts'],
  {windowsHide:true,env:{PATH:process.env.PATH,SystemRoot:process.env.SystemRoot,GIT_NO_LAZY_FETCH:'1',GIT_TERMINAL_PROMPT:'0'}});
const boundary=/BUILTIN_JS_CALLABLE_BOUNDARY_VERSION = '(kairos-js-callable-v[0-9]+)'/.exec(src.toString('utf8'))?.[1];
assert.ok(boundary);
if(!revision)assert.equal(boundary,'kairos-js-callable-v4');
else {
  const pin=resolve(dest,'revision.json'),value=JSON.stringify({commit,boundary,source:sha(src)})+'\n';
  if(existsSync(pin))assert.equal(readFileSync(pin,'utf8'),value);
  else writeFileSync(pin,value,{flag:'wx'});
}
function build(file,digest,edits) {
  let body=input(file,digest);
  for(const [from,to] of edits) {
    assert.equal(body.split(from).length,2,'unrecognized runner revision: '+file);
    body=body.replace(from,to);
  }
  const dest=resolve(out,file);
  if(existsSync(dest))assert.equal(sha(readFileSync(dest)),sha(body));
  else writeFileSync(dest,body,{flag:'wx'});
}
const version=['kairos-js-callable-v3',boundary];
build('run.mjs','dae687aa8354d4743d219b89b34282f5b0bb25af37535ad0293b820e62745cc0',[
  [v3,commit],version,
  ...(revision?[[ "const repo=resolve(existsSync(resolve(here,'../../src/code-provenance'))?resolve(here,'../..'):resolve(here,'../qualified'));",
    'const repo=resolve(here,'+JSON.stringify(relative(dest,dirname(research)).replaceAll('\\','/'))+');' ]]:[]),
  ['const here=dirname(fileURLToPath(import.meta.url));',"const here=resolve(dirname(fileURLToPath(import.meta.url)),'..');"],
  ["await import('./drops.mjs');",''],
]);
build('compare.mjs','aa898dcf78b74e9e6ecfc4a1ad3d602f2e3bd0ffba95183878dfd7c1da39fd8e',[
  version,['anchors:await anchors(o)',"anchorParent:'"+v3+"',anchors:await anchors({...o,old:'"+v3+"'})"],
]);
build('anchors.mjs','c5c415f7a868789d9f19ab3ac86b5059341d5415d51d5f4038306e9a432ae528',[
  ['12f9fdeb2e9eac1d74afe083b6bb804d1158ba5f700b36d1079f0414d946b5aa',prior.compiled],
  // Prior v3 had already withdrawn all 139 v2 defects. Reappearance blocks the run.
  ['assert.equal(found.size,known.size);',"assert.equal(known.size,139);assert.equal(found.size,0,'v2 defective anchor returned');"],
]);
if(onlyPrepare)console.log(JSON.stringify({preparedOnly:true,commit,boundary}));
else {
  const args=process.argv.slice();
  process.argv=process.argv.slice(0,4);
  try { await import(pathToFileURL(resolve(out,'run.mjs'))); }
  finally { process.argv=args; }
  const result=JSON.parse(readFileSync(resolve(dest,'result.json'),'utf8'));
  assert.equal(result.symbolResolver,sha(src));
  await import('./inspect.mjs');
}

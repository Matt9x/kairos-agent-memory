// Compile only the pinned local Kairos files. External samples never enter this module.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {ts,tsPath,ROOT,RUN,EVIDENCE,PREVIOUS,hash,save,lock,design} from './common.mjs';

const guide=process.argv[2]?resolve(process.argv[2]):ROOT;
const candidate=design.candidate;
assert.equal(candidate,'7c42fd3c2212ae55397fdfb1916e30d24aeed652');
const baseFiles=['src/core/memoryCore','src/core/lifecycle','src/core/provenance',
  ...['resolver','fileResolver','markdownResolver','sourceSuggestions','symbolResolver','sourceUri']
    .map(f=>'src/code-provenance/'+f),'examples/compiler-suggestions'];
const manifest={candidate,node:process.version,ts:ts.version,files:{}};
function put(name,buf) {
  manifest.files[name]=save(resolve(RUN,name),buf);
}
function baseline(file) {
  return execFileSync('git',['-C',ROOT,'show',candidate+':'+file],{
    maxBuffer:4<<20,windowsHide:true,env:{PATH:process.env.PATH,SystemRoot:process.env.SystemRoot,
      GIT_NO_LAZY_FETCH:'1',GIT_OPTIONAL_LOCKS:'0',GIT_CONFIG_NOSYSTEM:'1',
      GIT_CONFIG_GLOBAL:process.platform==='win32'?'NUL':'/dev/null'}});
}
function compile(text,file) {
  const result=ts.transpileModule(text,{fileName:file+'.ts',reportDiagnostics:true,
    compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,strict:true,
      sourceMap:true,newLine:ts.NewLineKind.LineFeed}});
  assert.equal(result.diagnostics.length,0);
  return result.outputText;
}
// A self-contained, ignored directory prevents a later main-tree change from changing the old arms.
put('package.json','{"private":true,"type":"module"}\n');
put('package-lock.json',baseline('package-lock.json'));
put('node_modules/typescript/package.json','{"main":"./lib/typescript.js","type":"commonjs"}\n');
put('node_modules/typescript/lib/typescript.js',readFileSync(tsPath));
for (const file of baseFiles) {
  const text=baseline(file+'.ts').toString('utf8');
  const js=compile(text,file);
  put(file+'.ts',text);
  put('dist-test/'+file+'.js',js);
  if(file.startsWith('src/'))put('guide/'+file+'.js',js);
}
for(const file of ['contract.mjs','gate.mjs','design.json']) {
  put('research/new-probes/'+file,readFileSync(resolve(PREVIOUS,file)));
}
for(const file of ['examples/compiler-suggestions','examples/review-guide']) {
  const text=readFileSync(resolve(guide,file+'.ts'),'utf8').replace(/\r\n?/g,'\n');
  assert.equal(hash(text),file.endsWith('review-guide')
    ?'090227491c72a23a10c02316c5a799a7056c011085e5626ce2185f0e6e890578'
    :'bcab920911281a5ba8fa8a5dadef7b79f0dd6d5f1a5651a06dc631a512972c6b');
  put('guide/'+file+'.ts',text);
  put('guide/'+file+'.js',compile(text,file));
}
const sum=lock(resolve(EVIDENCE,'engine.json'),manifest);
console.log(JSON.stringify({candidate,files:Object.keys(manifest.files).length,engine:sum}));

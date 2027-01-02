// Reuse the two locked replay programs in a private build area. No network or package execution.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {existsSync,mkdirSync,readFileSync,realpathSync,writeFileSync} from 'node:fs';
import {dirname,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {constants,setPriority} from 'node:os';
const here=dirname(fileURLToPath(import.meta.url));
const repo=resolve(existsSync(resolve(here,'../../src/code-provenance'))?resolve(here,'../..'):resolve(here,'../qualified'));
const research=resolve(repo,'research'),build=resolve(here,'cache');
const old='5b905eb9baba67490e1890f080deed2c50ea70cc',now='9557eb99c9753b10fe842ca6cc7aaa04e6657068';
const folders=['new-probes','new-semantic'];
const cache=folders.map((name,i)=>realpathSync(process.argv[i+2]??resolve(here,'..',name,'cache')));
assert.ok(process.argv.length<=4);
setPriority(0,constants.priority.PRIORITY_BELOW_NORMAL);
const hash=x=>createHash('sha256').update(x).digest('hex');
const read=p=>JSON.parse(readFileSync(p,'utf8'));
function pinned(name,expected) {
  const raw=readFileSync(resolve(research,name));
  assert.equal(hash(raw),expected,name);
  return raw.toString('utf8');
}
function save(file,body) {
  mkdirSync(dirname(file),{recursive:true});
  if(existsSync(file))assert.equal(hash(readFileSync(file)),hash(body),'existing file differs');
  else writeFileSync(file,body,{flag:'wx'});
}
function edit(s,from,to) {
  assert.equal(s.split(from).length,2,'unexpected runner version');
  return s.replace(from,to);
}
const one=resolve(build,'first'),two=resolve(build,'second');
let setup=pinned('new-regression/locked.mjs','90773ebde8a8727d6ee4259a10da4d38f962ed8163d158942fd972b3294a1833');
setup=edit(edit(setup,old,now),"resolve(here, '../new-probes')","resolve(repo, 'research/new-probes')");
save(resolve(one,'locked.mjs'),setup);
save(resolve(one,'decisions.mjs'),pinned('new-regression/decisions.mjs',
  'c3dc676f01488a83228b2f7b1626995ed3385411309ac0a6362e1a2c55a39180'));
let replay=pinned('new-integrated/replay.mjs','0f761fb9e34ec570f2080a64f0b1046ec9bc87e487207f51913901deef8f00c4');
replay=edit(edit(replay,old,now),'kairos-js-callable-v2','kairos-js-callable-v3');
replay=edit(replay,replay.split('\n').find(s=>s.startsWith('const ROOT=')),'const ROOT=resolve(process.env.LOCAL_KAIROS_ROOT);');
replay=edit(replay,"resolve(HERE,'../new-semantic'),PROBES=resolve(HERE,'../new-probes')",
  "resolve(ROOT,'research/new-semantic'),PROBES=resolve(ROOT,'research/new-probes')");
save(resolve(two,'replay.mjs'),replay);
const env={PATH:process.env.PATH,SystemRoot:process.env.SystemRoot,TEMP:process.env.TEMP,TMP:process.env.TMP,
  GIT_NO_LAZY_FETCH:'1',GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:process.platform==='win32'?'NUL':'/dev/null',
  LOCAL_KAIROS_ROOT:repo,UV_THREADPOOL_SIZE:'1'};
const prelude="import {setPriority,constants} from 'node:os'; setPriority(0,constants.priority.PRIORITY_BELOW_NORMAL);";
save(resolve(one,'runner.mjs'),prelude+"\nimport {decideAll} from './decisions.mjs'; await decideAll(process.argv[2],process.env.LOCAL_KAIROS_ROOT);\n");
save(resolve(two,'runner.mjs'),prelude+"\nawait import('./replay.mjs');\n");
for(const [dir,args] of [[one,[cache[0]]],[two,['--cache',cache[1]]]]) {
  execFileSync(process.execPath,['--v8-pool-size=1','--max-old-space-size=2048',resolve(dir,'runner.mjs'),...args],
    {env,stdio:'inherit',windowsHide:true,cwd:dir});
}
const options={repo,research,build,cache,one,two,now,old,env,pinned,save,hash,read,here};
const {check}=await import('./compare.mjs');
await check(options);
await import('./drops.mjs');

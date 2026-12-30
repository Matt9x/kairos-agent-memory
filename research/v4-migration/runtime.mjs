import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { sha } from './fixtures.mjs';

export const pins = {
  v3: { commit: '98b56d0e87862b4e9419807c070e80cecd4c0f82',
    resolverBlob: '671e026c142047ffa386e1df49fb4207c8c23d14',
    closure: '8e3dd6922f6fbd41c92c79500468f1238f23f56f56e9ea2015e258a0fb5ddde9' },
  v4: { commit: '43b9889ca924fe8dbd70baa8480767ddf69bc03f',
    resolverBlob: '317880b3bb7ac59fdaa7278cf04a09653b3fb83d',
    closure: '89fdfd8889d0ba963c391b97fd0b3e014886cde6e38632af978cfd48dbede0d8' },
};
const names = [
  'workspace/memoryService','workspace/trace','core/persistenceAdapter','core/memoryCore','core/lifecycle',
  'core/provenance','code-provenance/gitSync','code-provenance/sourceUri','code-provenance/markdownResolver',
  'code-provenance/fileResolver','code-provenance/symbolResolver','code-provenance/resolver',
  'code-provenance/sourceSuggestions','storage/sqliteStore','storage/tokenizer',
];
const resolver = 'code-provenance/symbolResolver';
export function git(cwd, ...args) {
  return execFileSync('git', ['--no-optional-locks','--no-replace-objects','-c','protocol.allow=never',...args], {
    cwd, encoding:'utf8', windowsHide:true, stdio:['ignore','pipe','pipe'],
  });
}

export function isolate(folder) {
  // Do not inherit worktree, index, automation hooks, signing, or credential settings.
  for (const name of Object.keys(process.env)) if (/^GIT_/i.test(name)) delete process.env[name];
  Object.assign(process.env, {
    GIT_NO_LAZY_FETCH:'1', GIT_TERMINAL_PROMPT:'0', GIT_CONFIG_NOSYSTEM:'1',
    GIT_CONFIG_GLOBAL:resolve(folder,'no-user-config'), GIT_CEILING_DIRECTORIES:folder,
    GIT_AUTHOR_NAME:'Synthetic test', GIT_COMMITTER_NAME:'Synthetic test',
    GIT_AUTHOR_EMAIL:'synthetic@example.invalid', GIT_COMMITTER_EMAIL:'synthetic@example.invalid',
    GIT_AUTHOR_DATE:'2026-12-01T00:00:00Z', GIT_COMMITTER_DATE:'2026-12-01T00:00:00Z',
  });
}

async function history(root) {
  const lib = resolve(root,'node_modules/typescript/lib/typescript.js');
  assert.equal(sha(readFileSync(lib)), '3ae902c92cc44dace175c0e69e13a4b0899f6983c6121d76b9ab8dd5795e7675');
  const {default:ts} = await import(pathToFileURL(lib));
  assert.equal(ts.version,'5.9.3');
  const outputs={v3:{},v4:{}};
  // The fourteen shared files were identical in both compiled releases.
  for (const name of names) {
    for (const version of name===resolver ? ['v4','v3'] : ['v4']) {
      const path='src/'+name+'.ts';
      const object=name===resolver ? pins[version].resolverBlob : pins.v4.commit+':'+path;
      const input=git(root,'cat-file','blob',object);
      const result=ts.transpileModule(input,{fileName:path,reportDiagnostics:true,
        compilerOptions:{ target:ts.ScriptTarget.ES2022, module:ts.ModuleKind.ESNext, sourceMap:true }});
      assert.equal(result.diagnostics.length,0);
      outputs[version][name+'.js']=Buffer.from(result.outputText);
    }
    if(name!==resolver)outputs.v3[name+'.js']=outputs.v4[name+'.js'];
  }
  return outputs;
}

function compiled(root) {
  return Object.fromEntries(names.map(name=>[name+'.js',readFileSync(resolve(root,'dist',name+'.js'))]));
}

export async function runtime(folder, first, second) {
  const builds = first==='--history' ? await history(second) : {v3:compiled(first), v4:compiled(second)};
  const engines={}, result={};
  for (const version of ['v3','v4']) {
    const files=builds[version];
    const hashes=Object.entries(files).map(([name,data])=>[name,sha(data)]).sort();
    const closure=sha(JSON.stringify(hashes));
    assert.equal(closure,pins[version].closure,'Wrong compiled release: '+version);
    const dir=resolve(folder,version);
    mkdirSync(dir);
    writeFileSync(resolve(dir,'package.json'),'{"type":"module","private":true}\n',{flag:'wx'});
    for (const [path,data] of Object.entries(files)) {
      const full=resolve(dir,path);
      mkdirSync(dirname(full),{recursive:true});
      writeFileSync(full,data,{flag:'wx'});
    }
    const load = name=>import(pathToFileURL(resolve(dir,name+'.js')));
    const policy=await load(resolver);
    assert.equal(policy.BUILTIN_JS_CALLABLE_BOUNDARY_VERSION,'kairos-js-callable-'+version);
    assert.equal(policy.BUILTIN_SYMBOL_NORMALIZATION_VERSION,'kairos-lexical-v2');
    engines[version]=(await load('workspace/memoryService')).WorkspaceMemoryService;
    result[version]={...pins[version],modules:hashes.length,boundary:policy.BUILTIN_JS_CALLABLE_BOUNDARY_VERSION,
      normalization:policy.BUILTIN_SYMBOL_NORMALIZATION_VERSION,resolverSha256:sha(files[resolver+'.js'])};
  }
  const differing = names.filter(name=>!builds.v3[name+'.js'].equals(builds.v4[name+'.js']));
  assert.deepEqual(differing,[resolver]);
  return { engines, result, differing };
}

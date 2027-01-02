// Classify only new withdrawals outside the 139 previously diagnosed old locations.
import assert from 'node:assert/strict';
import {resolve,dirname} from 'node:path';
import {existsSync,readFileSync,writeFileSync} from 'node:fs';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {setPriority,constants} from 'node:os';
setPriority(0,constants.priority.PRIORITY_BELOW_NORMAL);
const here=dirname(fileURLToPath(import.meta.url));
const research=resolve(here,existsSync(resolve(here,'../../src/code-provenance'))?'..':'../qualified/research');
const root=resolve(here,'cache/first/cache/build/after');
const load=p=>import(pathToFileURL(resolve(root,p)).href);
const {default:ts}=await load('../node_modules/typescript/lib/typescript.js');
const {builtinSymbolExtractor:api}=await load('dist-test/src/code-provenance/symbolResolver.v2.js');
const {checked,key}=await load('research/new-probes/contract.mjs');
const read=p=>JSON.parse(readFileSync(p,'utf8'));
const evidence=[];
for(const u of read(resolve(here,'result.json')).anchors.unexpected) {
  if(u.delta!=='dropped')continue;
  const first=u.prefix==='first',group=first?'new-probes':'new-semantic';
  const rows=read(resolve(research,group,'evidence/holdout',u.era+'.json')).rows;
  const row=rows.find(r=>r.slot===u.slot);
  const f=row.files.find(f=>f.sha256===u.source);
  const cache=process.argv[first?2:3]??resolve(here,'..',group,'cache');
  const text=checked(resolve(cache,u.era,String(u.slot)),f);
  const d=api.extractSymbols(f.path,text).find(x=>key('anchor',u.slot,'symbol:'+f.path+'#'+x.symbolPath)===u.id);
  const tree=ts.createSourceFile(f.path,text,ts.ScriptTarget.Latest,true);
  assert.equal(tree.parseDiagnostics.length,0);
  const matches=[];
  function walk(n) {
    if((ts.isGetAccessor(n)||ts.isSetAccessor(n)||ts.isVariableStatement(n)) && n.getStart(tree)===d.startIndex) {
      const name=n.name?.text??n.declarationList?.declarations[0].name.text;
      matches.push({type:ts.isGetAccessor(n)?'get':ts.isSetAccessor(n)?'set':'variable',
        overflow:d.endIndex-n.end,sameName:d.symbolPath.split('.').at(-1)===name});
    }
    ts.forEachChild(n,walk);
  }
  walk(tree);
  assert.equal(matches.length,1);
  evidence.push({id:u.id,era:u.era,...matches[0]});
}
const file=resolve(here,'drops.json'),data=JSON.stringify(evidence,null,2)+'\n';
if(existsSync(file))assert.equal(readFileSync(file,'utf8'),data);
else writeFileSync(file,data,{flag:'wx'});

// Independently inspect changed anchor coordinates, including declarations inside class expressions.
import assert from 'node:assert/strict';
import {resolve} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import ts from 'typescript';
import {checked,hashFile,json,key} from '../new-probes/contract.mjs';

const [before,after,first,second]=process.argv.slice(2);
assert.equal(process.argv.length,6,'V5_ROOT V6_ROOT A_CACHE B_CACHE');
const root=fileURLToPath(new URL('../',import.meta.url));
const source=json(resolve(root,'new-v4audit/runs/fd7e0dca7d2e/result.json'));
const v5=json(resolve(root,'new-v4audit/runs/3f07a9701457/result.json'));
async function load(dir,pin) {
  const f=resolve(dir,'dist-test/src/code-provenance/symbolResolver.js');
  assert.equal(hashFile(f),pin.compiled);
  return (await import(pathToFileURL(f))).builtinSymbolExtractor;
}
const prev=await load(before,v5),next=await load(after,source);
const seen=[];
for(const u of source.anchors.unexpected){
  const a=u.prefix==='first';
  const folder=a?'new-probes':'new-semantic',cache=resolve(a?first:second,u.era,''+u.slot);
  const index=json(resolve(root,folder,'evidence/holdout',u.era+'.json'));
  let hit;
  for(const f of index.rows.find(r=>r.slot===u.slot).files.filter(f=>f.sha256===u.source)){
    const text=checked(cache,f);
    const get=api=>api.extractSymbols(f.path,text).find(d=>key('anchor',u.slot,'symbol:'+f.path+'#'+d.symbolPath)===u.id);
    const old=get(prev),fresh=get(next);
    if(!old&&!fresh)continue;
    assert.equal(u.delta,old?'dropped':'added');
    assert.ok(!old||!fresh);
    const d=old??fresh;
    const tree=ts.createSourceFile(f.path,text,ts.ScriptTarget.Latest,true);
    assert.equal(tree.parseDiagnostics.length,0);
    const refs=[];
    function visit(n){
      if(n.getStart(tree)<=d.startIndex && n.end>d.startIndex && (ts.isVariableStatement(n)||ts.isFunctionDeclaration(n)||
          ts.isClassElement(n)||ts.isClassLike(n)||ts.isInterfaceDeclaration(n))) {
        const name=ts.isConstructorDeclaration(n)?'constructor':n.name?.text??n.declarationList?.declarations[0]?.name?.text;
        const owner=ts.isClassLike(n.parent)?n.parent.name?.text:undefined;
        refs.push({node:ts.SyntaxKind[n.kind],parent:ts.SyntaxKind[n.parent.kind],nameMatches:d.symbolPath===(owner?owner+'.':'')+name,
            startDelta:d.startIndex-n.getStart(tree),endDelta:d.endIndex-n.end,member:ts.isClassLike(n.parent),private:!!n.name&&ts.isPrivateIdentifier(n.name)});
      }
      ts.forEachChild(n,visit);
    }
    visit(tree);
    hit={id:u.id,era:u.era,delta:u.delta,kind:d.kind,refs:refs.slice(-1)};
    break;
  }
  assert.ok(hit);
  seen.push(hit);
}
console.log(JSON.stringify({typescript:ts.version,rows:seen},null,2));

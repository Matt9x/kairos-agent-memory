'use strict';
// Real packaged controller, stdio host, SQLite and isolated Python checks. Only VS Code UI is simulated.
const assert=require('node:assert/strict');
const test=require('node:test');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const Module=require('node:module');
const {execFileSync}=require('node:child_process');
const {setTimeout:delay}=require('node:timers/promises');
const python=execFileSync(process.env.KAIROS_TEST_PYTHON||(process.platform==='win32'?'python':'python3'),
  ['-I','-B','-S','-c','import sys;print(sys.executable)'],{encoding:'utf8',windowsHide:true}).trim();
const temp=fs.realpathSync.native(os.tmpdir());
const suite=fs.mkdtempSync(path.join(temp,'kairos-guarded-'));
test.after(()=>{
  if(path.dirname(suite)!==temp||fs.realpathSync.native(suite)!==suite)throw Error('Unsafe test directory');
  fs.rmSync(suite,{recursive:true,force:true,maxRetries:4});
});
const pack=process.env.KAIROS_GUARDED_PACKAGE?path.resolve(process.env.KAIROS_GUARDED_PACKAGE):path.join(suite,'package');
if(!process.env.KAIROS_GUARDED_PACKAGE)execFileSync(python,
  ['-I','-B','-S',path.join(__dirname,'package.py'),'--out',pack],{windowsHide:true});
const extensionPath=path.join(pack,'extension');
class Event {
  handlers=new Set();
  event=fn=>{this.handlers.add(fn);return {dispose:()=>this.handlers.delete(fn)};};
  fire=arg=>{for(const fn of this.handlers)fn(arg);};
  dispose=()=>this.handlers.clear();
}
const key='quota',sourceId='symbol:policy.py#quota';
const example='api(batch, limit=cap)';
const form={key,sourceId,example,mode:'binding',intent:'auto',guarded:true};
const source='def quota(data, limit, *, extra=2):\n    return data[:limit]\n';
const header='def adapt(api, batch, cap):\n    return ';
const variables=['batch','cap'];

async function fixture(t,{policy=source,template=header,selection=example}={}) {
  const home=fs.mkdtempSync(path.join(suite,'profile-')),folder=path.join(home,'workspace');
  fs.mkdirSync(folder);
  const file=path.join(folder,'adapter.py'),anchor=path.join(folder,'policy.py');
  fs.writeFileSync(file,template+selection+'\n');
  fs.writeFileSync(anchor,policy);
  const uri=fsPath=>({scheme:'file',fsPath,toString:()=>fsPath});
  const change=new Event(),noop=()=>({dispose(){}});
  const commands=new Map();
  let lens,extension;
  const win={onDidChangeActiveTextEditor:change.event,onDidChangeTextEditorSelection:noop,
    createStatusBarItem:()=>({hide(){},show(){},dispose(){}})};
  const workspace={isTrusted:true,workspaceFolders:[{uri:uri(folder)}],textDocuments:[],
    getConfiguration:()=>({inspect:()=>({globalValue:true})}),
    onDidChangeConfiguration:noop,onDidChangeWorkspaceFolders:noop,onDidChangeTextDocument:noop,
    onDidSaveTextDocument:noop,onDidCloseTextDocument:noop,createFileSystemWatcher:()=>({
      onDidCreate:noop,onDidChange:noop,onDidDelete:noop,dispose(){}})};
  const vscode={workspace,window:win,env:{},EventEmitter:Event,ExtensionMode:{Test:3},StatusBarAlignment:{Right:1},
    Range:class {},CodeLens:class {constructor(range,command){this.range=range;this.command=command;}},
    languages:{registerCodeLensProvider:(_,p)=>{lens=p;return noop();}},
    commands:{executeCommand:async()=>{},registerCommand:(name,fn)=>{commands.set(name,fn);return noop();}}};
  function editor(selected) {
    const text=fs.readFileSync(file,'utf8');
    const lines=text.split('\n'),column=lines[1].indexOf(selected);
    assert.ok(column>=0);
    const range={start:{line:1,character:column},end:{line:1,character:column+selected.length},
      isEmpty:false,isEqual(other){return other===this;}};
    const doc={uri:uri(file),fileName:file,languageId:'python',version:1,lineCount:lines.length,isDirty:false,isClosed:false,
      lineAt:i=>({text:lines[i]}),getText:r=>r===range?selected:text};
    const ed={document:doc,selection:range};
    win.activeTextEditor=ed;workspace.textDocuments=[doc];
    change.fire(ed);
    return ed;
  }
  async function start(mode) {
    const entry=path.join(extensionPath,'extension.cjs');
    const load=Module._load;
    try {
      delete require.cache[entry];
      Module._load=function(name,...args){return name==='vscode'?vscode:load.call(this,name,...args);};
      extension=require(entry);
    } finally {Module._load=load;}
    const ctx={extensionPath,storageUri:uri(path.join(home,'state')),extensionMode:mode,subscriptions:[]};
    const api=await extension.activate(ctx);
    const stop=()=>{extension.deactivate();for(const d of ctx.subscriptions)d.dispose();};
    return {api,stop};
  }
  const initial=await start(3);
  let active=initial;
  t.after(async()=>{active.stop();await delay(40);});
  await initial.api.test.configure(process.execPath,python);
  const ed=editor(selection);
  return {seed:initial.api.test,ed,anchor,file,workspace,win,commands,
    async restart(body=template+'...\n',selected='...') {
      active.stop();
      win.activeTextEditor=undefined;workspace.textDocuments=[];
      fs.writeFileSync(file,body);
      active=await start(1);
      const {api}=active;
      assert.equal(api.test,undefined);
      const seen=[];
      api.onDidDeliver(e=>seen.push(e.packet));
      const ed=editor(selected);
      return {api,seen,ed,lenses:()=>lens.provideCodeLenses(ed.document)};
    }};
}

test('guarded registration never publishes an old example before variables and the active selection are checked',async t=>{
  const f=await fixture(t);
  await f.seed.remember(form);
  const {api,seen,ed,lenses}=await f.restart();
  await delay(130);
  assert.equal(seen.length,0);
  assert.equal(lenses().length,0);
  assert.equal(await api.contextForActiveEditor(),undefined);
  assert.equal(await api.validateSelection(key,ed.selection),true);
  const p=await api.guardedContext(key,[...variables].reverse());
  assert.equal(p.status,'eligible');
  assert.equal(p.example,example);
  assert.equal(p.evidence,undefined);
  assert.ok(Object.isFrozen(p));
  assert.deepEqual(seen,[p]);
  assert.equal(seen[0],p);
  assert.equal(lenses()[0].command.command,'kairos.show');
  assert.deepEqual(await api.validateGuardedCall(p,example),{ok:true});
  assert.deepEqual(await api.validateGuardedCall(p,'api(limit=cap, data=batch)'),{ok:true});
  assert.deepEqual(await api.validateGuardedCall(p,'api(batch, cap)'),{ok:true});
  for(const code of ['api(cap,batch)','api(batch,cap,extra=cap)','api(batch,extra=cap)','api(batch,limit=foreign)']) {
    const result=await api.validateGuardedCall(p,code);
    assert.equal(result.ok,false);
    assert.equal(result.reason==='ROLE_CONFLICT',code==='api(cap,batch)');
  }
  assert.equal((await api.validateGuardedCall({...p},example)).reason,'CONTEXT_CHANGED');
  assert.equal(seen.length,1);
  assert.equal(fs.readFileSync(f.file,'utf8'),header+'...\n');
});

test('different locals, changed header, or deliberate adaptation produce only current evidence',async t=>{
  const f=await fixture(t);
  await f.seed.remember(form);
  const {api,seen,lenses}=await f.restart();
  const p=await api.guardedContext(key,['items','bound']);
  assert.equal(p.status,'current');
  assert.ok(p.evidence.signature.startsWith('api(data, limit'));
  assert.ok(!Object.hasOwn(p,'example'));
  assert.equal((await api.validateGuardedCall(p,'api(items, bound)')).ok,true);
  assert.equal((await api.validateGuardedCall(p,'api(items, foreign)')).ok,false);
  assert.ok(!JSON.stringify([seen,lenses(),await api.contextForActiveEditor()]).includes('batch'));
  const fresh=await f.restart(header.replace('adapt','another')+'...\n');
  const changed=await fresh.api.guardedContext(key,variables);
  assert.equal(changed.status,'current');
  assert.ok(!Object.hasOwn(changed,'example'));
  const other=await fixture(t);
  await other.seed.remember({...form,intent:'adapt'});
  const rest=await other.restart();
  assert.equal((await rest.api.guardedContext(key,variables)).status,'current');
});

test('a changed live declaration never contributes its old example or role constraints',async t=>{
  const f=await fixture(t);
  await f.seed.remember(form);
  fs.writeFileSync(f.anchor,source.replaceAll('limit','maximum'));
  const {api,seen}=await f.restart();
  const p=await api.guardedContext(key,variables);
  assert.equal(p.status,'changed');
  assert.ok(!Object.hasOwn(p,'example') && p.evidence.signature.includes('maximum'));
  assert.equal((await api.validateGuardedCall(p,'api(cap,batch)')).ok,true);
  assert.equal((await api.validateGuardedCall(p,example)).reason,'UNBINDABLE_CALL');
  assert.equal(seen.length,1);
});

test('after a rejected registration only a separate scoped current grant can survive restart',async t=>{
  const f=await fixture(t,{policy:source+source});
  await assert.rejects(f.seed.remember(form),/AMBIGUOUS_SYMBOL/);
  assert.equal(f.seed.isBound(),false);
  await assert.rejects(f.seed.authorizeCurrent({key,sourceId:'symbol:other.py#quota'}));
  assert.equal(await f.seed.authorizeCurrent({key,sourceId}),true);
  await assert.rejects(f.seed.authorizeCurrent({key,sourceId}));
  fs.writeFileSync(f.anchor,source);
  const {api,ed,seen}=await f.restart();
  assert.equal(await api.validateSelection(key,ed.selection),true);
  const p=await api.guardedContext(key,variables);
  assert.equal(p.status,'current');
  assert.ok(p.evidence.signature && !Object.hasOwn(p,'example'));
  assert.deepEqual(seen,[p]);
  assert.equal((await api.validateGuardedCall(p,'api(batch,cap)')).ok,true);
  assert.equal((await api.validateGuardedCall(p,'api(batch,miss=cap)')).ok,false);
});

test('no implicit fallback after rejection or retirement and no unguarded API conversion',async t=>{
  const f=await fixture(t,{policy:source+source});
  await assert.rejects(f.seed.remember(form),/AMBIGUOUS_SYMBOL/);
  fs.writeFileSync(f.anchor,source);
  const {api,seen}=await f.restart();
  assert.equal(await api.guardedContext(key,variables),undefined);
  assert.deepEqual(seen,[]);
  const retired=await fixture(t);
  await retired.seed.remember(form);
  await retired.seed.retire(key);
  await assert.rejects(retired.seed.authorizeCurrent({key,sourceId}));
  assert.equal(await (await retired.restart()).api.guardedContext(key,variables),undefined);
  const legacy=await fixture(t);
  await legacy.seed.remember({...form,guarded:false});
  const run=await legacy.restart();
  assert.equal(await run.api.guardedContext(key,variables),undefined);
  for(let i=0;i<200&&!run.seen.length;i++)await delay(25);
  assert.equal(run.seen[0]?.example,example);
  assert.equal((await run.api.contextForActiveEditor()).example,example);
});

test('stale capabilities do not survive selection, source, focus, identity or authorization changes',async t=>{
  const f=await fixture(t);
  await f.seed.remember(form);
  const {api,ed,lenses}=await f.restart();
  const start=()=>api.guardedContext(key,variables);
  const p=await start();
  assert.ok(p);
  const newer=await start();
  assert.equal((await api.validateGuardedCall(p,example)).ok,false);
  fs.writeFileSync(f.anchor,source+'# same signature, new content\n');
  assert.equal((await api.validateGuardedCall(newer,example)).ok,false);
  assert.equal(lenses().length,0);
  const current=await start();
  ed.document.isDirty=true;
  assert.equal((await api.validateGuardedCall(current,example)).ok,false);
  ed.document.isDirty=false;
  await f.commands.get('kairos.disable')();
  assert.equal(await start(),undefined);
  assert.equal((await api.validateGuardedCall(current,example)).ok,false);
});

test('an explicit change of intent never exposes prior values, even when the header and names agree',async t=>{
  const f=await fixture(t);
  await f.seed.remember(form);
  const {api,seen}=await f.restart();
  assert.equal(await api.guardedContext(key,variables,'other'),undefined);
  assert.equal(await api.guardedContext(key,['batch','batch']),undefined);
  assert.equal(await api.guardedContext('other',variables),undefined);
  const p=await api.guardedContext(key,variables,'adapt');
  assert.equal(p.status,'current');
  assert.ok(p.evidence && !Object.hasOwn(p,'example'));
  assert.equal((await api.validateGuardedCall(p,'api(cap,batch)')).ok,true);
  assert.deepEqual(seen,[p]);
});

test('a missing declaration, a non-expression placeholder or an unsaved source cannot issue a packet',async t=>{
  const f=await fixture(t);
  await f.seed.remember(form);
  const invalid=await f.restart(header+'"..."'+'\n');
  assert.equal(await invalid.api.guardedContext(key,variables),undefined);
  assert.equal(invalid.seen.length,0);
  const next=await f.restart();
  f.workspace.textDocuments.push({uri:{scheme:'file',fsPath:f.anchor},isDirty:true});
  assert.equal(await next.api.guardedContext(key,variables),undefined);
  f.workspace.textDocuments.pop();
  fs.writeFileSync(f.anchor,source+source);
  assert.equal(await next.api.guardedContext(key,variables),undefined);
  assert.equal(next.seen.length,0);
});

test('field checks reject swapped surplus positional roles and allow equivalent keyword order',async t=>{
  const f=await fixture(t,{policy:'def quota(head, /, *rest, opt=0):\n    pass\n',
    template:'def drive(api, first, second, third, final):\n    return ',selection:'api(first,second,third,opt=final)'});
  await f.seed.remember({...form,example:'api(first,second,third,opt=final)'});
  const {api}=await f.restart();
  const p=await api.guardedContext(key,['final','second','third','first']);
  assert.equal(p.status,'eligible');
  assert.equal((await api.validateGuardedCall(p,'api(first, third, second, opt=final)')).reason,'ROLE_CONFLICT');
  assert.equal((await api.validateGuardedCall(p,'api(first,second,third,opt=final)')).ok,true);
});

test('developer commands opt in explicitly and use the same active-context guard through approval',async t=>{
  const f=await fixture(t,{policy:'def quota(data, limit=2):\n    pass\n'});
  const answers=[key,sourceId,'Adapt the request','batch'];
  let preview=0,written,failed;
  f.win.showInputBox=async()=>answers.shift();
  f.win.showQuickPick=async options=>options.includes('map')?'map':options.at(-1);
  f.win.showInformationMessage=async(title,opts,yes)=>{preview++;return yes;};
  f.win.showErrorMessage=async message=>{failed=message;};
  assert.equal(typeof f.commands.get('kairos.rememberGuarded'),'function');
  await f.commands.get('kairos.rememberGuarded')();
  assert.equal(failed,undefined);
  const {ed,seen}=await f.restart('def adapt(api, batch):\n    return ...\n');
  ed.edit=async fn=>{fn({replace:(_,code)=>{written=code;}});return true;};
  await f.commands.get('kairos.draft')();
  assert.equal(failed,undefined);
  assert.equal(preview,1);
  assert.equal(written,'api(data=batch)');
  assert.equal(seen.length,1);
  assert.equal(seen[0].status,'current');
  assert.ok(!Object.hasOwn(seen[0],'example'));
  assert.ok(fs.readFileSync(f.file,'utf8').includes('return ...'));
});

test('the protected command never accepts a current-only grant without a separate confirmation',async t=>{
  for(const permit of [false,true]) {
    const f=await fixture(t,{policy:source+source});
    const answers=[key,sourceId];
    let asked=0;
    f.win.showInputBox=async()=>answers.shift();
    f.win.showWarningMessage=async(title,opts,yes)=>{asked++;return permit?yes:undefined;};
    f.win.showErrorMessage=async()=>{};
    assert.equal(typeof f.commands.get('kairos.rememberGuarded'),'function');
    await f.commands.get('kairos.rememberGuarded')();
    assert.equal(asked,1);
    fs.writeFileSync(f.anchor,source);
    const {api,seen}=await f.restart();
    const p=await api.guardedContext(key,variables);
    assert.equal(p?.status,permit?'current':undefined);
    assert.equal(seen.length,Number(permit));
  }
});

test('a guarded seed cannot enroll an expression other than the saved selection',async t=>{
  const f=await fixture(t);
  await assert.rejects(f.seed.remember({...form,example:'api(cap,batch)'}),/SELECT_ONE_CALL/);
  await assert.rejects(f.seed.authorizeCurrent({key,sourceId}));
  assert.equal(f.seed.isBound(),false);
});

test('a rejected enrollment grants nothing after the selection moves',async t=>{
  const f=await fixture(t,{policy:source+source});
  await assert.rejects(f.seed.remember(form),/AMBIGUOUS_SYMBOL/);
  f.ed.selection={...f.ed.selection};
  await assert.rejects(f.seed.authorizeCurrent({key,sourceId}),/CURRENT_NOT_AUTHORIZED/);
  assert.equal(f.seed.isBound(),false);
});

test('an omitted default change delivers its warning with current evidence, never an old mapping',async t=>{
  const f=await fixture(t);
  await f.seed.remember(form);
  fs.writeFileSync(f.anchor,source.replace('extra=2','extra=8'));
  const {api,seen}=await f.restart();
  const p=await api.guardedContext(key,variables);
  assert.equal(p.status,'current');
  assert.ok(p.flags.includes('defaults-changed'));
  assert.ok(!('example' in p) && !('revision' in p) && p.evidence.signature);
  assert.equal((await api.validateGuardedCall(p,'api(cap,batch)')).ok,true);
  assert.equal(seen.length,1);
});

test('a new invalid task cannot keep an older guard live, or inherit a stale disk buffer',async t=>{
  const f=await fixture(t);
  await f.seed.remember(form);
  const {api,ed,lenses}=await f.restart();
  const p=await api.guardedContext(key,variables);
  assert.equal(await api.guardedContext('other',variables),undefined);
  assert.equal((await api.validateGuardedCall(p,example)).reason,'CONTEXT_CHANGED');
  assert.equal(lenses().length,0);
  const second=await api.guardedContext(key,variables);
  f.win.activeTextEditor={...ed};
  assert.equal((await api.validateGuardedCall(second,example)).reason,'CONTEXT_CHANGED');
  f.win.activeTextEditor=ed;
  const last=await api.guardedContext(key,variables);
  fs.appendFileSync(f.file,'# different on disk\n');
  assert.equal((await api.validateGuardedCall(last,example)).reason,'CONTEXT_CHANGED');
  assert.equal(await api.guardedContext(key,variables),undefined);
});

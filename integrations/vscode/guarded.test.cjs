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

async function fixture(t,{policy=source,template=header,selection=example,peer}={}) {
  const home=peer?.home??fs.mkdtempSync(path.join(suite,'profile-')),folder=path.join(home,'workspace');
  if(!peer)fs.mkdirSync(folder);
  const file=path.join(folder,'adapter.py'),anchor=path.join(folder,'policy.py');
  if(!peer) {
    fs.writeFileSync(file,template+selection+'\n');
    fs.writeFileSync(anchor,policy);
  }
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
  function editor(selected,location=file) {
    const text=fs.readFileSync(location,'utf8');
    const lines=text.split('\n'),offset=text.lastIndexOf(selected);
    assert.ok(offset>=0);
    const line=text.slice(0,offset).split('\n').length-1,column=lines[line].lastIndexOf(selected);
    const range={start:{line,character:column},end:{line,character:column+selected.length},
      isEmpty:false,isEqual(other){return other===this;}};
    const doc={uri:uri(location),fileName:location,languageId:'python',version:1,lineCount:lines.length,isDirty:false,isClosed:false,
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
  if(!peer)await initial.api.test.configure(process.execPath,python);
  const ed=editor(selection);
  return {seed:initial.api.test,ed,anchor,file,workspace,win,commands,home,api:initial.api,
    registry:()=>fs.readFileSync(path.join(home,'state','registration-v1.json')),
    otherFile(){
      const target=path.join(folder,'second.py');
      fs.writeFileSync(target,header+example+'\n',{flag:'wx'});
      return editor(example,target);
    },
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
  const p=await api.guardedContext(key,[...variables].reverse(),'auto');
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
  const p=await api.guardedContext(key,['items','bound'],'auto');
  assert.equal(p.status,'current');
  assert.ok(p.evidence.signature.startsWith('api(data, limit'));
  assert.ok(!Object.hasOwn(p,'example'));
  assert.equal((await api.validateGuardedCall(p,'api(items, bound)')).ok,true);
  assert.equal((await api.validateGuardedCall(p,'api(items, foreign)')).ok,false);
  assert.ok(!JSON.stringify([seen,lenses(),await api.contextForActiveEditor()]).includes('batch'));
  const fresh=await f.restart(header.replace('adapt','another')+'...\n');
  const changed=await fresh.api.guardedContext(key,variables,'auto');
  assert.equal(changed.status,'current');
  assert.ok(!Object.hasOwn(changed,'example'));
  const other=await fixture(t);
  await other.seed.remember({...form,intent:'adapt'});
  const rest=await other.restart();
  assert.equal((await rest.api.guardedContext(key,variables,'auto')).status,'current');
});

test('a changed live declaration never contributes its old example or role constraints',async t=>{
  const f=await fixture(t);
  await f.seed.remember(form);
  fs.writeFileSync(f.anchor,source.replaceAll('limit','maximum'));
  const {api,seen}=await f.restart();
  const p=await api.guardedContext(key,variables,'auto');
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
  const p=await api.guardedContext(key,variables,'auto');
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
  assert.equal(await api.guardedContext(key,variables,'auto'),undefined);
  assert.deepEqual(seen,[]);
  const retired=await fixture(t);
  await retired.seed.remember(form);
  await retired.seed.retire(key);
  await assert.rejects(retired.seed.authorizeCurrent({key,sourceId}));
  assert.equal(await (await retired.restart()).api.guardedContext(key,variables,'auto'),undefined);
  const legacy=await fixture(t);
  await legacy.seed.remember({...form,guarded:false});
  const run=await legacy.restart();
  assert.equal(await run.api.guardedContext(key,variables,'auto'),undefined);
  for(let i=0;i<200&&!run.seen.length;i++)await delay(25);
  assert.equal(run.seen[0]?.example,example);
  assert.equal((await run.api.contextForActiveEditor()).example,example);
});

test('stale capabilities do not survive selection, source, focus, identity or authorization changes',async t=>{
  const f=await fixture(t);
  await f.seed.remember(form);
  const {api,ed,lenses}=await f.restart();
  const start=()=>api.guardedContext(key,variables,'auto');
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
  assert.equal(await api.guardedContext(key,['batch','batch'],'auto'),undefined);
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
  assert.equal(await invalid.api.guardedContext(key,variables,'auto'),undefined);
  assert.equal(invalid.seen.length,0);
  const next=await f.restart();
  f.workspace.textDocuments.push({uri:{scheme:'file',fsPath:f.anchor},isDirty:true});
  assert.equal(await next.api.guardedContext(key,variables,'auto'),undefined);
  f.workspace.textDocuments.pop();
  fs.writeFileSync(f.anchor,source+source);
  assert.equal(await next.api.guardedContext(key,variables,'auto'),undefined);
  assert.equal(next.seen.length,0);
});

test('field checks reject swapped surplus positional roles and allow equivalent keyword order',async t=>{
  const f=await fixture(t,{policy:'def quota(head, /, *rest, opt=0):\n    pass\n',
    template:'def drive(api, first, second, third, final):\n    return ',selection:'api(first,second,third,opt=final)'});
  await f.seed.remember({...form,example:'api(first,second,third,opt=final)'});
  const {api}=await f.restart();
  const p=await api.guardedContext(key,['final','second','third','first'],'auto');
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
    const p=await api.guardedContext(key,variables,'auto');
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
  const p=await api.guardedContext(key,variables,'auto');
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
  const p=await api.guardedContext(key,variables,'auto');
  assert.equal(await api.guardedContext('other',variables),undefined);
  assert.equal((await api.validateGuardedCall(p,example)).reason,'CONTEXT_CHANGED');
  assert.equal(lenses().length,0);
  const second=await api.guardedContext(key,variables,'auto');
  f.win.activeTextEditor={...ed};
  assert.equal((await api.validateGuardedCall(second,example)).reason,'CONTEXT_CHANGED');
  f.win.activeTextEditor=ed;
  const last=await api.guardedContext(key,variables,'auto');
  fs.appendFileSync(f.file,'# different on disk\n');
  assert.equal((await api.validateGuardedCall(last,example)).reason,'CONTEXT_CHANGED');
  assert.equal(await api.guardedContext(key,variables,'auto'),undefined);
});

test('the selected owner, not a nearby marker def, governs an annotated function',async t=>{
  const first='def marker(): pass\ndef adapt(api, batch, cap) -> int:\n    return ';
  const f=await fixture(t,{template:first});
  await f.seed.remember(form);
  const next='def marker(): pass\ndef other(api, cap, batch) -> int:\n    return ...\n';
  const {api,seen,lenses}=await f.restart(next);
  const p=await api.guardedContext(key,variables,'auto');
  assert.equal(p?.status,'current');
  assert.ok(p.evidence.signature && !Object.hasOwn(p,'example'));
  assert.ok(!JSON.stringify([seen,lenses()]).includes(example));
  assert.equal((await api.validateGuardedCall(p,'api(cap,batch)')).ok,true);
});

for(const [label,template] of [
  ['parameter annotation','def adapt(api, batch: int, cap):\n    return '],
  ['nested function','def adapt(api, batch, cap):\n    def hidden() -> int:\n        return '],
  ['duplicate function','def adapt(api, batch, cap): pass\ndef adapt(api, batch, cap) -> int:\n    return '],
  ['fake header in a string','"""\ndef marker(): pass\n"""\ndef adapt(api, batch, cap) -> int:\n    return '],
  ['method in a class','class Holder:\n    def adapt(api, batch, cap):\n        return '],
  ['decorated function','@typed\ndef adapt(api, batch, cap):\n    return '],
  ['multiple declarations','def one(): pass\n'+header],
  ['oversized consumer','#\n'.repeat(118)+header],
])test('ambiguous owner falls back to current evidence for '+label,async t=>{
  const f=await fixture(t,{template});
  await f.seed.remember(form);
  const {api}=await f.restart();
  const p=await api.guardedContext(key,variables,'auto');
  assert.equal(p?.status,'current');
  assert.ok(p.evidence.signature && !Object.hasOwn(p,'example'));
});

test('one simple top-level owner is supported through the line limit and rechecked on receipt',async t=>{
  const first='#\n'.repeat(117)+header;
  const f=await fixture(t,{template:first});
  await f.seed.remember(form);
  const {api}=await f.restart();
  assert.equal((await api.guardedContext(key,variables,'auto')).status,'eligible');
  const changed=await f.restart(first.replace('batch, cap','cap, batch')+'...\n');
  assert.equal((await changed.api.guardedContext(key,variables,'auto')).status,'current');
});

for(const action of ['retire','disable'])test('another instance can revoke a current-only grant by '+action,async t=>{
  const a=await fixture(t,{policy:source+source});
  await assert.rejects(a.seed.remember(form),/AMBIGUOUS_SYMBOL/);
  await a.seed.authorizeCurrent({key,sourceId});
  fs.writeFileSync(a.anchor,source);
  const {api,seen,lenses}=await a.restart();
  const p=await api.guardedContext(key,variables,'auto');
  assert.equal(p.status,'current');
  const b=await fixture(t,{peer:a,selection:'...'});
  if(action==='disable')await b.seed.disable();
  else await b.seed.retire(key);
  assert.equal((await api.validateGuardedCall(p,example)).ok,false);
  assert.equal(await api.contextForActiveEditor(),undefined);
  assert.equal(await api.guardedContext(key,variables,'auto'),undefined);
  assert.equal(await api.validateCall(key,example),false);
  assert.equal(lenses().length,0);
  assert.equal(seen.length,1);
});

test('re-enrolling a key and source on another consumer cannot revive an old handle',async t=>{
  const a=await fixture(t);
  await a.seed.remember(form);
  const {api,seen}=await a.restart();
  const p=await api.guardedContext(key,variables,'auto');
  assert.equal(p.status,'eligible');
  const b=await fixture(t,{peer:a,selection:'...'});
  await b.seed.retire(key);
  b.otherFile();
  await b.seed.remember(form);
  assert.equal((await b.api.guardedContext(key,variables,'auto')).status,'eligible');
  assert.equal((await api.validateGuardedCall(p,example)).ok,false);
  assert.equal(await api.guardedContext(key,variables,'auto'),undefined);
  assert.equal(seen.length,1);
});

test('a stale controller may neither delete a re-enrolled claim nor overwrite its registration',async t=>{
  const a=await fixture(t);
  await a.seed.remember(form);
  const b=await fixture(t,{peer:a});
  await b.seed.retire(key);
  b.otherFile();
  await b.seed.remember(form);
  const before=b.registry();
  await assert.rejects(a.seed.retire(key));
  await assert.rejects(a.seed.disable());
  await assert.rejects(a.seed.configure(process.execPath,python));
  assert.ok(b.registry().equals(before));
  assert.equal((await b.api.guardedContext(key,variables,'auto')).status,'eligible');
});

test('a disable-enable cycle leaves old contexts revoked even with identical bindings',async t=>{
  const a=await fixture(t);
  await a.seed.remember(form);
  const {api}=await a.restart();
  const p=await api.guardedContext(key,variables,'auto');
  const b=await fixture(t,{peer:a,selection:'...'});
  await b.seed.disable();
  await b.seed.configure(process.execPath,python);
  assert.equal((await api.validateGuardedCall(p,example)).ok,false);
  const fresh=await b.restart();
  assert.equal((await fresh.api.guardedContext(key,variables,'auto')).status,'eligible');
});

test('a residual writer lock blocks mutations without impersonating its owner or cancelling unchanged reads',async t=>{
  const f=await fixture(t);
  await f.seed.remember(form);
  const lock=path.join(f.home,'state','registration-v1.lock');
  const before=f.registry();
  fs.writeFileSync(lock,'fixture-lock',{flag:'wx'});
  assert.equal((await f.api.guardedContext(key,variables,'auto')).status,'eligible');
  await assert.rejects(f.seed.retire(key),/REGISTRATION_BUSY/);
  assert.equal(fs.readFileSync(lock,'utf8'),'fixture-lock');
  assert.ok(f.registry().equals(before));
  // Test owner deliberately releases only the synthetic lock it created.
  fs.unlinkSync(lock);
  await f.seed.retire(key);
  assert.equal(f.seed.isBound(),false);
});

test('a prior guarded header lacks selection ownership, and reading it must never upgrade it',async t=>{
  const f=await fixture(t);
  await f.seed.remember(form);
  const data=JSON.parse(f.registry());
  delete data.revision;
  delete data.files[0].owner;
  data.files[0].header=require('node:crypto').createHash('sha256').update(header.split('\n')[0]).digest('hex');
  const legacy=JSON.stringify(data);
  fs.writeFileSync(path.join(f.home,'state','registration-v1.json'),legacy);
  const {api,seen}=await f.restart();
  const p=await api.guardedContext(key,variables,'auto');
  assert.equal(p?.status,'current');
  assert.ok(!JSON.stringify(seen).includes(example));
  assert.equal(f.registry().toString(),legacy);
});

test('overlapping registrations from independently loaded instances have just one writer',async t=>{
  const a=await fixture(t), b=await fixture(t,{peer:a});
  b.otherFile();
  const pair=await Promise.allSettled([a.seed.remember(form),b.seed.remember({...form,key:'second'})]);
  assert.equal(pair.filter(r=>r.status==='fulfilled').length,1);
  const stored=JSON.parse(a.registry());
  assert.equal(stored.files.length,1);
  assert.ok(!stored.files[0].pending);
  assert.ok([a,b][pair.findIndex(r=>r.status==='fulfilled')].seed.isBound());
});

test('a peer disable during selection or pre-apply inspection vetoes the result',async t=>{
  for(const attempt of ['delivery','validation']) {
    const a=await fixture(t);
    await a.seed.remember(form);
    const {api,seen}=await a.restart();
    const b=await fixture(t,{peer:a,selection:'...'});
    const p=attempt==='validation'?await api.guardedContext(key,variables,'auto'):null;
    const pending=p?api.validateGuardedCall(p,example):api.guardedContext(key,variables,'auto');
    await b.seed.disable();
    if(p)assert.equal((await pending).ok,false);
    else assert.equal(await pending,undefined);
    assert.equal(seen.length,p?1:0);
    assert.equal(await api.guardedContext(key,variables,'auto'),undefined);
  }
});

test('a corrupt registration is never replaced with a fresh empty grant',async t=>{
  const a=await fixture(t);
  await a.seed.remember(form);
  fs.writeFileSync(path.join(a.home,'state','registration-v1.json'),'{');
  const b=await fixture(t,{peer:a});
  await assert.rejects(b.seed.configure(process.execPath,python),/REGISTRATION_CHANGED/);
  assert.equal(a.registry().toString(),'{');
  assert.equal(await a.api.guardedContext(key,variables,'auto'),undefined);
});

test('an interrupted mutation cannot write through or clean up a different writer lease',async()=>{
  const {Registration}=require(path.join(extensionPath,'registration.cjs'));
  const dir=fs.mkdtempSync(path.join(suite,'state-'));
  const store=new Registration(dir);
  const lock=path.join(dir,'registration-v1.lock');
  await assert.rejects(store.change(async()=>{
    // Simulate a managed replacement of the lock while a writer is in flight.
    fs.writeFileSync(lock,'other-writer');
    store.write({enabled:true});
  }),/REGISTRATION_CHANGED/);
  assert.equal(fs.readFileSync(lock,'utf8'),'other-writer');
  assert.ok(!fs.existsSync(path.join(dir,'registration-v1.json')));
  await assert.rejects(store.change(()=>{}),/REGISTRATION_BUSY/);
});

test('a peer registration also withdraws existing ordinary and pending grants',async t=>{
  const a=await fixture(t);
  await a.seed.remember({...form,guarded:false});
  const {api,seen,lenses}=await a.restart();
  for(let i=0;i<200&&!seen.length;i++)await delay(25);
  assert.equal(seen[0]?.example,example);
  const b=await fixture(t,{peer:a,selection:'...'});
  await b.seed.disable();
  assert.equal(await api.contextForActiveEditor(),undefined);
  assert.equal(lenses().length,0);
  const rejected=await fixture(t,{policy:source+source});
  await assert.rejects(rejected.seed.remember(form),/AMBIGUOUS_SYMBOL/);
  const revoker=await fixture(t,{peer:rejected});
  await revoker.seed.disable();
  await assert.rejects(rejected.seed.authorizeCurrent({key,sourceId}));
  assert.equal(rejected.seed.isBound(),false);
});

test('choosing repeat cannot override a changed owner or a protected registration for another root',async t=>{
  const f=await fixture(t);
  await f.seed.remember(form);
  const prior=f.registry();
  const elsewhere=path.join(f.home,'different-root');
  fs.mkdirSync(elsewhere);
  const uri=f.workspace.workspaceFolders[0].uri;
  f.workspace.workspaceFolders[0].uri={scheme:'file',fsPath:elsewhere};
  await assert.rejects(f.seed.configure(process.execPath,python),/REGISTRATION_CHANGED/);
  assert.ok(prior.equals(f.registry()));
  f.workspace.workspaceFolders[0].uri=uri;
  const {api}=await f.restart(header.replace('batch, cap','cap, batch')+'...\n');
  assert.equal((await api.guardedContext(key,variables,'repeat')).status,'current');
});

test('omission means current only, while explicit auto and repeat check continuity and roles',async t=>{
  const f=await fixture(t);
  await f.seed.remember(form);
  const {api,seen,lenses}=await f.restart();
  const reversed='api(cap,batch)';
  for(const intent of ['auto','repeat']) {
    const contextual=await api.guardedContext(key,variables,intent);
    assert.equal(contextual?.example,example);
    assert.equal((await api.validateGuardedCall(contextual,reversed)).reason,'ROLE_CONFLICT');
    const current=await api.guardedContext(key,variables);
    assert.equal(current?.status,'current');
    assert.ok(current.evidence.signature && !Object.hasOwn(current,'example'));
    assert.ok(!JSON.stringify([seen.at(-1),lenses()]).includes(example));
    assert.equal((await api.validateGuardedCall(current,reversed)).ok,true);
    assert.equal((await api.validateGuardedCall(contextual,example)).ok,false);
    const adapt=await api.guardedContext(key,variables,'adapt');
    assert.deepEqual(current,adapt);
  }
});

for (const guarded of [false,true]) test('recheck consumer disk text after approval, guarded='+guarded, async t=>{
  const f=await fixture(t,{policy:'def quota(data, limit=2):\n    pass\n'});
  f.workspace.getConfiguration=()=>({inspect:k=>k==='automaticDelivery'?{globalValue:false}:undefined});
  const answers=[key,sourceId,'Adapt the request','batch'];
  let previews=0,attempts=0,failed;
  f.win.showInputBox=async()=>answers.shift();
  f.win.showQuickPick=async options=>options.includes('map')?'map':options.at(-1);
  f.win.showInformationMessage=async(title,opts,yes)=>{
    previews++;
    // An external writer changes bytes in place before the editor receives a watcher event.
    fs.writeFileSync(f.file,'def adapt(api, batch):\n    return api(batch)\n');
    return yes;
  };
  f.win.showErrorMessage=async message=>{failed=message;};
  await f.commands.get(guarded?'kairos.rememberGuarded':'kairos.remember')();
  assert.equal(failed,undefined);
  const {ed,seen}=await f.restart('def adapt(api, batch):\n    return ...\n');
  ed.edit=async()=>{attempts++;return true;};
  await f.commands.get('kairos.draft')();
  assert.equal(seen.length,0);
  assert.equal(previews,1);
  assert.equal(failed,'Kairos: CONTEXT_CHANGED');
  assert.equal(attempts,0,'do not edit the stale consumer buffer');
});

test('ordinary on-demand checks withhold a stale consumer before sending model input',async t=>{
  const f=await fixture(t);
  f.workspace.getConfiguration=()=>({inspect:k=>k==='automaticDelivery'?{globalValue:false}:undefined});
  await f.seed.remember({...form,guarded:false});
  const {ed,api,seen}=await f.restart();
  assert.equal((await api.contextForActiveEditor()).example,example);
  const answers=['Write the adapter','batch, cap'];
  f.win.showInputBox=async()=>answers.shift();
  f.win.showQuickPick=async options=>options.includes('call')?'call':options[0];
  f.win.showInformationMessage=async(_,opts,yes)=>yes;
  let failed;
  f.win.showErrorMessage=async message=>{failed=message;};
  const requests=[];
  const {EventEmitter}=require('node:events');
  t.mock.method(require('node:http'),'request',(options,reply)=>{
    const req=new EventEmitter();
    req.destroy=()=>{};
    req.end=()=>{
      requests.push(options.path);
      // No watcher event. Keep both the inode and file size unchanged.
      fs.writeFileSync(f.file,ed.document.getText().replace('batch','other'));
      const response=Object.assign(new EventEmitter(),{statusCode:200,headers:{}});
      reply(response);
      response.emit('data',Buffer.from(JSON.stringify({models:[{name:'qwen2.5-coder:7b',
        digest:'dae161e27b0e90dd1856c8bb3209201fd6736d8eb66298e75ed87571486f4364'}]})));
      response.emit('end');
    };
    return req;
  });
  await f.commands.get('kairos.draft')();
  assert.deepEqual(requests,['/api/tags']);
  assert.equal(failed,'Kairos: CONTEXT_CHANGED');
  assert.equal(await api.contextForActiveEditor(),undefined);
  assert.equal(await api.validateSelection(key,ed.selection),false);
  assert.equal(await api.validateCall(key,example),false);
  fs.writeFileSync(f.file,ed.document.getText());
  assert.equal((await api.contextForActiveEditor()).example,example);
  assert.equal(seen.length,0);
});

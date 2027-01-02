'use strict';
// Extension-host test harness only. No code or tests from the source fixtures run here.
const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const {performance} = require('node:perf_hooks');
const diagnostics = require('node:diagnostics_channel');
const vscode = require('vscode');
const {window:win,workspace:ws,commands} = vscode;

const hash = data=>createHash('sha256').update(data).digest('hex');
const elapsed = t=>Number((performance.now()-t).toFixed(3));
const wait = t=>new Promise(resolve=>setTimeout(resolve,t));
const read = file=>JSON.parse(fs.readFileSync(file,'utf8'));
function write(file,data) {
  const temp=file+'.pending';
  assert.ok(!fs.existsSync(file),'refusing an existing receipt');
  fs.writeFileSync(temp,JSON.stringify(data)+'\n',{flag:'wx'});
  fs.renameSync(temp,file);
}
function identity(file) {
  const s=fs.lstatSync(file,{bigint:true});
  assert.ok(s.isFile() && !s.isSymbolicLink() && s.nlink===1n,'unsafe fixture file');
  return [s.dev,s.ino].join('/');
}
async function bridge(home,observation) {
  const file=path.join(home,observation.phase,observation.id);
  const response=file+'.response.json';
  assert.ok(!fs.existsSync(response));
  write(file+'.request.json',observation);
  const end=performance.now()+7200000;
  while(!fs.existsSync(response) && performance.now()<end)await wait(20);
  assert.ok(fs.existsSync(response),'editor bridge timeout');
  const result=read(response);
  assert.ok(!result.error && result.id===observation.id,'callback declined or failed');
  assert.ok(Object.hasOwn(result,'code'));
  return result.code;
}

async function codeLens(doc,expect) {
  for (let i=0;i<(expect?60:1);i++) {
    const items=await commands.executeCommand('vscode.executeCodeLensProvider',doc.uri,10);
    const found=items?.find(l=>l.command?.command==='kairos.show');
    if(found) {
      assert.ok(found.command.title.startsWith('Kairos'));
      return true;
    }
    if(expect)await wait(40);
  }
  return false;
}

function simpleCall(code,variables) {
  assert.ok(typeof code==='string' && code.length<=2048 && !/[\r\n]/.test(code));
  const match=/^api[ \t]*\(([A-Za-z0-9_,= \t]*)\)$/.exec(code);
  assert.ok(match,'invalid call alphabet');
  const args=match[1].trim().split(',');
  if(args.at(-1).trim()==='')args.pop();
  const used=new Set(),keywords=new Set();
  for(const arg of args) {
    const item=/^(?:([a-zA-Z_]\w*)[ \t]*=[ \t]*)?([a-zA-Z_]\w*)$/.exec(arg.trim());
    assert.ok(item && variables.includes(item[2]) && !used.has(item[2]),'invalid variable');
    if(item[1]) {
      assert.ok(!keywords.has(item[1]),'duplicate keyword');
      keywords.add(item[1]);
    } else assert.equal(keywords.size,0,'positional argument after keyword');
    used.add(item[2]);
  }
}

async function run() {
  assert.ok(ws.isTrusted && !vscode.env.remoteName && ws.workspaceFolders.length===1);
  const root=ws.workspaceFolders[0].uri.fsPath, home=path.dirname(root);
  assert.equal(path.basename(root),'fixture');
  const phase=fs.existsSync(path.join(home,'receive.json'))?'receive':'seed';
  const receive=phase==='receive';
  const control=read(path.join(home,phase+'.json'));
  assert.equal(control.phase,phase);
  const {candidate}=control;
  assert.ok(candidate && control.guarded);
  const extension=vscode.extensions.getExtension('kairos-local.kairos-call-memory');
  assert.equal(extension.packageJSON.version,'0.2.4');
  if(receive) {
    assert.equal(path.relative(path.join(home,'extensions'),path.dirname(extension.extensionPath)),'');
  }
  const hostEntry=path.join(extension.extensionPath,'runtime','dist','host','bin.js');
  const sidecars=new Set();
  // Observe only this installed extension's helper, without changing the VSIX or spawning a probe.
  function spawned({process:child}) {
    child.once('spawn',()=>{
      const a=child.spawnargs;
      if(a?.[2] && path.relative(hostEntry,a[2])==='' && a[3]==='--repo' &&
         a[4] && path.relative(root,a[4])==='')sidecars.add(child.pid);
    });
  }
  diagnostics.subscribe('child_process',spawned);
  const activated=performance.now();
  const api=await extension.activate();
  assert.ok(extension.isActive && api.version===1 && (api.test===undefined)===receive);
  const result={
    phase,pid:process.pid,hostStart:Date.now()-Math.round(process.uptime()*1000),
    production:receive,extensionActive:extension.isActive,extensionVersion:extension.packageJSON.version,
    extensionActivationMs:elapsed(activated),editor:vscode.env.appName,version:vscode.version,
    trusted:ws.isTrusted,node:process.version,events:[],automatic:ws.getConfiguration('kairos').get('automaticDelivery'),
  };
  assert.equal(result.automatic,true);
  assert.equal(typeof api.guardedContext,'function');
  assert.equal(typeof api.validateGuardedCall,'function');
  if(!receive && candidate) {
    const start=performance.now();
    await api.test.configure(control.node,control.python);
    assert.equal(api.test.active(),true);
    result.configureMs=elapsed(start);
  }
  await commands.executeCommand('workbench.action.closeAllEditors');
  let publications=0, target, activeEvent;
  const listener=api.onDidDeliver(e=>{
    publications++;
    if(target && e.document===target.uri.toString() && e.version===target.version) {
      activeEvent={packet:e.packet,time:performance.now()};
    }
  });
  try {
    for(const entry of control.entries) {
      const {id}=entry;
      assert.match(id,/^k[0-9a-f]{10}$/);
      const file=path.join(root,id,'adapter.py'), source=path.join(root,id,'policy.py');
      const docId=identity(file), srcId=identity(source);
      const raw=fs.readFileSync(file), policy=fs.readFileSync(source);
      const start=performance.now();
      const doc=await ws.openTextDocument(vscode.Uri.file(file));
      target=doc;
      activeEvent=undefined;
      const editor=await win.showTextDocument(doc,{preview:false,preserveFocus:false});
      const activationMs=elapsed(start);
      const original=doc.getText(), version=doc.version;
      assert.ok(Buffer.from(original,'utf8').equals(raw) && doc.languageId==='python');
      const selected=receive?'...':entry.example;
      const offset=original.indexOf(selected);
      assert.ok(offset>0 && offset===original.lastIndexOf(selected),'selection is not unique');
      const range=new vscode.Selection(doc.positionAt(offset),doc.positionAt(offset+selected.length));
      editor.selection=range;
      function unchanged() {
        assert.ok(win.activeTextEditor===editor && win.visibleTextEditors.includes(editor),'focus changed');
        assert.ok(doc.version===version && !doc.isDirty && !doc.isClosed && doc.getText()===original,
                  'editor version changed');
        assert.ok(editor.selection.isEqual(range) && doc.getText(range)===selected,'selection changed');
        assert.ok(identity(file)===docId && identity(source)===srcId,'file identity changed');
        assert.ok(fs.readFileSync(file).equals(raw) && fs.readFileSync(source).equals(policy),'disk changed');
      }
      unchanged();
      const registered=!receive || !entry.declined || entry.currentOnly;
      const beforePublication=publications;
      const contextForTask=()=>entry.intent===null
        ? api.guardedContext(id,entry.variables)
        : api.guardedContext(id,entry.variables,entry.intent);
      const observation={
        id,phase,docSha256:hash(raw),sourceSha256:hash(policy),activationMs,registered:false,
        currentOnly:!!entry.currentOnly,packet:null,lens:false,deliveryMs:null,selected:true,selectionSha256:hash(selected),
      };
      if(!receive) {
        if(candidate) {
          const t=performance.now();
          try {
            await api.test.remember({key:id,sourceId:entry.sourceId,example:doc.getText(editor.selection),
                                     mode:'binding',intent:'auto',guarded:true});
            assert.ok(api.test.isBound());
            observation.registered=true;
          } catch(error) {
            if (!['INVALID_EXAMPLE','INVALID_SOURCE','AMBIGUOUS_SYMBOL','UNSUPPORTED_SYMBOL','SYMBOL_NOT_FOUND',
                  'SOURCE_UNAVAILABLE','EXAMPLE_NOT_BINDABLE'].includes(error.message)) throw error;
            observation.reason=error.message;
            assert.ok(!api.test.isBound());
            // Distinct scripted consent to inspect this source only. No earlier claim is stored.
            if(entry.authorizeCurrent===true && ['AMBIGUOUS_SYMBOL','SYMBOL_NOT_FOUND','UNSUPPORTED_SYMBOL','EXAMPLE_NOT_BINDABLE'].includes(error.message)){
              observation.currentOnly=await api.test.authorizeCurrent({key:id,sourceId:entry.sourceId})===true;
            }
            assert.equal(api.test.isBound(),observation.currentOnly);
          }
          observation.registrationMs=elapsed(t);
        }
      } else {
        // Even a declined, unauthorized enrollment must reach the production context API.
        assert.ok([null,'auto','adapt','repeat'].includes(entry.intent));
        observation.intent=entry.intent??'omitted';
        {
          assert.ok(!activeEvent,'unsolicited delivery before input validation');
          const packet=await contextForTask();
          observation.deliveryMs=elapsed(start);
          if (packet) {
            assert.ok(registered && Object.isFrozen(packet));
            assert.ok(activeEvent && activeEvent.packet===packet,'missing guarded publication');
            assert.equal(packet.key,id);
            assert.ok(['eligible','current','changed'].includes(packet.status));
            if (packet.status==='eligible') {
              assert.ok(!entry.currentOnly && packet.example && !packet.evidence);
            } else {
              assert.ok(!Object.hasOwn(packet,'example') && packet.evidence?.signature);
              if (entry.currentOnly) assert.equal(packet.status,'current');
            }
            observation.packet=packet;
          } else assert.ok(!activeEvent);
          observation.registered=!entry.declined;
        }
        observation.lens=await codeLens(doc,!!observation.packet);
        assert.equal(observation.lens,!!observation.packet);
        observation.publications=publications-beforePublication;
        assert.equal(observation.publications,Number(observation.lens));
      }
      if(!result.events.length)write(path.join(home,phase,'processes.json'),{pid:process.pid});
      if(registered && result.sidecarPid===undefined) {
        assert.equal(sidecars.size,1,'unexpected VSIX sidecar count');
        result.sidecarPid=Array.from(sidecars)[0];
        if(!receive)assert.equal(api.test.pid(),result.sidecarPid);
        write(path.join(home,phase,'sidecar.json'),{sidecarPid:result.sidecarPid});
      }
      unchanged();
      const {packet,...meta}=observation;
      const detail={
        ...meta,applied:false,selectionValidated:false,callValidated:false,
        guardDeclined:false,guardReason:null,checkedProposal:null,
        status:receive?(packet?.status??null):(meta.registered?'saved':'selected'),
        mode:packet?.mode??null,example:!!packet?.example,signature:!!packet?.evidence,
        flags:packet?.flags??[],packetHash:packet?hash(JSON.stringify(packet)):null,
      };
      const callbackStart=performance.now();
      let code=await bridge(home,observation);
      detail.callbackMs=elapsed(callbackStart);
      const check=performance.now();
      unchanged();
      if(receive && packet) {
        assert.equal(await api.validateSelection(id,range),true,'VSIX rejected the active selection');
        detail.selectionValidated=true;
        unchanged();
      }
      if(!receive)assert.equal(code,null);
      if(code!==null) {
        simpleCall(code,entry.variables);
        detail.checkedProposal=hash(code);
        const gate=packet?await api.validateGuardedCall(packet,code):{ok:false,reason:'NO_EVIDENCE'};
        detail.apiChecked=!!packet;
        unchanged();
        if (gate.ok===true) {
          detail.callValidated=true;
        } else {
          assert.ok(gate.ok===false && ['ROLE_CONFLICT','NO_EVIDENCE','INVALID_CALL','UNBINDABLE_CALL'].includes(gate.reason),
            'Guard lost context or returned a malformed decision');
          detail.guardDeclined=true;
          detail.guardReason=gate.reason;
          code=null;
        }
      }
      if(code!==null) {
        const expected=original.slice(0,offset)+code+original.slice(offset+selected.length);
        assert.ok(await editor.edit(edit=>edit.replace(range,code)),'VS Code rejected edit');
        assert.ok(win.activeTextEditor===editor && doc.getText()===expected && doc.isDirty);
        assert.ok(identity(source)===srcId && fs.readFileSync(source).equals(policy));
        assert.ok(identity(file)===docId && fs.readFileSync(file).equals(raw));
        assert.ok(await doc.save(),'save failed');
        assert.ok(!doc.isDirty && fs.readFileSync(file).equals(Buffer.from(expected,'utf8')),'save mismatch');
        detail.applied=true;
        detail.proposalSha256=hash(code);
      } else unchanged();
      assert.ok(identity(source)===srcId && fs.readFileSync(source).equals(policy));
      detail.fileDigest=hash(fs.readFileSync(file));
      detail.validationAndSaveMs=elapsed(check);
      detail.elapsedMs=elapsed(start);
      result.events.push(detail);
      target=undefined;
      await commands.executeCommand('workbench.action.closeActiveEditor');
      write(path.join(home,phase,id+'.event.json'),detail);
    }
    if(!candidate)assert.equal(publications,0,'unexpected publication in control arm');
    result.publications=publications;
    assert.equal(sidecars.size,result.sidecarPid===undefined?0:1,'VSIX sidecar unexpectedly restarted');
    write(path.join(home,'session-'+phase+'.json'),result);
  } finally {
    listener.dispose();
    diagnostics.unsubscribe('child_process',spawned);
  }
}
module.exports={run};

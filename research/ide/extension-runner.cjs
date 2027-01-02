'use strict';
// Official VS Code extension-host test entry point. This file is NEVER part of the VSIX.
const vscode=require('vscode');
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const assert=require('node:assert/strict');
const { performance }=require('node:perf_hooks');
const sha=data=>crypto.createHash('sha256').update(data).digest('hex');
const ms=start=>Number((performance.now()-start).toFixed(3));
const write=(file,value)=>fs.writeFileSync(file,JSON.stringify(value)+'\n',{flag:'wx'});
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));

function listen(api,doc,accept=()=>true) {
  let dispose;
  const promise=new Promise((resolve,reject)=>{
    const timeout=setTimeout(()=>{dispose.dispose();reject(Error('No editor delivery'));},25000);
    dispose=api.onDidDeliver(event=>{
      if (event.document===doc.uri.toString() && event.version===doc.version && accept(event.packet)) {
        clearTimeout(timeout);dispose.dispose();resolve(event.packet);
      }
    });
  });
  promise.catch(()=>{});
  return promise;
}

async function lenses(doc) {
  for (let i=0;i<50;i++) {
    const all=await vscode.commands.executeCommand('vscode.executeCodeLensProvider',doc.uri,10);
    const lens=all?.find(item=>item.command?.command==='kairos.show');
    if(lens)return lens.command.title;
    await wait(50);
  }
  throw Error('No Kairos CodeLens registered against active editor');
}

async function bridge(dir,id,packet,task) {
  const next=path.join(dir,id+'.response.json');
  const ready=path.join(dir,id+'.request.json');
  const temp=ready+'.staging';
  assert.ok(!fs.existsSync(next)&&!fs.existsSync(ready));
  write(temp,{id,packet,task});
  fs.renameSync(temp,ready);
  const end=performance.now()+180000;
  while(!fs.existsSync(next) && performance.now()<end) await wait(15);
  if (!fs.existsSync(next)) throw Error('Bridge timed out');
  const result=JSON.parse(fs.readFileSync(next,'utf8'));
  if (result.id!==id || result.error) throw Error('Unexpected bridge reply');
  return result;
}

async function run(){
  const dir=vscode.workspace.workspaceFolders[0].uri.fsPath;
  assert.equal(path.basename(dir),'fixture');
  const home=path.dirname(dir);
  const control=JSON.parse(fs.readFileSync(path.join(home,'control.json'),'utf8'));
  const phase=control.phase;
  const evidence={phase,editor:vscode.env.appName,version:vscode.version,trusted:vscode.workspace.isTrusted,
    node:process.version,pid:process.pid,hostStart:Date.now()-Math.round(process.uptime()*1000),events:[]};
  const out=path.join(home,'session-'+phase+'.json');
  const firstSeen=new Set();
  const extension=vscode.extensions.getExtension('kairos-local.kairos-call-memory');
  if (phase==='restricted'){
    assert.ok(!vscode.workspace.isTrusted);
    assert.ok(!extension?.isActive);
    return write(out,{...evidence,extensionActive:false});
  }
  assert.ok(vscode.workspace.isTrusted);
  assert.ok(extension);
  const api=await extension.activate();
  assert.equal(api.version,1);
  evidence.extensionActive=extension.isActive;
  evidence.production=api.test===undefined;
  if (phase==='seed') {
    assert.ok(api.test);
    await api.test.configure(control.node,control.python);
  }
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  for(const entry of control.entries) {
    const {id}=entry;
    assert.ok(!firstSeen.has(id));firstSeen.add(id);
    assert.match(id,/^k[a-f0-9]{10}$/);
    const file=path.join(dir,id,'adapter.py');
    const doc=await vscode.workspace.openTextDocument(vscode.Uri.file(file));
    const timer=performance.now();
    const upcoming=phase!=='seed'?listen(api,doc):null;
    const editor=await vscode.window.showTextDocument(doc,{preview:false,preserveFocus:false});
    assert.equal(vscode.window.activeTextEditor,editor);
    assert.ok(vscode.window.visibleTextEditors.includes(editor));
    if (phase==='seed') {
      const expected=entry.form.example;
      const at=doc.getText().indexOf(expected);
      assert.ok(at>=0);
      editor.selection=new vscode.Selection(doc.positionAt(at),doc.positionAt(at+expected.length));
      const example=doc.getText(editor.selection);
      await api.test.remember({...entry.form,example});
      evidence.events.push({id,status:'saved',selected:example===expected,elapsedMs:ms(timer)});
    } else {
      const packet=await upcoming;
      const deliveryMs=ms(timer);
      assert.equal(packet.key,id);
      const title=await lenses(doc);
      assert.ok(title.includes('Kairos'));
      const details={id,status:packet.status,mode:packet.mode,example:!!packet.example,
        signature:!!packet.evidence,flags:packet.flags,deliveryMs,lens:true,packetHash:sha(JSON.stringify(packet))};
      if (packet.status!=='eligible') assert.ok(!packet.example);
      if (packet.status==='changed')assert.ok(packet.evidence?.signature);
      if (packet.status==='unavailable')assert.ok(!packet.evidence);
      if (control.observe) write(path.join(home,id+'.observation.json'),{title,packet});
      if (control.inference) {
        assert.equal(evidence.production,true);
        const workflows=require(path.join(extension.extensionPath,'workflow.cjs'));
        const {model,port,seed}=control.inference;
        const format=entry.format;
        assert.ok(['map','call'].includes(format));
        const frozen=doc.getText();
        const at=frozen.indexOf('...');
        assert.ok(at>0 && at===frozen.lastIndexOf('...'));
        const range=new vscode.Range(doc.positionAt(at),doc.positionAt(at+3));
        editor.selection=new vscode.Selection(range.start,range.end);
        const safeInput=entry.task;
        assert.ok(!('oldCall' in safeInput)&&!('newCall' in safeInput)&&!('expected' in safeInput));
        let preview;
        const inferenceStart=performance.now();
        const generated=await workflows.draft(vscode,api,{
          editor,range,task:safeInput,packet,format,model,port,seed,
          authorize:async()=>true,
          approve:async code=>{preview=code;return true;},
        });
        if (!generated.requestHash || !generated.inputTokens ||
            ['TIMEOUT','CANCELLED','LOCAL_SERVICE_ERROR','LOCAL_HTTP_ERROR','RESPONSE_LIMIT','MODEL_NOT_VERIFIED','MODEL_MISMATCH','BAD_USAGE','MALFORMED_RESPONSE','CONTEXT_CHANGED'].includes(generated.reason)) {
          throw Error('Trial infrastructure: '+(generated.reason||'request missing')+' '+id);
        }
        if (generated.applied) {
          assert.ok(preview && /^api\([a-zA-Z_0-9,= \t]*\)$/.test(preview));
          assert.ok(await doc.save());
          assert.equal(fs.readFileSync(file,'utf8'),frozen.slice(0,at)+preview+frozen.slice(at+3));
        } else {
          assert.equal(fs.readFileSync(file,'utf8'),frozen);
        }
        details.endToEndDraftMs=ms(inferenceStart);
        details.fileDigest=sha(fs.readFileSync(file));
        details.applied=generated.applied;
        details.assistant=generated;
        details.format=format;
      }
      if (control.bridge) {
        const start=performance.now();
        const version=doc.version;
        const reply=await bridge(control.bridge,id,packet,entry.task);
        details.assistantMs=ms(start);
        details.applied=false;
        if (reply.code && /^api\([A-Za-z_0-9,= \t]*\)$/.test(reply.code) && reply.code.length<=2048) {
          // Confirm focus, integrity and current evidence before committing one narrow edit.
          const fresh=await api.contextForActiveEditor();
          assert.deepEqual(fresh,packet);
          assert.equal(doc.version,version);
          assert.equal(doc.isDirty,false);
          assert.equal(vscode.window.activeTextEditor,editor);
          const before=doc.getText();
          const pos=before.indexOf('...');
          assert.ok(pos>0 && pos===before.lastIndexOf('...'));
          const range=new vscode.Range(doc.positionAt(pos),doc.positionAt(pos+3));
          assert.ok(await editor.edit(b=>b.replace(range,reply.code)));
          assert.ok(await doc.save());
          assert.equal(fs.readFileSync(file,'utf8'),before.slice(0,pos)+reply.code+before.slice(pos+3));
          details.applied=true;
        }
        details.fileDigest=sha(fs.readFileSync(file));
      }
      details.elapsedMs=ms(timer);
      evidence.events.push(details);
    }
    await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
    fs.writeFileSync(out+'.progress',JSON.stringify({count:evidence.events.length}));
  }
  evidence.sidecarPid=api.test?.pid();
  write(out,evidence);
}
module.exports={run};

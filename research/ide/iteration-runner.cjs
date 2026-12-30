'use strict';
// Installed-package comparison. User choices and saves are scripted in generated fixtures only.
const vscode=require('vscode');
const {window:win,workspace:ws}=vscode;
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {performance}=require('node:perf_hooks');
const sha=x=>createHash('sha256').update(x).digest('hex');
const ms=t=>Number((performance.now()-t).toFixed(3));
const write=(p,v)=>fs.writeFileSync(p,JSON.stringify(v)+'\n',{flag:'wx'});

async function run(){
  const root=ws.workspaceFolders[0].uri.fsPath,home=path.dirname(root);
  assert.ok(ws.isTrusted && ws.workspaceFolders.length===1 && path.basename(root)==='fixture');
  const c=JSON.parse(fs.readFileSync(path.join(home,'control.json'),'utf8'));
  assert.equal(c.phase,'iteration');
  const ext=vscode.extensions.getExtension('kairos-local.kairos-call-memory');
  const api=await ext.activate();
  assert.ok(!api.test && api.version===1);
  assert.equal(ext.packageJSON.version,c.build);
  const {draft}=require(path.join(ext.extensionPath,'workflow.cjs'));
  const report={phase:'receive',editor:vscode.env.appName,version:vscode.version,build:c.build,production:true,
    extensionActive:ext.isActive,node:process.version,trusted:ws.isTrusted,pid:process.pid,
    hostStart:Date.now()-Math.round(process.uptime()*1000),events:[]};
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  for(const {id,task} of c.entries){
    assert.match(id,/^k[a-f0-9]{10}$/);
    assert.equal(task.key,id);
    assert.deepEqual(Object.keys(task).sort(),['intent','key','request','symbol','variables']);
    const file=path.join(root,id,'adapter.py');
    const doc=await ws.openTextDocument(vscode.Uri.file(file));
    const text=doc.getText();
    const at=text.indexOf('...');
    assert.ok(at>0 && at===text.lastIndexOf('...'));
    let listener,timer;
    const start=performance.now();
    const delivery=new Promise((resolve,reject)=>{
      timer=setTimeout(()=>reject(Error('Missing delivery')),25000);
      listener=api.onDidDeliver(e=>{
        if(e.document===doc.uri.toString() && e.version===doc.version)resolve({packet:e.packet,deliveryMs:ms(start)});
      });
    });
    delivery.catch(()=>{});
    const editor=await win.showTextDocument(doc,{preview:false,preserveFocus:false});
    assert.ok(win.activeTextEditor===editor && win.visibleTextEditors.includes(editor));
    const {packet,deliveryMs}=await delivery.finally(()=>{listener.dispose();clearTimeout(timer);});
    assert.ok(packet.key===id && packet.evidence?.signature);
    assert.equal(!!packet.example,packet.status==='eligible');
    const lenses=await vscode.commands.executeCommand('vscode.executeCodeLensProvider',doc.uri,10);
    assert.ok(lenses.some(lens=>lens.command?.command==='kairos.show'));
    const range=editor.selection=new vscode.Selection(doc.positionAt(at),doc.positionAt(at+3));
    let approvals=0,authorizations=0,preview='',local=false;
    const result=await draft(vscode,api,{task,packet,editor,range,model:c.model,port:c.port,seed:c.seed,format:'map',
      authorize:async()=>{authorizations++;return true;},
      approve:async(code,offline)=>{
        assert.ok(!doc.isDirty && doc.getText()===text && fs.readFileSync(file,'utf8')===text);
        approvals++;preview=code;local=!!offline;return true;
      }});
    assert.ok(result && ['map','invalid','local_map'].includes(result.action));
    if(result.action==='local_map'){
      assert.ok(local && result.applied && authorizations===0 && c.build==='0.2.1' && !result.requestHash &&
        result.inputTokens===0 && result.outputTokens===0 && result.modelMs===0);
    }else{
      assert.ok(!local && authorizations===1 && result.requestHash?.length===64 && result.inputTokens>0);
    }
    assert.ok(!['TIMEOUT','CANCELLED','LOCAL_SERVICE_ERROR','LOCAL_HTTP_ERROR','RESPONSE_LIMIT','MODEL_NOT_VERIFIED',
      'MODEL_MISMATCH','BAD_USAGE','MALFORMED_RESPONSE','CONTEXT_CHANGED'].includes(result.reason));
    assert.equal(approvals,Number(result.applied));
    if(result.applied){
      assert.ok(doc.isDirty && preview && await doc.save());
      assert.equal(fs.readFileSync(file,'utf8'),text.slice(0,at)+preview+text.slice(at+3));
    } else assert.equal(fs.readFileSync(file,'utf8'),text);
    report.events.push({id,approvals,authorizations,local,deliveryMs,lens:true,status:packet.status,
      mode:packet.mode,example:!!packet.example,signature:!!packet.evidence,packetHash:sha(JSON.stringify(packet)),
      flags:packet.flags,fileDigest:sha(fs.readFileSync(file)),elapsedMs:ms(start),result});
    write(path.join(home,id+'.observation.json'),{packet});
    await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
    fs.writeFileSync(path.join(home,'progress.json'),JSON.stringify({count:report.events.length}));
  }
  write(path.join(home,'session-receive.json'),report);
}
module.exports={run};

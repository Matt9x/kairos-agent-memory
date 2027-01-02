'use strict';
// Test entry only. No reference expressions or outcomes enter the trial.
const vscode=require('vscode');
const {workspace:ws,window:win}=vscode;
const assert=require('node:assert/strict');
const {isDeepStrictEqual:equal}=require('node:util');
const {spawn}=require('node:child_process');
const {createInterface}=require('node:readline');
const {createHash}=require('node:crypto');
const fs=require('node:fs');
const path=require('node:path');
const {performance}=require('node:perf_hooks');
const sha=data=>createHash('sha256').update(data).digest('hex');
const ms=start=>Number((performance.now()-start).toFixed(3));
const write=(f,data)=>fs.writeFileSync(f,JSON.stringify(data)+'\n',{flag:'wx'});
const delay=t=>new Promise(resolve=>setTimeout(resolve,t));

function actor(c) {
  const child=spawn(c.python,['-I','-B','-S','-X','utf8',path.join(__dirname,'effect_actor.py'),
      c.host,c.model,String(c.seed)],{stdio:['pipe','pipe','ignore'],windowsHide:true,cwd:__dirname});
  const lines=createInterface({input:child.stdout,crlfDelay:Infinity})[Symbol.asyncIterator]();
  const stopped=new Promise(resolve=>{child.once('error',()=>resolve(false));child.once('close',n=>resolve(n===0));});
  child.stdin.on('error',()=>{});
  return {
    async step(input) {
      child.stdin.write(JSON.stringify(input)+'\n');
      const response=await lines.next();
      assert.ok(!response.done && response.value.length<8192);
      const out=JSON.parse(response.value);
      assert.ok(out.inputTokens>0 && out.outputTokens>=0 && out.requestHash.length===64);
      assert.ok(['invalid','write','inspect'].includes(out.action));
      return out;
    },
    async stop() {
      child.stdin.end();
      const timer=setTimeout(()=>child.kill(),4000);
      try { assert.ok(await stopped); } finally { clearTimeout(timer); }
    },
  };
}

function brief(t) {
  const {repo,targetVersion,symbol,request,variables}=t;
  return {repo,targetVersion,symbol,request,variables};
}
function view(packet) {
  assert.ok(packet && ['eligible','changed'].includes(packet.status));
  if (packet.status==='changed') {
    assert.ok(!Object.hasOwn(packet,'example') && packet.evidence?.signature);
    return {blocked:true,signature:packet.evidence.signature};
  }
  assert.ok(packet.example);
  return {example:packet.example,signature:packet.evidence?.signature};
}
async function lens(doc) {
  for (let i=0;i<60;i++) {
    const all=await vscode.commands.executeCommand('vscode.executeCodeLensProvider',doc.uri,10);
    const label=all?.find(e=>e.command?.command==='kairos.show')?.command.title;
    if (label?.startsWith('Kairos')) return true;
    await delay(40);
  }
  return false;
}

// The direct arms have one shared renderer and the same non-writing binding guard.
// A declined optional fetch never receives later pre-apply checks as actor input.
async function direct(c,api,worker,reading,task,editor,range,original) {
  const doc=editor.document, version=doc.version;
  const unchanged=()=>win.activeTextEditor===editor && !doc.isDirty && !doc.isClosed && doc.version===version &&
      editor.selection.isEqual(range) && doc.getText()===original;
  const payload={task:brief(task)};
  const ask=c.arm==='discretionary';
  let inspected=c.arm==='forced', input;
  if (ask) input={...payload,ask:true};
  else if(c.arm==='no_context') input={...payload,blocked:reading.packet.status==='changed'};
  else input={...payload,...view(reading.packet)};
  const steps=[];
  const step=async data=>{
    const {code,...r}=await worker.step(data);
    steps.push(r);
    return {...r,code};
  };
  assert.ok(unchanged() && await api.validateSelection(task.key,range) && unchanged());
  let proposal=await step(input);
  if (proposal.action==='inspect') {
    assert.ok(ask);
    inspected=true;
    await reading.pull();
    input={...payload,...view(reading.packet)};
    proposal=await step(input);
    assert.notEqual(proposal.action,'inspect');
  }
  const result={delivered:!!input.example,evidence:!!input.signature,inspected,steps,applied:false,
    reason:'INVALID_PROPOSAL',proposal:proposal.code||null};
  const latest=async()=>{
    assert.ok(unchanged());
    const p=await api.contextForActiveEditor();
    if (reading.packet) assert.ok(equal(reading.packet,p));
    else reading.packet=p;
    assert.ok(p && p.key===task.key && unchanged());
  };
  await latest();
  if (proposal.action!=='write') return result;
  assert.match(proposal.code,/^api[ \t]*\([A-Za-z0-9_=, \t]*\)$/);
  if (!await api.validateCall(task.key,proposal.code)) return {...result,reason:'UNBINDABLE_CALL'};
  // Fixture approval only, never apply a candidate before a second current-state check.
  await latest();
  assert.ok(await api.validateCall(task.key,proposal.code) && unchanged());
  assert.ok(await editor.edit(edit=>edit.replace(range,proposal.code)));
  return {...result,applied:true,reason:null};
}

async function product(c,api,extension,packet,task,editor,range) {
  const {draft}=require(path.join(extension.extensionPath,'workflow.cjs'));
  const {key,symbol,variables,request}=task;
  let preview=null;
  const result=await draft(vscode,api,{packet,task:{key,symbol,variables,request,intent:'adapt'},editor,range,
    format:'map',model:c.model,port:c.port,seed:c.seed,authorize:async()=>true,
    approve:async code=>{preview=code;return true;}});
  const {applied,reason,...usage}=result;
  assert.ok(usage.requestHash?.length===64 && usage.inputTokens>0 && ['map','invalid'].includes(usage.action));
  assert.ok(!['TIMEOUT','CANCELLED','LOCAL_SERVICE_ERROR','LOCAL_HTTP_ERROR','RESPONSE_LIMIT','MODEL_NOT_VERIFIED',
    'MODEL_MISMATCH','BAD_USAGE','MALFORMED_RESPONSE','CONTEXT_CHANGED'].includes(reason));
  return {delivered:!!packet.example,evidence:!!packet.evidence,inspected:false,applied,
          proposal:preview,reason:reason??null,steps:[usage]};
}

async function run() {
  const root=ws.workspaceFolders[0].uri.fsPath, home=path.dirname(root);
  assert.ok(ws.isTrusted && path.basename(root)==='fixture' && ws.workspaceFolders.length===1);
  const c=JSON.parse(fs.readFileSync(path.join(home,'control.json'),'utf8'));
  const manual=['forced','discretionary'].includes(c.arm);
  assert.equal(ws.getConfiguration('kairos').get('automaticDelivery'),!manual);
  const extension=vscode.extensions.getExtension('kairos-local.kairos-call-memory');
  const api=await extension.activate();
  assert.ok(!api.test && api.version===1 && extension.isActive);
  const receipt={phase:'receive',pid:process.pid,hostStart:Date.now()-Math.round(process.uptime()*1000),
    trusted:ws.isTrusted,editor:vscode.env.appName,node:process.version,version:vscode.version,
    automatic:!manual,production:true,extensionActive:extension.isActive,events:[]};
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  const worker=c.arm==='product'?null:actor(c);
  let publications=0, last;
  const listener=api.onDidDeliver(event=>{publications++;last=event;});
  try {
    for(const e of c.entries){
      const key=e.id;
      assert.match(key,/^k[a-f0-9]{10}$/);
      assert.equal(e.task.key,key);
      assert.ok(!('oldCall' in e.task||'newCall' in e.task||'expected' in e.task));
      const file=path.join(root,key,'adapter.py');
      const doc=await ws.openTextDocument(vscode.Uri.file(file));
      const original=doc.getText();
      const pos=original.indexOf('...');
      assert.ok(pos>0 && pos===original.lastIndexOf('...'));
      last=null;
      const start=performance.now();
      const editor=await win.showTextDocument(doc,{preview:false,preserveFocus:false});
      assert.equal(win.activeTextEditor,editor);
      assert.ok(win.visibleTextEditors.includes(editor));
      const range=editor.selection=new vscode.Selection(doc.positionAt(pos),doc.positionAt(pos+3));
      const reading={
        packet:null,display:false,deliveryMs:null,
        async pull(){
          this.packet=await api.contextForActiveEditor();
          this.deliveryMs=ms(start);
          assert.equal(this.packet?.key,key);
        },
      };
      if (!manual) {
        const end=start+25000;
        while(!last && performance.now()<end) await delay(5);
        assert.ok(last && last.document===doc.uri.toString() && last.version===doc.version);
        reading.packet=last.packet;
        reading.deliveryMs=ms(start);
        assert.equal(reading.packet.key,key);
        reading.display=await lens(doc);
        assert.ok(reading.display);
      } else if(c.arm==='forced') await reading.pull();
      const answer=worker ? await direct(c,api,worker,reading,e.task,editor,range,original)
          : await product(c,api,extension,reading.packet,e.task,editor,range);
      const packet=reading.packet;
      view(packet);
      if (manual) assert.equal(publications,0);
      if (answer.applied) {
        assert.ok(answer.proposal);
        assert.ok(await doc.save());
        assert.equal(fs.readFileSync(file,'utf8'),original.slice(0,pos)+answer.proposal+original.slice(pos+3));
      } else assert.equal(fs.readFileSync(file,'utf8'),original);
      const result={id:key,status:packet.status,mode:packet.mode,example:!!packet.example,signature:!!packet.evidence,
        lens:reading.display,flags:packet.flags,packetHash:sha(JSON.stringify(packet)),deliveryMs:reading.deliveryMs,
        fileDigest:sha(fs.readFileSync(file)),elapsedMs:ms(start),...answer};
      write(path.join(home,key+'.observation.json'),{packet});
      receipt.events.push(result);
      await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
      fs.writeFileSync(path.join(home,'progress.json'),JSON.stringify({count:receipt.events.length}));
    }
    assert.ok(manual?publications===0:publications>=c.entries.length);
    receipt.publications=publications;
    write(path.join(home,'session-receive.json'),receipt);
  } finally {
    listener.dispose();
    if(worker) await worker.stop();
  }
}
module.exports={run};

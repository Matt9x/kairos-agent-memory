'use strict';
const vscode = require('vscode');
const {createHash} = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const {Transport,checkExecutable,inside,selectionMatches}=require('./transport.cjs');
const {draft}=require('./workflow.cjs');

const STATE='registration-v1.json';
const KEY=/^[a-zA-Z_]\w{0,95}$/;
const hash=value=>createHash('sha256').update(value).digest('hex');
const win=vscode.window, ws=vscode.workspace;
function root() {
  const folders=ws.workspaceFolders;
  if (!ws.isTrusted || vscode.env.remoteName || folders?.length!==1 || folders[0].uri.scheme!=='file') return;
  return folders[0].uri.fsPath;
}
function identity(dir) {
  const real=fs.realpathSync.native(dir);
  const st=fs.statSync(real,{bigint:true});
  return hash(JSON.stringify([real,String(st.dev),String(st.ino)]));
}
function readConfig(ctx) {
  const empty={enabled:false,files:[]};
  const dir=root();
  if (!dir || !ctx.storageUri) return empty;
  try {
    const state=JSON.parse(fs.readFileSync(path.join(ctx.storageUri.fsPath,STATE),'utf8'));
    if (state.format!==1 || state.rootId!==identity(dir) || typeof state.enabled!=='boolean' ||
        !Array.isArray(state.files) || !state.files.every(b=>typeof b.file==='string' && KEY.test(b.key) &&
          typeof b.sourceId==='string' && b.sourceId.startsWith('symbol:') && typeof b.mode==='string')) return empty;
    return state;
  } catch { return empty; }
}
function writeConfig(ctx,value) {
  const folder=ctx.storageUri.fsPath;
  fs.mkdirSync(folder,{recursive:true});
  const final=path.join(folder,STATE), temp=final+'.'+process.pid+'.tmp';
  fs.writeFileSync(temp,JSON.stringify(value),{mode:0o600,flag:'wx',flush:true});
  fs.renameSync(temp,final);
}
function marker(doc) {
  return doc.lineAt(0).text.match(/^\s*#\s*kairos:\s*([a-zA-Z_]\w{0,95})\s*$/)?.[1];
}
function shape(doc) {
  const header=doc.getText(new vscode.Range(0,0,Math.min(120,doc.lineCount),0))
    .match(/^\s*(?:async\s+)?def\s+\w+\s*\([^()\n]*\)\s*:/gm);
  // Never treat a complex or multi-function file as a known identical request.
  return header?.length===1 ? hash(header[0].trim()) : null;
}
function recordPath(dir,editor) {
  if (!dir || !editor || editor.document.uri.scheme!=='file' || editor.document.languageId!=='python') return;
  const name=editor.document.uri.fsPath;
  if (!inside(dir,name)) return;
  return path.relative(dir,name).split(path.sep).join('/');
}
function freeze(data) {
  if (data.evidence) Object.freeze(data.evidence);
  if (data.flags) Object.freeze(data.flags);
  return Object.freeze(data);
}
function lensText(p) {
  if (p.status==='paused') return 'Kairos  ·  Save the source and the active file to recheck';
  if (p.status==='unavailable') return 'Kairos  ·  Source unavailable — no example delivered';
  if (p.status==='not_found' || p.status==='retired') return 'Kairos  ·  No active example';
  const label=p.status==='changed'?'Recheck':p.status==='current'?'Current':'Call matches';
  const text=[p.example,p.evidence?.signature].filter(Boolean).join('   /   ');
  const notice=p.flags?.length?'  ⚠ '+p.flags.join(', '):'';
  return 'Kairos  ·  '+label+'  ·  '+(text.length>145?text.slice(0,142)+'…':text)+notice;
}

class Controller {
  constructor(ctx) {
    this.ctx=ctx;
    this.config=readConfig(ctx);
    this.epoch=0;
    this.bus=new vscode.EventEmitter();
    this.invalidations=new vscode.EventEmitter();
    this.lenses=new vscode.EventEmitter();
    this.status=win.createStatusBarItem('kairos.delivery',vscode.StatusBarAlignment.Right,75);
    this.status.name='Kairos call evidence';
    this.status.command='kairos.show';
    this.subscriptions=[this.bus,this.invalidations,this.lenses,this.status];
  }
  allowed() {
    if (!root() || !this.config.enabled || this.disposed) return false;
    try { return this.config.rootId===identity(root()); } catch {return false;}
  }
  async configure(node,python) {
    const dir=root();
    if (!dir || !this.ctx.storageUri) throw Error('Kairos requires a single trusted local project.');
    const nodePath=checkExecutable(dir,node), pythonPath=checkExecutable(dir,python);
    this.disconnect();
    const files=this.config.rootId===identity(dir)?this.config.files:[];
    this.config={format:1,rootId:identity(dir),enabled:true,nodePath,pythonPath,files};
    try {
      await this.call('status');
      writeConfig(this.ctx,this.config);
    } catch(error) {
      this.config={...this.config,enabled:false};
      this.disconnect();
      throw error;
    }
    await vscode.commands.executeCommand('setContext','kairos.enabled',true);
    this.refresh();
  }
  async disable() {
    this.config={...this.config,enabled:false};
    this.disconnect();
    writeConfig(this.ctx,this.config);
    await vscode.commands.executeCommand('setContext','kairos.enabled',false);
  }
  call(method,params) {
    if (!this.allowed()) throw Error('Enable Kairos for a trusted local workspace first.');
    if (!this.bridge || this.bridge.closed) {
      const dir=this.ctx.storageUri.fsPath;
      fs.mkdirSync(dir,{recursive:true});
      const entry=path.join(this.ctx.extensionPath,'runtime','dist','host','bin.js');
      this.bridge=new Transport(root(),entry,path.join(dir,'calls-v1.sqlite'),this.config.nodePath,this.config.pythonPath);
    }
    return this.bridge.call(method,params);
  }
  binding(editor=win.activeTextEditor) {
    if (!this.allowed()) return;
    const file=recordPath(root(),editor);
    if (!file) return;
    const b=this.config.files.find(b=>b.file===file && !b.pending);
    if (!b) return;
    try {return b.fileIdentity===identity(editor.document.uri.fsPath)?b:undefined;}catch{return;}
  }
  clean(editor,binding) {
    if (editor?.document.isDirty || editor?.document.isClosed) return false;
    const anchor=path.resolve(root(),binding.sourceId.slice(7).split('#')[0]);
    const canon=s=>process.platform==='win32'?s.toLowerCase():s;
    if (!inside(root(),anchor)) return false;
    return !ws.textDocuments.some(d=>d.uri.scheme==='file' && d.isDirty && canon(d.uri.fsPath)===canon(anchor));
  }
  async remember(editor,form) {
    const file=recordPath(root(),editor);
    if (!this.allowed() || !file || editor!==win.activeTextEditor) throw Error('Select a saved local Python file.');
    if (this.binding(editor)) throw Error('Retire the current example before registering a new one.');
    const {key,mode='binding',sourceId,example,intent='auto'}=form;
    if (!KEY.test(key) || !['auto','adapt','repeat'].includes(intent) ||
        !['binding','symbol','current'].includes(mode) || typeof sourceId!=='string') throw Error('INVALID_REQUEST');
    if (this.config.files.some(b=>b.key===key)) throw Error('KEY_EXISTS');
    if (this.config.files.some(old=>old.file===file)) throw Error('RETIRE_PREVIOUS_BINDING');
    const b={file,key,sourceId,header:shape(editor.document),mode,intent,fileIdentity:identity(editor.document.uri.fsPath)};
    if (!this.clean(editor,b)) throw Error('Save both the source and consumer before registering.');
    // A durable intent leaves an explicit retirement path if either process exits mid-registration.
    const pending={...this.config,files:[...this.config.files,{...b,pending:true}]};
    writeConfig(this.ctx,pending);
    this.config=pending;
    try {
      if (mode==='current') await this.call('current',{sourceId});
      else await this.call('remember',{key,sourceId,mode,example});
    } catch (error) {
      if (['INVALID_EXAMPLE','INVALID_SOURCE','SOURCE_UNAVAILABLE','EXAMPLE_NOT_BINDABLE','INVALID_KEY'].includes(error.message)) {
        this.removeBinding(key);
      }
      throw error;
    }
    if (this.config!==pending || !this.allowed()) throw Error('ENROLLMENT_INTERRUPTED');
    const updated={...pending,files:pending.files.map(row=>row.key===key?b:row)};
    writeConfig(this.ctx,updated);
    this.config=updated;
    this.refresh();
  }
  removeBinding(key) {
    const updated={...this.config,files:this.config.files.filter(f=>f.key!==key)};
    writeConfig(this.ctx,updated);
    this.config=updated;
  }
  async retire(b) {
    if (!this.allowed() || !b || !this.config.files.includes(b)) throw Error('NOT_REGISTERED');
    this.clear();
    if (b.mode!=='current') await this.call('retire',{key:b.key});
    this.removeBinding(b.key);
    this.refresh();
  }
  clear() {
    ++this.epoch;
    clearTimeout(this.timer);
    this.last=undefined;
    this.status.hide();
    this.lenses.fire();
    this.invalidations.fire();
  }
  disconnect() {
    this.clear();
    this.bridge?.close();
    this.bridge=undefined;
  }
  publish(editor,b,packet) {
    const result=freeze({...packet,key:b.key});
    this.last={doc:editor.document,version:editor.document.version,packet:result};
    this.status.text='$(history) Kairos · '+result.status;
    this.status.tooltip=lensText(result);
    this.status.show();
    this.lenses.fire();
    this.bus.fire(Object.freeze({document:editor.document.uri.toString(),version:editor.document.version,packet:result}));
    return result;
  }
  refresh(delay=60) {
    this.clear();
    const editor=win.activeTextEditor;
    const b=this.binding(editor);
    void vscode.commands.executeCommand('setContext','kairos.bound',!!b);
    if (!b || ws.getConfiguration('kairos').inspect('automaticDelivery')?.globalValue===false) return;
    if (!this.clean(editor,b)) return this.publish(editor,b,{status:'paused',flags:[]});
    this.timer=setTimeout(()=>{void this.fetch(editor,b);},delay);
  }
  async fetch(editor,b,push=true,includeCurrent=false) {
    if (push) this.clear();
    const epoch=this.epoch;
    const version=editor.document.version;
    if (!this.clean(editor,b)) return push?this.publish(editor,b,{status:'paused',flags:[]}):undefined;
    const intent=includeCurrent?'adapt':(b.intent==='auto' ? (b.header && shape(editor.document)===b.header?'repeat':'adapt') : b.intent);
    let packet;
    try {
      packet=b.mode==='current' ? await this.call('current',{sourceId:b.sourceId})
        : await this.call('deliver',{key:b.key,intent});
    } catch {packet={status:'unavailable',flags:[]};}
    if (epoch!==this.epoch || win.activeTextEditor!==editor || editor.document.version!==version ||
        this.binding(editor)!==b || !this.clean(editor,b)) return;
    if ((packet.sourceId && packet.sourceId!==b.sourceId) ||
        (packet.evidence && packet.evidence.sourceId!==b.sourceId) ||
        (packet.example && packet.status!=='eligible')) packet={status:'unavailable',flags:[]};
    return push?this.publish(editor,b,packet):freeze({...packet,key:b.key});
  }
  async active(includeCurrent=false) {
    const editor=win.activeTextEditor;
    const b=this.binding(editor);
    if (!b) return;
    return this.fetch(editor,b,false,includeCurrent);
  }
  async validSelection(key,range) {
    const editor=win.activeTextEditor;
    const b=this.binding(editor);
    if (!b || b.key!==key || !this.clean(editor,b) || !editor.selection.isEqual(range)) return false;
    const version=editor.document.version;
    const valid=await selectionMatches(root(),this.config.pythonPath,editor,range,b.sourceId.split('#')[1],true);
    return valid && win.activeTextEditor===editor && this.binding(editor)===b && this.clean(editor,b) &&
      editor.document.version===version && editor.selection.isEqual(range);
  }
  async validCall(key,example) {
    const editor=win.activeTextEditor;
    const b=this.binding(editor);
    if (!b || b.key!==key || !this.clean(editor,b)) return false;
    const version=editor.document.version;
    const result=await this.call('checkCall',{sourceId:b.sourceId,example});
    return result.binds===true && win.activeTextEditor===editor && this.binding(editor)===b &&
      this.clean(editor,b) && editor.document.version===version;
  }
  async show() {
    const p=await this.active();
    if (!p) return;
    const lines=[p.sourceId || p.evidence?.sourceId,p.example?'Prior example\n'+p.example:'',
      p.evidence?'Current declaration\n'+p.evidence.signature:'',
      p.flags.length?'Review notes: '+p.flags.join(', '):'',
      'Argument shapes only. Verify behavior and defaults separately.'].filter(Boolean);
    await win.showInformationMessage(lensText(p),{modal:true,detail:lines.join('\n\n')});
  }
  install() {
    const listen=(event,action)=>this.subscriptions.push(event(action));
    const changed=uri=>{
      const b=this.binding();
      if (uri.scheme!=='file') return;
      // A swapped or deleted consumer no longer passes the identity check.
      // Withdraw its published packet even when the editor never lost focus.
      if (!b) {
        const active=win.activeTextEditor?.document.uri;
        if (this.last || (active?.scheme==='file' && path.relative(active.fsPath,uri.fsPath)==='')) this.refresh();
        return;
      }
      const source=path.resolve(root(),b.sourceId.slice(7).split('#')[0]);
      const matches=p=>path.relative(p,uri.fsPath)==='';
      if (matches(source) || matches(path.resolve(root(),b.file))) this.refresh(100);
    };
    // Coalesce focus changes within one turn. Keep save/watcher debouncing separate.
    listen(win.onDidChangeActiveTextEditor,()=>this.refresh(0));
    listen(ws.onDidChangeConfiguration,e=>{if (e.affectsConfiguration('kairos.automaticDelivery')) this.refresh();});
    listen(ws.onDidChangeWorkspaceFolders,()=>{this.disconnect();this.refresh();});
    listen(ws.onDidChangeTextDocument,e=>changed(e.document.uri));
    listen(ws.onDidSaveTextDocument,d=>changed(d.uri));
    listen(ws.onDidCloseTextDocument,d=>changed(d.uri));
    const watcher=ws.createFileSystemWatcher('**/*.py');
    this.subscriptions.push(watcher);
    for (const event of [watcher.onDidCreate,watcher.onDidChange,watcher.onDidDelete]) listen(event,changed);
    this.subscriptions.push(vscode.languages.registerCodeLensProvider({language:'python',scheme:'file'},{
      onDidChangeCodeLenses:this.lenses.event,
      provideCodeLenses:doc=>{
        const b=this.binding();
        if (!b || this.last?.doc!==doc || this.last.version!==doc.version) return [];
        const line=this.clean(win.activeTextEditor,b) ? lensText(this.last.packet) : 'Kairos · Waiting for saved files';
        return [new vscode.CodeLens(new vscode.Range(0,0,0,0),{title:line,command:'kairos.show'})];
      },
    }));
    void vscode.commands.executeCommand('setContext','kairos.enabled',!!this.allowed());
    this.refresh();
  }
  dispose() {
    this.disposed=true;
    this.disconnect();
    for (const d of this.subscriptions) d.dispose();
  }
}

async function executable(label,key) {
  const globalValue=ws.getConfiguration('kairos').inspect(key)?.globalValue;
  if (globalValue) return globalValue;
  const picked=await win.showOpenDialog({canSelectMany:false,canSelectFiles:true,canSelectFolders:false,
    title:'Select your installed '+label+' executable',openLabel:'Use '+label});
  return picked?.[0]?.fsPath;
}
let state;
async function activate(ctx) {
  const service=state=new Controller(ctx);
  ctx.subscriptions.push(service);
  const command=(name,handler)=>ctx.subscriptions.push(vscode.commands.registerCommand('kairos.'+name,async()=>{
    try { await handler(); }
    catch(error) {
      const code=error?.message;
      const safe=typeof code==='string' && /^[A-Z0-9_]+$/.test(code)?code:'Check trust, saved files, registration and executable paths.';
      await win.showErrorMessage('Kairos: '+safe);
    }
  }));
  command('enable',async()=>{
    if (!root()) return win.showWarningMessage('Open one trusted local folder first.');
    const node=await executable('Node.js','nodePath');
    if (!node) return;
    const python=await executable('Python','pythonPath');
    if (!python) return;
    const ok=await win.showInformationMessage('Enable local call memory here?',{modal:true,
      detail:'Selected examples stay in local workspace storage. Their evidence is available to partner extensions in this trusted workspace. Model drafts require a separate confirmation for each request.'},'Enable');
    if (ok==='Enable') await service.configure(node,python);
  });
  command('disable',()=>service.disable());
  command('show',()=>service.show());
  const checks={
    onDidInvalidate:service.invalidations.event,
    validateSelection:(key,range)=>service.validSelection(key,range),
    validateCall:(key,example)=>service.validCall(key,example),
  };
  command('draft',async()=>{
    const editor=win.activeTextEditor;
    const binding=service.binding(editor);
    if (!binding || !editor || !service.clean(editor,binding)) throw Error('SAVE_OR_REGISTER_FIRST');
    const version=editor.document.version;
    const epoch=service.epoch;
    const range=editor.selection;
    if (range.isEmpty) throw Error('SELECT_ONE_CALL');
    const symbol=binding.sourceId.split('#')[1];
    const request=await win.showInputBox({title:'Describe the Python call. Do not include secrets.',ignoreFocusOut:true});
    if (!request) return;
    const variables=await win.showInputBox({title:'Input variables, separated by commas',ignoreFocusOut:true});
    if (!variables) return;
    const format=await win.showQuickPick(['map','call'],{title:'Map inputs to current parameters or generate a call'});
    if (!format) return;
    const port=ws.getConfiguration('kairos').inspect('ollamaPort')?.globalValue ?? 11434;
    if (editor!==win.activeTextEditor || editor.document.version!==version || epoch!==service.epoch) throw Error('CONTEXT_CHANGED');
    const packet=await service.active(format==='map');
    const task={key:binding.key,symbol,request,variables:variables.split(',').map(v=>v.trim()),intent:'adapt'};
    const result=await draft(vscode,{...checks,contextForActiveEditor:()=>service.active(format==='map')},{
      packet,task,editor,range,format,port,seed:30101,
      chooseModel:()=>win.showQuickPick(['qwen2.5-coder:7b','qwen3:4b-instruct-2507-q8_0'],{title:'Choose an already installed local model'}),
      authorize:async({model})=>await win.showInformationMessage('Send the following context to the local model?',{
        modal:true,detail:['127.0.0.1:'+port+'  '+model,symbol,request,task.variables.join(', '),
          packet?.example,packet?.evidence?.signature,packet?.flags?.join(', ')].filter(Boolean).join('\n')},'Draft once')==='Draft once',
      approve:async(call,local)=>await win.showInformationMessage('Replace the selected expression?',{
        modal:true,detail:call+(local?'\n\nOne variable and one required parameter. No model request was made.':'')+
          '\n\nVerify the names, defaults and behavior. An ellipsis becomes a call to api. The editor will not save it automatically.'},'Replace')==='Replace',
    });
    if (!result.applied && result.reason) throw Error(result.reason);
  });
  command('retire',async()=>{
    if (!service.allowed()) return;
    const current=service.binding();
    const items=service.config.files.map(row=>({label:row.key,description:row.file,
      detail:row.pending?'Registration interrupted. Retire to clear.':row.sourceId,binding:row}));
    const item=current|| (await win.showQuickPick(items,{title:'Retire a saved or detached example'}))?.binding;
    if (!item) return;
    const ok=await win.showWarningMessage('Retire '+item.key+' in '+item.file+'?',{modal:true,detail:'It will no longer be delivered. This is not physical erasure.'},'Retire');
    if (ok==='Retire') await service.retire(item);
  });
  command('remember',async()=>{
    const ed=win.activeTextEditor;
    if (!ed || !recordPath(root(),ed) || !service.allowed()) return win.showInformationMessage('Enable Kairos and select a Python call.');
    const version=ed.document.version;
    const range=ed.selection;
    const example=ed.document.getText(range);
    if (!example || example.length>2048 || /[\r\n]/.test(example)) return win.showWarningMessage('Select one Python call with simple variables.');
    const key=await win.showInputBox({title:'Local name',value:marker(ed.document)||'call_'+hash(ed.document.fileName).slice(0,10),
      validateInput:t=>KEY.test(t)?undefined:'Use a short identifier.'});
    if (!key) return;
    const sourceId=await win.showInputBox({title:'Which declaration supports this example?',
      placeHolder:'symbol:src/policy.py#maxRetries',ignoreFocusOut:true});
    if (!sourceId || ed.document.version!==version || win.activeTextEditor!==ed || !service.allowed()) return;
    if (!ed.selection.isEqual(range) ||
        !await selectionMatches(root(),service.config.pythonPath,ed,range,sourceId.split('#')[1],false)) throw Error('SELECT_ONE_CALL');
    if (ed.document.version!==version || !ed.selection.isEqual(range) || win.activeTextEditor!==ed) throw Error('CONTEXT_CHANGED');
    await service.remember(ed,{key,sourceId,example});
  });
  service.install();
  const api={version:1,...checks,onDidDeliver:service.bus.event,
    contextForActiveEditor:()=>service.active()};
  // Official VS Code extension test host supplies the user choices in automated fixtures.
  // No test API or programmatic enrollment in a normal installed extension.
  if (ctx.extensionMode===vscode.ExtensionMode.Test) api.test={
    configure:(node,python)=>service.configure(node,python),
    remember:form=>service.remember(win.activeTextEditor,form),
    retire:key=>service.retire(key?service.config.files.find(f=>f.key===key):service.binding()),disable:()=>service.disable(),
    isBound:()=>!!service.binding(),active:()=>service.allowed(),
    pid:()=>service.bridge?.process.pid,
  };
  return Object.freeze(api);
}
function deactivate(){state?.disconnect();}
module.exports={activate,deactivate};

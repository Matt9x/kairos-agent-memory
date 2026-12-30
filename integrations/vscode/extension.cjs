'use strict';
const vscode = require('vscode');
const {createHash} = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const {Transport,checkExecutable,inside}=require('./transport.cjs');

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
    this.lenses=new vscode.EventEmitter();
    this.status=win.createStatusBarItem('kairos.delivery',vscode.StatusBarAlignment.Right,75);
    this.status.name='Kairos call evidence';
    this.status.command='kairos.show';
    this.subscriptions=[this.bus,this.lenses,this.status];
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
    return this.config.files.find(b=>b.file===file);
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
    const b={file,key,sourceId,header:shape(editor.document),mode,intent};
    if (!this.clean(editor,b)) throw Error('Save both the source and consumer before registering.');
    if (mode==='current') await this.call('current',{sourceId});
    else await this.call('remember',{key,sourceId,mode,example});
    const updated={...this.config,files:[...this.config.files,b]};
    writeConfig(this.ctx,updated);
    this.config=updated;
    this.refresh();
  }
  async retire(editor) {
    const b=this.binding(editor);
    if (!b) return;
    this.clear();
    if (b.mode!=='current') await this.call('retire',{key:b.key});
    const updated={...this.config,files:this.config.files.filter(f=>f.file!==b.file)};
    writeConfig(this.ctx,updated);
    this.config=updated;
    this.refresh();
  }
  clear() {
    ++this.epoch;
    clearTimeout(this.timer);
    this.last=undefined;
    this.status.hide();
    this.lenses.fire();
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
    if (!b) return;
    if (!this.clean(editor,b)) return this.publish(editor,b,{status:'paused',flags:[]});
    this.timer=setTimeout(()=>{void this.fetch(editor,b);},delay);
  }
  async fetch(editor,b) {
    this.clear();
    const epoch=this.epoch;
    const version=editor.document.version;
    if (!this.clean(editor,b)) return this.publish(editor,b,{status:'paused',flags:[]});
    const intent=b.intent==='auto' ? (b.header && shape(editor.document)===b.header?'repeat':'adapt') : b.intent;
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
    return this.publish(editor,b,packet);
  }
  async active() {
    const editor=win.activeTextEditor;
    const b=this.binding(editor);
    return b ? this.fetch(editor,b) : undefined;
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
      if (!b || uri.scheme!=='file') return;
      const source=path.resolve(root(),b.sourceId.slice(7).split('#')[0]);
      const matches=p=>path.relative(p,uri.fsPath)==='';
      if (matches(source) || matches(path.resolve(root(),b.file))) this.refresh(100);
    };
    listen(win.onDidChangeActiveTextEditor,()=>this.refresh());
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
      detail:'Only the selected examples and their authorized sources are checked. Saved evidence can be displayed and read by partner extensions in this workspace. This extension does not call a model or send data over the network.'},'Enable');
    if (ok==='Enable') await service.configure(node,python);
  });
  command('disable',()=>service.disable());
  command('show',()=>service.show());
  command('retire',async()=>{
    const ed=win.activeTextEditor;
    if (!service.binding(ed)) return;
    const ok=await win.showWarningMessage('Retire the active example?',{modal:true,detail:'It will no longer be delivered. This is not physical erasure.'},'Retire');
    if (ok==='Retire') await service.retire(ed);
  });
  command('remember',async()=>{
    const ed=win.activeTextEditor;
    if (!ed || !recordPath(root(),ed) || !service.allowed()) return win.showInformationMessage('Enable Kairos and select a Python call.');
    const version=ed.document.version;
    const example=ed.document.getText(ed.selection).trim();
    if (!example || example.length>2048 || /[\r\n]/.test(example)) return win.showWarningMessage('Select one Python call with simple variables.');
    const key=await win.showInputBox({title:'Local name',value:marker(ed.document)||'call_'+hash(ed.document.fileName).slice(0,10),
      validateInput:t=>KEY.test(t)?undefined:'Use a short identifier.'});
    if (!key) return;
    const sourceId=await win.showInputBox({title:'Which declaration supports this example?',
      placeHolder:'symbol:src/policy.py#maxRetries',ignoreFocusOut:true});
    if (!sourceId || ed.document.version!==version || win.activeTextEditor!==ed) return;
    await service.remember(ed,{key,sourceId,example});
  });
  service.install();
  const api={version:1,onDidDeliver:service.bus.event,contextForActiveEditor:()=>service.active()};
  // Official VS Code extension test host supplies the user choices in automated fixtures.
  // No test API or programmatic enrollment in a normal installed extension.
  if (ctx.extensionMode===vscode.ExtensionMode.Test) api.test={
    configure:(node,python)=>service.configure(node,python),
    remember:form=>service.remember(win.activeTextEditor,form),
    retire:()=>service.retire(win.activeTextEditor),disable:()=>service.disable(),
    isBound:()=>!!service.binding(),active:()=>service.allowed(),
    pid:()=>service.bridge?.process.pid,
  };
  return Object.freeze(api);
}
function deactivate(){state?.disconnect();}
module.exports={activate,deactivate};

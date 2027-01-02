'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {isDeepStrictEqual:equal}=require('node:util');
const {parseCall,declaration,identifier}=require('./assistant.cjs');

const failure=reason=>({ok:false,reason});

// The Python inspector decides whether a call binds. This additional comparison uses
// formal destinations, not spelling, order of keywords, or the position of a local in the task.
function roles(fields,{values,keywords}) {
  const positional=fields.filter(f=>f.kind==='pos'||f.kind==='both');
  const rest=fields.find(f=>f.kind==='args');
  const n=values.length-keywords.length;
  const result=new Map();
  for(let i=0;i<values.length;i++) {
    const destination=i>=n?keywords[i-n]:i<positional.length?positional[i].name:
      rest?'*'+rest.name+'['+(i-positional.length)+']':null;
    if(!destination)throw Error('UNBINDABLE_CALL');
    result.set(values[i],destination);
  }
  return result;
}

function sameBuffer(doc) {
  try {
    const file=doc.uri.fsPath;
    const st=fs.lstatSync(file);
    if(!st.isFile() || st.nlink!==1 || st.size>2*1024*1024 ||
       path.relative(fs.realpathSync.native(file),path.resolve(file))!=='')return false;
    return new TextDecoder('utf-8',{fatal:true}).decode(fs.readFileSync(file))===doc.getText();
  } catch {
    // A disappearing, unreadable or non-UTF-8 file cannot prove freshness.
    return false;
  }
}

// Private to one controller and one active, verified selection. No draft, save, or model authority.
class Guard {
  constructor(host,window,binding,variables,repeat) {
    if(!Array.isArray(variables)||!variables.length||variables.length>64)throw Error('INVALID_VARIABLES');
    this.variables=Object.freeze([...variables]);
    if(!this.variables.every(v=>identifier(v)&&v!=='api')||new Set(this.variables).size!==this.variables.length)
      throw Error('INVALID_VARIABLES');
    this.host=host;
    this.window=window;
    this.binding=binding;
    this.repeat=repeat;
    this.epoch=host.epoch;
    this.editor=window.activeTextEditor;
    this.range=this.editor.selection;
    this.version=this.editor.document.version;
    this.bridge=host.bridge;
    const parts=binding.sourceId.split('#')[1].split('.');
    this.names=['api',parts.at(-1)];
    if(parts.at(-1)==='__init__')this.names.push(parts[0]);
  }
  live() {
    const {host,editor,binding}=this;
    return host.epoch===this.epoch && this.window.activeTextEditor===editor &&
      host.binding(editor)===binding && host.clean(editor,binding) &&
      !host.bridge?.closed && (!this.bridge || host.bridge===this.bridge) &&
      this.version===editor.document.version && editor.selection.isEqual(this.range);
  }
  async snapshot() {
    const {host,editor,binding:b}=this;
    if(!this.live())return;
    const selection=await host.validSelection(b.key,this.range,true);
    if(!selection || !this.live())return;
    // A guarded "current" registration is a separate, explicit source grant.
    // A failed or retired ledger lookup must never turn into a current-only read.
    const currentOnly=b.mode==='current';
    const prior=currentOnly?null:await host.fetch(editor,b,false,true);
    if(!currentOnly && (!['eligible','changed'].includes(prior?.status) ||
        prior.key!==b.key || prior.sourceId!==b.sourceId || prior.mode!==b.mode))return;
    if(!this.live())return;
    const current=await host.call('guardCurrent',{sourceId:b.sourceId});
    this.bridge??=host.bridge;
    if(!this.live() || current.status!=='current' || current.evidence?.sourceId!==b.sourceId ||
       !/^[a-f0-9]{64}$/.test(current.revision) || (prior&&!equal(prior.evidence,current.evidence)))return;
    const fields=declaration(current.evidence.signature);
    const flags=Object.freeze([...(prior??current).flags]);
    const view={key:b.key,sourceId:b.sourceId,flags};
    if(prior?.status==='eligible' && this.repeat && selection.owner && selection.owner===b.owner &&
        !flags.includes('defaults-changed') && !flags.includes('deprecated')) {
      const parsed=parseCall(prior.example,null,this.names);
      if(parsed.values.length===this.variables.length && this.variables.every(x=>parsed.values.includes(x))) {
        if(!await host.validCall(b.key,prior.example) || !this.live())return;
        // The host may have withdrawn eligibility or the file may have changed during validation.
        if(!equal(prior,await host.fetch(editor,b,false,true)) || !this.live() ||
           !equal(current,await host.call('guardCurrent',{sourceId:b.sourceId})) || !this.live())return;
        return {revision:current.revision,fields,mapping:roles(fields,parsed),
          packet:Object.freeze({...view,status:'eligible',mode:b.mode,example:prior.example})};
      }
    }
    return {revision:current.revision,fields,
      packet:Object.freeze({...view,status:prior?.status==='changed'?'changed':'current',
        evidence:Object.freeze({...current.evidence})})};
  }
  async open() {
    const initial=await this.snapshot();
    if(!initial||!this.live())return;
    this.initial=initial;
    return initial.packet;
  }
  async fresh() {
    try {
      return !!this.initial && equal(this.initial,await this.snapshot()) && this.live();
    } catch {return false;}
  }
  async validate(packet,code) {
    if(!this.initial || this.initial.packet!==packet)return failure('CONTEXT_CHANGED');
    let parsed;
    try {parsed=parseCall(code,this.variables,this.names);}
    catch {return failure('INVALID_CALL');}
    try {
      if(!this.live())return failure('CONTEXT_CHANGED');
      const bound=await this.host.validCall(this.binding.key,code);
      if(!await this.fresh())return failure('CONTEXT_CHANGED');
      if(!bound)return failure('UNBINDABLE_CALL');
      const {mapping,fields}=this.initial;
      if(mapping && !equal(mapping,roles(fields,parsed)))return failure('ROLE_CONFLICT');
      return {ok:true};
    } catch {return failure('CONTEXT_CHANGED');}
  }
}

module.exports={Guard,sameBuffer};

'use strict';
const {propose,singleRequired}=require('./assistant.cjs');
const {isDeepStrictEqual}=require('node:util');

// Shared by the interactive command and the independent VS Code integration consumer.
// Only a user-selected expression (or the adapter placeholder) can be replaced.
async function draft(vscode,api,options) {
  const controller=new AbortController();
  const signal=options.signal ? AbortSignal.any([options.signal,controller.signal]) : controller.signal;
  const subscription=api.onDidInvalidate?.(()=>controller.abort());
  try { return await prepareDraft(vscode,api,{...options,signal}); }
  finally { subscription?.dispose(); }
}

async function prepareDraft(vscode,api,{packet,task,editor,range,format,model,chooseModel,port,seed,authorize,approve,signal}) {
  const doc=editor.document;
  const version=doc.version;
  const original=doc.getText(range);
  const unchanged=()=>!signal?.aborted && !doc.isClosed && !doc.isDirty && doc.version===version &&
    vscode.window.activeTextEditor===editor && editor.selection.isEqual(range) && doc.getText(range)===original;
  if (!unchanged() || range.isEmpty || range.start.line!==range.end.line ||
      !await api.validateSelection(task.key,range) || !unchanged()) throw Error('SELECT_ONE_CALL');
  if (!['eligible','changed','current'].includes(packet?.status)) throw Error('NO_CURRENT_EVIDENCE');
  const local=format==='map'?singleRequired(task,packet):undefined;
  if (!local) {
    if (!model) model=await chooseModel?.();
    if (!model || !unchanged() || !await authorize({packet,task,model,port})) return {cancelled:true};
  }
  const latest=async()=>unchanged() && isDeepStrictEqual(await api.contextForActiveEditor(),packet) && unchanged();
  if (!await latest()) throw Error('CONTEXT_CHANGED');
  const result=local ?? await propose({packet,task,format,model,port,seed,signal,authorized:true,beforeSend:latest});
  const {code,...measure}=result;
  const no={...measure,applied:false};
  if (!code) return no;
  const call=original==='...'?code:original.slice(0,original.indexOf('('))+code.slice(3);
  // Enforce the same live binding contract for free-written and mapped candidates.
  // Even a rejected proposal consumed its input and output tokens.
  if (!await latest()) return {...no,reason:'CONTEXT_CHANGED'};
  if (!await api.validateCall(task.key,call)) return {...no,reason:'UNBINDABLE_CALL'};
  if (!unchanged() || !await approve(call,!!local)) return no;
  if (!await latest() || !await api.validateCall(task.key,call) || !unchanged()) return {...no,reason:'CONTEXT_CHANGED'};
  const applied=await editor.edit(builder=>builder.replace(range,call));
  return {...measure,applied};
}

module.exports={draft};

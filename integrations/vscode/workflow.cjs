'use strict';
const {propose}=require('./assistant.cjs');
const {isDeepStrictEqual}=require('node:util');

// Shared by the interactive command and the independent VS Code integration consumer.
// Only a user-selected expression (or the adapter placeholder) can be replaced.
async function draft(vscode,api,{packet,task,editor,range,format,model,port,seed,authorize,approve,signal}) {
  const doc=editor.document;
  const version=doc.version;
  const original=doc.getText(range);
  const unchanged=()=>!doc.isClosed && !doc.isDirty && doc.version===version &&
    vscode.window.activeTextEditor===editor && doc.getText(range)===original;
  if (!unchanged() || range.isEmpty || range.start.line!==range.end.line ||
      !(original==='...' || /^[A-Za-z_]\w*\([A-Za-z0-9_,= \t]*\)$/.test(original))) throw Error('SELECT_ONE_CALL');
  if (!['eligible','changed','current'].includes(packet?.status)) throw Error('NO_CURRENT_EVIDENCE');
  if (!await authorize({packet,task,model,port})) return {cancelled:true};
  const latest=async()=>unchanged() && isDeepStrictEqual(await api.contextForActiveEditor(),packet) && unchanged();
  if (!await latest()) throw Error('CONTEXT_CHANGED');
  const result=await propose({packet,task,format,model,port,seed,signal,authorized:true});
  const {code,...measure}=result;
  const no={...measure,applied:false};
  if (!code) return no;
  const call=original==='...'?code:original.slice(0,original.indexOf('('))+code.slice(3);
  if (!unchanged() || !await approve(call)) return no;
  if (!await latest()) return {...no,reason:'CONTEXT_CHANGED'};
  const applied=await editor.edit(builder=>builder.replace(range,call));
  return {...measure,applied};
}

module.exports={draft};

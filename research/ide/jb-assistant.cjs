'use strict';
// Test-only bridge. The product JetBrains plugin has no model or network dependency.
const {propose}=require('../../integrations/vscode/assistant.cjs');
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const json=file=>JSON.parse(fs.readFileSync(file,'utf8'));
const sha=data=>createHash('sha256').update(data).digest('hex');
async function main(){
  const [folder,settings,model,rawSeed]=process.argv.slice(2);
  const config=json(settings), seed=Number(rawSeed);
  assert.ok(config.cloudOffMessage && config.disabled && fs.statSync(folder).isDirectory());
  const allowed=new Set(json(path.join(__dirname,'cases.json')).cases.filter(c=>c.category!=='native').map(c=>c.id));
  assert.equal(allowed.size,24);
  const started=Date.now();
  while(allowed.size) {
    if (Date.now()-started>1200_000)throw Error('Exchange timeout');
    if (fs.existsSync(path.join(folder,'STOP')))throw Error('Interrupted');
    for(const id of allowed) {
      const file=path.join(folder,id+'.request.json');
      if (!fs.existsSync(file))continue;
      assert.ok(fs.lstatSync(file).isFile() && fs.statSync(file).size<32768);
      const {key,status,sourceId,example,signature,task}=json(file);
      assert.ok(key===id && task.id===key && task.key===id && sourceId===task.sourceId);
      assert.ok(status==='eligible' || (status==='changed' && example===undefined));
      const packet={key,status,sourceId,evidence:{sourceId,signature},...(example?{example}:{})};
      const proposal=await propose({packet,task,port:config.port,model,seed,format:'map',authorized:true});
      const {code,...counts}=proposal;
      assert.ok(['map','invalid'].includes(counts.action) && counts.requestHash && counts.inputTokens>0);
      assert.ok(!['BAD_USAGE','MODEL_MISMATCH','TIMEOUT','CONTEXT_CHANGED'].includes(counts.reason));
      fs.writeFileSync(path.join(folder,id+'.counts.json'),JSON.stringify({
        id,model,seed,...counts,delivered:!!example,evidence:!!signature,sourceStatus:status,
        requestDigest:sha(fs.readFileSync(file)),proposalDigest:code?sha(code):null,
      }),{flag:'wx'});
      const tmp=path.join(folder,id+'.answer.tmp');
      fs.writeFileSync(tmp,JSON.stringify(code ? {key:id,code} : {key:id,abstain:true}),{flag:'wx'});
      fs.renameSync(tmp,path.join(folder,id+'.response.json'));
      allowed.delete(id);
      console.log('completed',24-allowed.size,'of 24');
    }
    await wait(35);
  }
}
main().catch(()=>{process.stderr.write('IDE exchange failed\n');process.exitCode=1;});

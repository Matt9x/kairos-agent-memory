import { lstatSync,readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { inspectReceipt } from './handoff-receipt-reader.mjs';
import { compareReceiptTime } from './receipt-time-reader.mjs';
import { compareWindow } from './sample-coherence.mjs';

const schema='synthetic-independent-source-sample/v1';
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
export function consumeHandoff(record, expectedProject, input) {
  const inspected=inspectReceipt(record,expectedProject);
  if (inspected.status!=='read') return {state:'rejected',reason:inspected.reason,context:null};
  const historical={decision:inspected.pastDecision,scope:'capture_only',ids:inspected.delivered.map(x=>x.id)};
  const hold=(state,reason)=>({state,reason,historical,context:null});
  if (input?.mode==='history') return hold('history_only','explicit_new_query_required');
  if (input?.mode==='unavailable' && input.reason==='snapshot_unavailable') {
    return hold('current_unverified',input.reason);
  }
  if (input?.mode==='windows') {
    const checked=compareWindow(record,input.fragments,input.witness);
    return {...hold('sample_only',checked.reason),comparison:checked.compared.comparison.state};
  }
  const live=input?.live;
  if (input?.mode!=='fresh' || !live || live.project!==expectedProject
      || live.outcome!=='partial' || !Array.isArray(live.context)) return hold('withheld','fresh_result_required');
  // This fixture's fresh result is supplied by the trusted local caller,
  // never reconstructed from the receipt, note text or an old/source view.
  const compared=compareReceiptTime(record,expectedProject,{schema,project:expectedProject,
    revisions:live.revisions,missing:[]});
  const refs=live.context.map(item=>({id:item.id,refs:item.sources?.map(ref=>({
    sourceId:ref.sourceId,version:ref.sourceVersion,sha256:ref.sourceDigest,
  }))}));
  if (compared.comparison?.state!=='matched_inputs_at_sample' || !same(refs,inspected.delivered)
      || live.context.some(item=>typeof item.statement!=='string'||!item.statement)) {
    return hold('withheld','fresh_result_does_not_match_receipt');
  }
  return {state:'fresh_delivery',reason:inspected.reason,historical,withheld:inspected.withheld,
    context:live.context.map(({id,statement,sources})=>({id,statement,sources}))};
}

if (process.argv[1]===fileURLToPath(import.meta.url)) {
  let out={state:'rejected',reason:'fixture_receipt_unavailable',context:null};
  try {
    const meta=lstatSync('handoff-receipt.json');
    if (meta.isFile()&&meta.size<=8192&&process.argv.length===3) {
      const request=readFileSync(0,'utf8');
      const record=readFileSync('handoff-receipt.json','utf8');
      if (request.length<=16384) out=consumeHandoff(JSON.parse(record),process.argv[2],JSON.parse(request));
    }
  } catch { /* A malformed fixture input does not yield context or echo data. */ }
  console.log(JSON.stringify(out));
  if (out.state==='rejected') process.exitCode=2;
}

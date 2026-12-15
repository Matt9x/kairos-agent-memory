import { createHash } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { inspectReceipt } from './handoff-receipt-reader.mjs';

const schema='synthetic-independent-source-sample/v1';
const sourceIds=['guide','tests'];
const shape=(o,keys)=>o&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).length===keys.length&&keys.every(k=>Object.hasOwn(o,k));
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
function canonicalRevisions(source) {
  if (!shape(source,sourceIds)) return null;
  const cleaned={};
  for (const id of sourceIds) {
    const one=source[id];
    if (!shape(one,['version','sha256'])||!Number.isSafeInteger(one.version)||one.version<1||!hex(one.sha256)) return null;
    cleaned[id]={version:one.version,sha256:one.sha256};
  }
  return cleaned;
}

export function compareReceiptTime(record, expectedProject, independentSample) {
  const history=inspectReceipt(record,expectedProject);
  if (history.status!=='read') return history;
  const result=(state,reason,sourceIds=[])=>({
    status:'read',
    historical:{ project:history.project,scope:'capture_only',decision:history.pastDecision,
      reason:history.reason, deliveredIds:history.delivered.map(x=>x.id), withheldIds:history.withheld },
    comparison:{ state,reason,sourceIds }, currentDecision:null, reuseSavedBody:false,
  });
  if (independentSample===null) return result('unknown_current','no_independent_sample');
  if (!shape(independentSample,['schema','project','revisions','missing'])
      || independentSample.schema!==schema || !Array.isArray(independentSample.missing)
      || new Set(independentSample.missing).size!==independentSample.missing.length
      || !independentSample.missing.every(id=>sourceIds.includes(id))) return result('unknown_current','invalid_sample');
  if (independentSample.project!==expectedProject) return result('unknown_current','sample_project_mismatch');

  const revisions=canonicalRevisions(independentSample.revisions);
  const missing=independentSample.missing;
  if (revisions && missing.length===0) {
    if (history.snapshot) {
      const expected=digest(JSON.stringify(revisions,null,2)+'\n');
      if (expected===history.snapshot) return result('matched_inputs_at_sample','source_fingerprint_matches');
      const changed=[...new Set(history.delivered.flatMap(r=>r.refs).filter(r=>{
        const current=revisions[r.sourceId];
        return current&&current.sha256!==r.sha256;
      }).map(r=>r.sourceId))];
      return result('stale_historical','source_fingerprint_differs',changed);
    }
    if (history.reason==='snapshot_unavailable') {
      const relevant=history.evidence.map(e=>e.sourceId).filter(id=>Object.hasOwn(revisions,id));
      if (relevant.length) return result('stale_historical','previously_missing_input_now_observed',relevant);
    }
    return result('unknown_current','no_comparable_capture');
  }
  if (independentSample.revisions!==null || !missing.length) return result('unknown_current','invalid_sample');
  if (history.reason==='snapshot_unavailable') {
    const documented=history.evidence.map(e=>e.sourceId);
    const observed=documented.filter(id=>missing.includes(id));
    if (observed.length===documented.length) return result('recorded_gap_still_observed','missing_input_at_sample',observed);
  }
  return result('unknown_current','incomplete_current_sample',missing);
}

if (process.argv[1]===fileURLToPath(import.meta.url)) {
  let out={status:'invalid',reason:'receipt_unavailable'};
  try {
    const file=new URL('./handoff-receipt.json',import.meta.url), meta=lstatSync(file);
    if (meta.isFile()&&meta.size<=8192&&process.argv.length===3) {
      const bytes=readFileSync(file);
      const sample=readFileSync(0,'utf8');
      let independentlySupplied=null;
      if (sample.trim()) {
        try { independentlySupplied=sample.length<=4096 ? JSON.parse(sample) : false; }
        catch { independentlySupplied=false; }
      }
      if (bytes.length===meta.size) out=compareReceiptTime(JSON.parse(bytes),process.argv[2],independentlySupplied);
    }
  } catch { /* A malformed local receipt is not a current observation. */ }
  console.log(JSON.stringify(out));
  if (out.status==='invalid') process.exitCode=2;
}

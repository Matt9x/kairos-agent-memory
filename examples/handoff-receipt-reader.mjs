import { lstatSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const idOK=x=>typeof x==='string'&&/^[a-z][a-z0-9-]{0,63}$/.test(x);
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const shape=(o,keys)=>o&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).length===keys.length&&keys.every(k=>Object.hasOwn(o,k));
const array=(a,fn)=>Array.isArray(a)&&a.length<=8&&a.every(fn);
const unique=list=>new Set(list).size===list.length;
const reference=r=>shape(r,['sourceId','version','sha256'])&&idOK(r.sourceId)&&idOK(r.version)&&hex(r.sha256);
const actions={
  upstream_empty:['empty','new_query_in_project'],
  snapshot_unavailable:['withheld','restore_source_then_requery'],
  source_mismatch:['withheld','verify_coherent_release_then_requery'],
  source_ref_changed:['partial','recheck_changed_source_before_requery'],
};

// Classification of a past handoff, not authority to reuse its content.
export function inspectReceipt(record, expectedProject) {
  const fail=reason=>({status:'invalid',reason});
  if (!shape(record,['schema','project','decision','reason','delivered','withheld','evidence','snapshot'])
      || record.schema!=='kairos-example-handoff-receipt/v1') return fail('receipt_shape');
  if (!idOK(expectedProject) || record.project!==expectedProject) return fail('project_mismatch');
  const mode = Object.hasOwn(actions,record.reason) ? actions[record.reason] : null;
  if (!mode || record.decision!==mode[0]) return fail('decision_mismatch');
  if (!array(record.delivered,x=>shape(x,['id','refs'])&&idOK(x.id)&&array(x.refs,reference)&&x.refs.length>0&&unique(x.refs.map(r=>r.sourceId)))
      || !array(record.withheld,idOK)
      || !array(record.evidence,e=>shape(e,['sourceId','expected','observed'])&&idOK(e.sourceId)
        && [e.expected,e.observed].every(v=>v===null||(reference(v)&&v.sourceId===e.sourceId)))
      || (record.snapshot!==null&&!hex(record.snapshot))
      || !unique([...record.delivered.map(r=>r.id),...record.withheld])
      || !unique(record.evidence.map(e=>e.sourceId))) return fail('receipt_shape');
  const {delivered,withheld,evidence,snapshot}=record;
  if (record.decision==='empty') {
    if (delivered.length||withheld.length||evidence.length||snapshot===null) return fail('decision_mismatch');
  } else {
    if (!withheld.length || !evidence.length) return fail('decision_mismatch');
    if (record.decision==='partial' ? !delivered.length||snapshot===null : delivered.length||snapshot!==null) {
      return fail('decision_mismatch');
    }
    if (record.reason==='snapshot_unavailable' ? evidence.some(e=>e.observed!==null)
      : evidence.some(e=>!e.expected||!e.observed||e.expected.sha256===e.observed.sha256)) return fail('evidence_mismatch');
  }
  return {status:'read',project:expectedProject,pastDecision:record.decision,
    reason:record.reason,delivered,withheld,evidence,snapshot,
    next:{kind:mode[1],project:expectedProject,sourceIds:evidence.map(e=>e.sourceId)},reuseSavedBody:false};
}

if (process.argv[1]===fileURLToPath(import.meta.url)) {
  let report={status:'invalid',reason:'receipt_unavailable'};
  try {
    const file=new URL('./handoff-receipt.json',import.meta.url), meta=lstatSync(file);
    if (meta.isFile() && meta.size<=8192) {
      const bytes=readFileSync(file);
      if (bytes.length===meta.size && process.argv.length===3) {
        report=inspectReceipt(JSON.parse(bytes),process.argv[2]);
      }
    }
  } catch { /* Keep the failure reason fixed; never echo file content. */ }
  console.log(JSON.stringify(report));
  if (report.status!=='read') process.exitCode=2;
}

// Researcher-only entry point. A blank or unconfirmed return never opens any follow-up data.
import { resolve } from 'node:path';
import { readFileSync, statSync } from 'node:fs';
import { here, safeFile, sha } from './old.mjs';
import { validate, tally, requireField } from './schema.mjs';

const [input, flag, sealed, cache] = process.argv.slice(2);
requireField(input && (!flag || (flag === '--sealed' && sealed && cache && process.argv.length === 6)),
  'Supply a response JSON. Only a verified, separately frozen human return can use --sealed SHA256 CACHE.');
const index = JSON.parse(safeFile(here,'forms/index.json','b341c26e9a743963d2349b5dee7e7fcf4c30fdb810e7e0ab44915d8c8105ac04'));
requireField(statSync(input).size <= 8*1024*1024, '答卷文件过大。');
const bytes = readFileSync(input);
let response;
try { response = JSON.parse(bytes); } catch { throw new Error('Invalid response JSON'); }
const rows = validate(index,response), coverage = tally(index,rows);
const output = {
  schema: 'kairos/lexical-b-response-check/1', scope:response.scope, responseSha256:sha(bytes), coverage,
  identityVerifiedByScript:false, humanComparison:null, humanCurrentTruth:null,
  status:coverage.recorded?'unconfirmed-return':'no-human-responses',
};
if (flag) requireField(sealed.toLowerCase()===output.responseSha256,'Answer digest differs from the supplied receipt');
if (coverage.recorded && flag) {
  const {compare} = await import('./researcher.mjs');
  const result = await compare(rows,resolve(cache));
  output.status = result.paired ? 'conditional-on-external-reviewer-verification' : 'no-comparable-returns';
  output.screening = result.screening;
  output.humanComparison = result.paired ? result : null;
}
console.log(JSON.stringify(output,null,2));

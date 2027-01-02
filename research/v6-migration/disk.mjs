/** Replay fixed synthetic programs only. No CLI argument supplies executable sample text.
 * Use trusted local test builds. The output directory must be private.
 * node disk.mjs FINAL/dist PRIVATE/new-report.json [EARLIER/dist]
 */
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runInNewContext } from 'node:vm';

assert.ok([4,5].includes(process.argv.length));
const build = resolve(process.argv[2]);
const output = resolve(process.argv[3]);
assert.ok(!existsSync(output), 'new output required');
const { WorkspaceMemoryService } = await import(pathToFileURL(join(build, 'workspace/memoryService.js')));
const { BUILTIN_JS_CALLABLE_BOUNDARY_VERSION: version, builtinSymbolExtractor: extractor } =
  await import(pathToFileURL(join(build, 'code-provenance/symbolResolver.js')));
assert.ok(['kairos-js-callable-v5', 'kairos-js-callable-v6'].includes(version));
let SeedService=WorkspaceMemoryService;
if (process.argv[4]) {
  const earlier=resolve(process.argv[4]);
  const {BUILTIN_JS_CALLABLE_BOUNDARY_VERSION: old}=await import(pathToFileURL(join(earlier,'code-provenance/symbolResolver.js')));
  assert.equal(old,'kairos-js-callable-v5');
  assert.equal(version,'kairos-js-callable-v6');
  SeedService=(await import(pathToFileURL(join(earlier,'workspace/memoryService.js')))).WorkspaceMemoryService;
}
const cases=[
  'var spare, quota = () => 5;',
  'var spare, extra, quota = () => 5;',
  'var {quota} = {quota: () => 5};',
  'var [{x:quota}] = [{x: () => 5}];',
  'var spare, {quota} = {quota: () => 5};',
  'var [spare] = [1], quota = () => 5;',
  'var {nested: {x: quota = () => 5}} = {nested:{}};',
  'var {first, ...quota} = {first: 1};',
  'quota',
  '"quota"',
  'quota\nextra() {return 1;}',
  'quota\nextra = () => 1;',
];
const rows=[];
const root=mkdtempSync(join(dirname(output),'replay-'));
process.env.GIT_CEILING_DIRECTORIES=root;
for(const [index,edit] of cases.entries()){
  const field=index>=8;
  const key=field?'A.quota':'quota';
  const old=field?'class A { quota(){return 3;} }':'var quota = () => 3;';
  const prefix='function beside(){return 7;}\n';
  const next=field?old.slice(0,-1)+'\n'+edit+'\n}':old+'\n'+edit;
  const check=field?'typeof new A().quota==="function"&&new A().quota()===3':'typeof quota==="function"&&quota()===3';
  const truth=text=>runInNewContext(prefix+text+'\n;('+check+')',{},{timeout:500});
  const oldTruth=truth(old),newTruth=truth(next);
  assert.ok(oldTruth && !newTruth);
  const home=join(root,'case-'+index),repo=join(home,'project'),dbPath=join(home,'proof.sqlite');
  mkdirSync(repo,{recursive:true});
  const file=join(repo,'policy.js');
  writeFileSync(file,prefix+old);
  const fresh=()=>new WorkspaceMemoryService({repoRoot:repo,dbPath,requireReview:true});
  let service=new SeedService({repoRoot:repo,dbPath,requireReview:true});
  const claim={claimId:'limit',statement:'guardexample quota returns three',sources:['symbol:policy.js#'+key]};
  await service.remember(claim);
  await service.remember({claimId:'stable',statement:'guardexample beside returns seven',sources:['symbol:policy.js#beside']});
  const stamp=await service.reconcile({...claim,mode:'review'});
  service.close();
  writeFileSync(file,prefix+next);
  service=fresh();
  const after=await service.recall({query:'guardexample'});
  const exits=new Set(after.hits.map(hit=>hit.claimId));
  let result;
  try{result=(await service.reconcile({...claim,mode:'refresh',reviewId:stamp.reviewId,commandId:'confirm'})).reviewBound;}
  catch(err){result=err.code??'ERR';}
  const reviewCount=service.store.readClaimReviews(service.scopeId,claim.claimId).length;
  service.close();
  const ids=extractor.listSymbols('policy.js',prefix+next);
  rows.push({edit,oldTruth,newTruth,oldClaimHit:exits.has('limit'),stable:exits.has('stable'),review:result,reviewCount,ids});
}
const report={version,rows};
if(process.argv[4])report.seedVersion='kairos-js-callable-v5';
writeFileSync(output,JSON.stringify(report,null,2)+'\n',{flag:'wx'});
console.log(version,rows.length, 'old truth',rows.filter(r=>r.oldTruth).length,'new false',rows.filter(r=>!r.newTruth).length,'oldHit',rows.filter(r=>r.oldClaimHit).length, 'oldReviewAccepted',rows.filter(r=>r.review===true).length,'neighbor',rows.filter(r=>r.stable).length);

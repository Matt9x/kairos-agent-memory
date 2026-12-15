import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { capture, captureLookup, loadSourceReplay, page } from './build.mjs';

const root = fileURLToPath(new URL('../../',import.meta.url));
const hash = bytes=>createHash('sha256').update(bytes).digest('hex');
const json = value=>JSON.stringify(value,null,2)+'\n';
const refs = [
  {id:'source-lab',file:'Kairos-Source-Lab.html',kind:'offline-replay',
    referenceRevision:'70cc9f74096eaa79e2e975baab30287be379aa0a',
    command:'node examples/recovery/build.mjs --source-lab',
    sha256:'98f5003f2c9fa9d76c432effec89ca681998d18a8bff0875898a49a68f2cd167'},
  {id:'external-caller',file:'Kairos-External-Caller.json',kind:'local-synthetic-example',
    referenceRevision:'5e0734cdf0d1b1693023830dabefa4f8719afdc1',
    command:'node examples/external-caller.mjs',
    sha256:'34a0cd97173740abcbdf8883f78a25d69b988ed735fa017c892b12130e472881'},
  {id:'review-15',file:'Kairos-Review-15.json',kind:'frozen-output-review',
    referenceRevision:'a8eeeedac4f0147343b6a9291d5887c001cb04c3',
    command:'node evaluation/review.mjs all --json',
    sha256:'fa754ca2d1e1191ae92d2e5daf9e7cba18d24f5f9a4934268bd836dbd0fc187e'},
];
const olderLab = {
  referenceRevision:'6028e36d32259f38e8f62ab81fe4556be7b616c0',
  sha256:'d943ea30984244e3ff514d42dd6a3c4b2a3786a33361a9a594b67c97cb94b68b',
};
const about = [
  'Kairos source lab kit (local, offline)', '',
  'Open Kairos-Source-Lab.html directly. The Sources chapter replays three captured changes.',
  'Kairos-External-Caller.json records the synthetic Node app retaining only its tests note at expiry.',
  'Kairos-Review-15.json is a separate report: its Lab item checks the older two-chapter Lab.',
  'The newer Sources chapter is pinned separately in manifest.json.', '',
  'manifest.json names the export checkout and each artifact’s separate reference revision.',
  'SHA256SUMS lists exact bytes for the six named kit members. From this folder, use',
  'sha256sum -c SHA256SUMS where available, or compare each saved file with the listed SHA-256.',
  'Trust the reference separately. These local records do not authenticate a producer, prove',
  'freshness or assert a release. Reproduce with the exact commands recorded in manifest.json.',
  'No source checkout, .git directory, credentials or developer records are in this kit.', '',
].join('\n');
function git(args) {
  return execFileSync('git',['--no-optional-locks',...args],{
    cwd:root,encoding:'utf8',timeout:5000,maxBuffer:65536,
  }).trim();
}
function cleanCheckout() {
  assert.equal(realpathSync(git(['rev-parse','--show-toplevel'])),realpathSync(root));
  if (git(['status','--porcelain=v1','--untracked-files=normal'])) throw new Error('Export requires a clean Git checkout.');
  const revision=git(['rev-parse','HEAD']);
  assert.match(revision,/^[a-f0-9]{40}$/,'Expected a full checkout revision');
  return revision;
}
function run(argv) {
  return execFileSync(process.execPath,argv,{cwd:root,timeout:20000,maxBuffer:1024*1024});
}

export function packageMembers(checkoutRevision,payloads,license) {
  assert.match(checkoutRevision,/^[a-f0-9]{40}$/);
  assert.equal(payloads.length,refs.length);
  const members=new Map();
  const artifacts=refs.map(({file,sha256,...meta},i)=>{
    const bytes=payloads[i];
    assert.equal(hash(bytes),sha256,'Frozen output mismatch: '+file);
    members.set(file,bytes);
    return {...meta,file,sha256,bytes:Buffer.byteLength(bytes)};
  });
  const review=JSON.parse(payloads[2]);
  assert.equal(review.matched,15);
  assert.equal(review.total,15);
  const lab=review.checks.find(x=>x.id==='lab');
  assert.equal(lab.revision,olderLab.referenceRevision);
  assert.equal(lab.expected,olderLab.sha256);
  const manifest={schema:'kairos-offline-source-lab-kit/v1',checkoutRevision,artifacts,olderLabInReview:olderLab,
    claim:'local preview only; not a signed or published release'};
  members.set('manifest.json',json(manifest));
  members.set('README.txt',about);
  members.set('LICENSE',license);
  members.set('SHA256SUMS',[...members.keys()].sort().map(name=>hash(members.get(name))+'  '+name).join('\n')+'\n');
  return members;
}

async function exportKit() {
  const revision=cleanCheckout();
  const dist=join(root,'dist');
  try {
    if (!lstatSync(dist).isDirectory()) throw new Error('Expected a regular dist directory.');
  } catch (error) {
    if (error.code!=='ENOENT') throw error;
  }
  const target=join(dist,'kairos-source-lab-kit');
  try { lstatSync(target); throw new Error('The kit already exists; keep or move it before a new export.'); }
  catch (error) { if (error.code!=='ENOENT') throw error; }
  const html=page(await capture(),await captureLookup(),loadSourceReplay());
  const members=packageMembers(revision,[
    html,run(['examples/external-caller.mjs']),run(['evaluation/review.mjs','all','--json']),
  ],readFileSync(join(root,'LICENSE')));
  assert.equal(cleanCheckout(),revision,'Checkout changed during export');
  mkdirSync(dist,{recursive:true});
  mkdirSync(target); // no overwriting or merging a previous kit
  for (const [name,bytes] of members) writeFileSync(join(target,name),bytes,{flag:'wx'});
  console.log('dist/kairos-source-lab-kit/');
}

if (process.argv[1]===fileURLToPath(import.meta.url)) {
  if (process.argv.length!==2) {
    console.error('Usage: node examples/recovery/export-source-lab.mjs');
    process.exitCode=1;
  } else {
    try { await exportKit(); }
    catch (error) { console.error(error.message);process.exitCode=1; }
  }
}

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { lstatSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { applyMemoryCommand } from '../src/features/memory/memoryCore.mjs';
import { recallRanked } from './ranked-recall.mjs';

export const fixture = JSON.parse(readFileSync(new URL('./coherent-read-cases.json', import.meta.url)));
const { scope: relationshipId, files, publications } = fixture;
const kinds = ['guide', 'swatch'];
const now = '2026-09-15T00:00:00.000Z';
const version = x => 'r' + x;
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const ref = generation => publications.find(item => item.generation === generation);

export function prepare(directory, { start, manifest }) {
  const publication = ref(start);
  for (const name of kinds) writeFileSync(join(directory, files[name]), publication.texts[name], { flag:'wx', mode:0o600 });
  if (manifest !== 'missing') {
    writeFileSync(join(directory,files.manifest),
      manifest === 'edited' ? fixture.unrecognizedManifest : publication.manifest, { flag:'wx', mode:0o600 });
  }
}

function read(kind) {
  const path = files[kind];
  try {
    const f = lstatSync(path);
    if (!f.isFile() || f.size > 4096) return { status: 'unavailable', reason:'not-a-small-regular-file' };
    const bytes = readFileSync(path);
    return { status:'read', sha256:hash(bytes), content:bytes.toString('utf8') };
  } catch (error) {
    return { status:'unavailable', reason:error?.code ?? 'read_error' };
  }
}

function approvedFixture() {
  // Register independently approved synthetic notes for both releases.
  // Nothing read from the working directory can confirm a note.
  const relationships = [{ id:relationshipId, state:'active' }];
  return publications.flatMap(({ generation, texts, sourceSHA256 }) => {
    const sources = kinds.map(id => ({
      id, relationshipId, sourceVersion:version(generation), sourceDigest:sourceSHA256[id], visibility:'active',
    }));
    const claims = kinds.map(id => ({
      id:id + '-' + generation, relationshipId, status:'candidate', visibility:'active',
      sourceVersion:'claim-' + generation, statement:texts[id].trim(),
      sources:[{ sourceId:id, sourceVersion:version(generation), sourceDigest:sourceSHA256[id] }],
      createdAt:now, updatedAt:now,
    }));
    return claims.reduce((s, c) => applyMemoryCommand(s,{
      relationshipId, claimId:c.id, kind:'confirm', now,
    }), { relationships, sources, claims }).claims;
  });
}

function readIndependently(first, second) {
  const claims = approvedFixture();
  const sources = [first, second].flatMap((note, p) => {
    if (note.status !== 'read') return [];
    const id = kinds[p];
    const known = publications.find(x => x.sourceSHA256[id] === note.sha256);
    return [{ id, relationshipId, content:note.content,
      sourceVersion:known ? version(known.generation) : 'unpublished', sourceDigest:note.sha256, visibility:'active' }];
  });
  const ranked = recallRanked({ relationships:[{id:relationshipId, state:'active'}], sources, claims },
    claims.map(c => ({metadata:{claimId:c.id}})), {relationshipId, now, limit:2, candidateBudget:4});
  const items = ranked.items.map(p => ({
    ...p, refs:claims.find(c => c.id === p.id).sources,
  }));
  return { examined:ranked.examined, outcome:ranked.outcome, items };
}

export function bindSample({ before, after, guide, swatch }, pins, plain) {
  const hold = (reason, mismatch = null) => ({ decision:'withheld', evidence:'unknown', generation:null, reason, mismatch, items:null });
  if (!Array.isArray(pins) || !pins.length) return hold('no_authority');
  if (before.status !== 'read' || after.status !== 'read') return hold('manifest_unavailable');
  const begin = pins.find(row => row.manifestSHA256 === before.sha256);
  const end = pins.find(row => row.manifestSHA256 === after.sha256);
  if (!begin || !end) return hold('manifest_unrecognized');
  if (before.sha256 !== after.sha256) return hold('manifest_changed');
  if ([guide,swatch].some(row => row.status !== 'read')) return hold('source_unavailable');
  const samples = { guide,swatch };
  const mismatch = kinds.filter(kind => samples[kind].sha256 !== begin.sourceSHA256[kind]);
  if (mismatch.length) return hold('source_mismatch',mismatch);
  // Join only an eligibility result that cites these exact source bytes.
  const eligible = plain.items.length === kinds.length && kinds.every(kind => {
    const item = plain.items.find(row => row.id === kind + '-' + begin.generation);
    const ref = item?.refs?.[0];
    return item?.refs?.length === 1 && ref?.sourceId === kind
      && ref.sourceVersion === version(begin.generation) && ref.sourceDigest === samples[kind].sha256;
  });
  if (!eligible) return hold('read_not_eligible');
  return { decision:'assembled', evidence:'matched_sample', generation:begin.generation,
    reason:'manifest_matches', mismatch:[], items:plain.items };
}

function action(mode) {
  function write(kind, content) {
    writeFileSync(files[kind],content);
    return { kind, sha256:hash(readFileSync(files[kind])) };
  }
  const newRelease = ref(42);
  switch (mode) {
    case 'none': return [];
    case 'swatch-42': return [write('swatch',newRelease.texts.swatch)];
    case 'publish-42': return [
      write('guide',newRelease.texts.guide),write('swatch',newRelease.texts.swatch),write('manifest',newRelease.manifest),
    ];
    case 'manifest-42': return [write('manifest',newRelease.manifest)];
    case 'draft-swatch': return [write('swatch',fixture.draft)];
    case 'remove-swatch':
      unlinkSync(files.swatch);
      return [{ kind:'swatch', sha256:null }];
    default: throw new Error('Unknown synthetic publication step');
  }
}

async function worker(role) {
  assert.equal(dirname(realpathSync(process.cwd())), realpathSync(tmpdir()));
  assert.match(basename(process.cwd()), /^kairos-published-[A-Za-z0-9]{6}$/);
  const [request] = await once(process,'message');
  if (role === 'writer') {
    assert.equal(request.stage,'write');
    const writes = action(request.action);
    process.send({ stage:'writes-complete', writes }, () => process.disconnect());
  } else if (role === 'reader') {
    assert.equal(request.stage,'begin');
    const before = read('manifest');
    const guide = read('guide');
    const proceed = once(process,'message');
    process.send({ stage:'left-read', manifestSHA256:before.sha256 ?? null, guideSHA256:guide.sha256 ?? null });
    const [resume] = await proceed;
    assert.equal(resume.stage,'continue');
    const swatch = read('swatch');
    const after = read('manifest');
    const observed = { before, guide, swatch, after };
    const plain = readIndependently(guide,swatch);
    const bound = bindSample(observed,request.pins,plain);
    process.send({ stage:'right-read', observed, plain, bound }, () => process.disconnect());
  } else {
    throw new Error('Unknown synthetic reader role');
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (!process.send) {
    console.error('Run node examples/coherent-read.mjs.');
    process.exitCode = 1;
  } else await worker(process.argv[2]);
}

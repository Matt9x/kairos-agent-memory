import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildMemoryIndex, searchMemory } from '../src/features/memory/memoryCore.mjs';
import { fixtureReview, fixtureState, originals } from './file-replay.mjs';
import { scan } from './project-files.mjs';

const names = Object.keys(originals);
const read = { relationshipId: 'file-demo', now: '2026-09-15T00:00:00.000Z', limit: 3 };
const queries = ['project', 'port 3000', 'port 8080', 'prettier', 'biome'];

// Only for the fixed single-writer fixture. A successful scan records all
// three names, including an explicit null digest for an observed absence.
function completeRows(revisions) {
  return revisions && Object.keys(revisions).length === names.length && names.every(name => {
    const row = revisions[name];
    return Number.isSafeInteger(row?.version) && row.version > 0
      && (row.sha256 === null || /^[a-f0-9]{64}$/.test(row.sha256));
  });
}

function manifest(snapshot, revisions) {
  if (!completeRows(revisions)) return null;
  const files = new Map(snapshot.sources.map(s => [s.id, s]));
  if (files.size !== snapshot.sources.length || [...files.keys()].some(id => !names.includes(id))) return null;
  for (const name of names) {
    const row = revisions[name];
    const source = files.get(name);
    const matches = source ? source.sourceVersion === 'v' + row.version && source.sourceDigest === row.sha256
      : row.sha256 === null;
    if (!matches) return null;
  }
  return structuredClone(revisions);
}

// A hint list is not evidence of completeness. Compare it with both scans.
// On an unknown range, rebuild from the current snapshot, never a partial scan.
export function refreshIndex(previous, snapshot, revisions, hints) {
  const current = manifest(snapshot, revisions);
  const prior = previous?.revisions;
  const changed = completeRows(prior) && current ? names.filter(name =>
    prior[name].version !== current[name].version || prior[name].sha256 !== current[name].sha256) : null;
  const complete = changed && previous.index instanceof Map && previous.refs instanceof Map
    && Array.isArray(hints) && hints.length === changed.length && changed.every(id => hints.includes(id));
  const mode = !previous ? 'initial' : complete ? 'incremental' : 'rebuild';
  const refs = new Map(snapshot.claims.map(c => [c.id, JSON.stringify(c.sources.map(r => r.sourceId))]));
  const dirty = !complete ? snapshot.claims : snapshot.claims.filter(claim => {
    const old = previous.index.get(claim.id);
    return !old || old.statement !== claim.statement || old.sourceVersion !== claim.sourceVersion
      || old.sourceDigest !== (claim.sourceDigest ?? null) || previous.refs.get(claim.id) !== refs.get(claim.id)
      || claim.sources.some(r => changed.includes(r.sourceId));
  });
  const parsed = buildMemoryIndex({ ...snapshot, claims: dirty });
  const index = new Map(snapshot.claims.map(({ id }) => [id, parsed.get(id) ?? previous.index.get(id)]));
  return { cache: { index, refs, revisions: current }, mode, changed, parsed: [...parsed.keys()] };
}

function search(index, snapshot) {
  return Object.fromEntries(queries.map(query => [query, searchMemory(index, snapshot, { ...read, query })]));
}
const ids = hits => Object.fromEntries(Object.entries(hits).map(([q, rows]) => [q, rows.map(r => r.claimId)]));

export function replayIndex() {
  const dir = mkdtempSync(join(tmpdir(), 'kairos-index-'));
  const put = (name, content, flag = 'wx') => writeFileSync(join(dir, name), content, { flag });
  const steps = [];
  let selection, previous, fileOnly, droppedEvent, current;
  function check(event, hints, review = 'Old refs') {
    // Fail the whole step if a listed source cannot be verified. Scan counters
    // are not updated until the read and both comparisons have succeeded.
    const { sources, revisions } = scan(dir, read.relationshipId, previous?.revisions);
    const state = selection ?? fixtureState(sources);
    const next = fixtureReview(state, sources, review);
    const snapshot = { ...next.selection, sources };
    const { cache, mode, changed, parsed } = refreshIndex(previous, snapshot, revisions, hints);
    const full = buildMemoryIndex(snapshot);
    const expected = search(full, snapshot);
    const result = search(cache.index, snapshot);
    assert.deepEqual(cache.index, full, event + ': index mismatch');
    assert.deepEqual(result, expected, event + ': search mismatch');
    if (event === 'Remove style') {
      // Same complete source view but the host lost its only notification.
      const lost = refreshIndex(previous, snapshot, revisions, []);
      assert.deepEqual(lost.cache.index, full);
      const matches = search(lost.cache.index, snapshot);
      assert.deepEqual(matches, expected);
      droppedEvent = { event, hints: [], changed: lost.changed, mode: lost.mode, parsed: lost.parsed, hits: ids(matches) };
    }
    if (event === 'Restore style') fileOnly = cache.index;
    steps.push({
      event, hints, changed, revisions, filesRead: sources.map(s => s.id), commands: next.commands,
      claims: snapshot.claims.map(({ id, status, statement, sources }) => ({ id, status, statement, sources })),
      refresh: { mode, parsed, hits: ids(result) }, full: { parsed: [...full.keys()], hits: ids(expected) },
    });
    selection = next.selection;
    previous = cache;
    current = snapshot;
  }
  try {
    for (const [name, content] of Object.entries(originals)) put(name, content);
    check('Import', names);
    put('port.txt', 'Project: use port 8080.\n', 'w');
    check('Edit port', ['port.txt']);
    unlinkSync(join(dir, 'style.txt'));
    check('Remove style', ['style.txt']);
    put('style.txt', 'Project: format with Biome.\n');
    check('Restore style', ['style.txt']);
    for (const step of ['Rebind both', 'Confirm port', 'Confirm style']) check(step, [], step);

    // No more files changed after restoration. A file-events-only cache
    // misses the claim edits, even once both notes have been confirmed.
    const fileHintsOnly = ids(search(fileOnly, current));
    return { fixture: 'synthetic-file-index/v1', read, queries, steps, droppedEvent, fileHintsOnly };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function print({ steps, droppedEvent, fileHintsOnly }) {
  console.log('Step          | Files read | Indexed / full | Project hits');
  for (const { event, filesRead, refresh, full } of steps) {
    const parsed = refresh.parsed.length + ' / ' + full.parsed.length;
    console.log([event.padEnd(13), String(filesRead.length).padEnd(10), parsed.padEnd(14), refresh.hits.project.join(', ')].join(' | '));
  }
  console.log('Lost deletion hint: ' + droppedEvent.mode + ' (' + droppedEvent.parsed.length + ' notes).');
  console.log('With file hints alone, final hits: ' + fileHintsOnly.project.join(', ') + '.');
  console.log('Counts are indexed claims, not timings. All present files were scanned. Use --json for details.');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const result = replayIndex();
  if (process.argv.includes('--json')) console.log(JSON.stringify(result, null, 2));
  else print(result);
}

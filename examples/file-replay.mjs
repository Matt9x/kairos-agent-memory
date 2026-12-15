import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  applyMemoryCommand, buildMemoryIndex, searchMemory,
} from '../src/features/memory/memoryCore.mjs';
import { scan } from './project-files.mjs';

export const originals = Object.freeze({
  'port.txt': 'Project: use port 3000.\n',
  'style.txt': 'Project: format with Prettier.\n',
  'tests.txt': 'Project: test with Vitest.\n',
});
const relationshipId = 'file-demo';
const now = '2026-09-15T00:00:00.000Z';
const options = { relationshipId, now, candidateBudget: 3, limit: 3 };
const query = 'project';
const reader = fileURLToPath(new URL('./project-files.mjs', import.meta.url));

export function fixtureState(sources) {
  // Explicitly confirm these generated lines only. No automatic trust in user files.
  const claims = sources.map(({ id, content, sourceVersion, sourceDigest }) => ({
    id: basename(id, '.txt'), relationshipId, statement: content.trim(),
    sources: [{ sourceId: id, sourceVersion, sourceDigest }],
    sourceVersion: 'claim-1', sourceDigest: null, status: 'candidate',
    visibility: 'active', createdAt: now, updatedAt: now,
  }));
  const relationships = [{ id: relationshipId, state: 'active' }];
  let state = { claims, relationships, sources };
  for (const { id } of claims) {
    state = applyMemoryCommand(state, { relationshipId, now, kind: 'confirm', claimId: id });
  }
  return state;
}

export function fixtureSelection(sources) {
  const state = fixtureState(sources);
  const { relationships } = state;
  const hits = searchMemory(buildMemoryIndex(state), state, { relationshipId, now, query })
    .map(({ claimId }) => ({ metadata: { claimId } }));
  // A private fixture, not a storage format. No cached source rows or lexical index.
  return { claims: state.claims, relationships, hits, options };
}

function readCurrent(directory, previous) {
  return JSON.parse(execFileSync(process.execPath, [reader, '--fixture-reader'], {
    cwd: directory, encoding: 'utf8', input: JSON.stringify(previous),
  }));
}

// A script for the generated fixture, not an approval service. Rebinding and
// confirming are distinct commands, and each confirmation names just one claim.
export function fixtureReview(selection, sources, action) {
  const { claims, relationships } = selection;
  let state = { claims, relationships, sources };
  const commands = [];
  function apply(fields) {
    const command = { relationshipId, now, ...fields };
    state = applyMemoryCommand(state, command);
    commands.push(command);
  }
  if (action === 'Rebind both') {
    for (const claimId of ['port', 'style']) {
      const id = claimId + '.txt';
      const source = sources.find(s => s.id === id);
      if (!source) throw new Error('Cannot rebind missing source: ' + id);
      const { sourceVersion, sourceDigest, content } = source;
      apply({ kind: 'edit', claimId, statement: content.trim(), sourceVersion: 'claim-2',
        sources: [{ sourceId: id, sourceVersion, sourceDigest }] });
    }
  } else if (action === 'Confirm port' || action === 'Confirm style') {
    apply({ kind: 'confirm', claimId: action === 'Confirm port' ? 'port' : 'style' });
  } else if (action !== 'Old refs') {
    throw new Error('Unknown fixture review step');
  }
  return { selection: { ...selection, claims: state.claims }, commands };
}

function recertification(directory, previous) {
  const file = join(directory, 'selection.json');
  const load = () => JSON.parse(readFileSync(file, 'utf8'));
  const steps = [];
  for (const action of ['Old refs', 'Rebind both', 'Confirm port', 'Confirm style']) {
    // Recheck the actual files at decision time, including before each confirmation.
    const { sources, revisions } = scan(directory, relationshipId, previous);
    const { selection, commands } = fixtureReview(load(), sources, action);
    if (commands.length) writeFileSync(file, JSON.stringify(selection));
    const row = readCurrent(directory, revisions);
    previous = row.revisions;
    const { claims, hits } = load();
    steps.push({ action, commands, claims, rankedIds: hits.map(hit => hit.metadata.claimId), ...row });
  }
  return { mode: 'scripted-fixture-only', steps };
}

function printReview({ steps }) {
  console.log('\nScripted fixture only. Each cell shows the claim reference and status.');
  console.log('Step          | port            | style           | Returned IDs');
  for (const { action, claims, ranked } of steps) {
    const cell = id => {
      const claim = claims.find(c => c.id === id);
      return (claim.sources[0].sourceVersion + ' ' + claim.status).padEnd(15);
    };
    console.log([action.padEnd(13), cell('port'), cell('style'), ranked.items.map(i => i.id).join(', ')].join(' | '));
  }
}

export function replay({ recertify = false } = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'kairos-files-'));
  const write = (name, text, flag = 'wx') => writeFileSync(join(directory, name), text, { flag });
  try {
    for (const [name, text] of Object.entries(originals)) write(name, text);
    const initial = scan(directory, relationshipId);
    const selection = fixtureSelection(initial.sources);
    write('selection.json', JSON.stringify(selection));

    const reads = [];
    let previous = initial.revisions;
    function read(event) {
      const row = readCurrent(directory, previous);
      previous = row.revisions;
      reads.push({ event, ...row });
    }
    read('Import');
    write('port.txt', 'Project: use port 8080.\n', 'w');
    read('Edit port');
    unlinkSync(join(directory, 'style.txt'));
    read('Remove style');
    write('port.txt', originals['port.txt'], 'w');
    write('style.txt', originals['style.txt']);
    read('Restore bytes');

    return {
      fixture: 'synthetic-project-files/v1', query, options,
      rankedIds: selection.hits.map(hit => hit.metadata.claimId),
      historical: selection.claims.map(({ id, status, sources }) => ({ id, status, sources })),
      reads,
      ...(recertify ? { review: recertification(directory, previous) } : {}),
    };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const demo = replay({ recertify: process.argv.includes('--recertify') });
  if (process.argv.includes('--json')) {
    console.log(JSON.stringify(demo, null, 2));
  } else {
    console.log('Saved order: ' + demo.rankedIds.join(' > '));
    console.log('Event         | port | style   | tests | Returned IDs');
    for (const { event, revisions, ranked } of demo.reads) {
      const version = id => {
        const row = revisions[id + '.txt'];
        return row.sha256 === null ? 'missing' : 'v' + row.version;
      };
      const ids = ranked.items.map(item => item.id).join(', ');
      console.log([event.padEnd(13), version('port').padEnd(4), version('style').padEnd(7),
        version('tests').padEnd(5), ids].join(' | '));
    }
    if (demo.review) printReview(demo.review);
  }
}

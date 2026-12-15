import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, renameSync, writeFileSync } from 'node:fs';

// Copy this synthetic client into the fixture directory. Names and scope
// are fixed here, not read from a claim, rank, or command-line argument.
export const names = Object.freeze({
  guide: '使用 说明.md', tests: '测试 指南.md', checkpoint: '已存 记忆.json',
});
const ids = ['guide', 'tests'];
const schema = 'synthetic-external-checkpoint/v1';
const relationshipId = 'local-workflow';
const retrievedAt = '2026-09-15T00:00:00.000Z';
const deliveredAt = '2026-09-15T00:00:01.000Z';
const request = { relationshipId, retrievedAt, deliveredAt, ranked: ids };
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const version = n => 'v' + n;
const encoding = value => Buffer.from(JSON.stringify(value) + '\n');
const file = id => new URL(encodeURIComponent(names[id]), import.meta.url);

function read(id, bound) {
  const url = file(id);
  const stat = lstatSync(url);
  if (!stat.isFile() || stat.size > bound) throw new Error('Expected a bounded regular fixture file');
  return readFileSync(url);
}
function observe(previous) {
  // An incomplete read throws before any observation is returned or stored.
  // Only digest differences change the host's observed revision.
  const revisions = {};
  const sources = [];
  for (const id of ids) {
    const bytes = read(id, 4096);
    const sha256 = digest(bytes);
    const past = previous?.[id];
    const n = past ? past.version + Number(past.sha256 !== sha256) : 1;
    if (!Number.isSafeInteger(n)) throw new Error('Observed revision exhausted');
    revisions[id] = { version: n, sha256 };
    sources.push({ id, relationshipId, content: bytes.toString('utf8'),
      sourceVersion: version(n), sourceDigest: sha256, visibility: 'active' });
  }
  return { revisions, sources };
}

function view(queue, sources) {
  return { relationships: queue.relationships, claims: queue.claims, sources };
}

export function initialize({ applyMemoryCommand }) {
  const initial = observe();
  const relationships = [{ id: relationshipId, state: 'active' }];
  const candidates = initial.sources.map(s => ({
    id: s.id, relationshipId, statement: s.content.trim(),
    sources: [{ sourceId: s.id, sourceVersion: s.sourceVersion, sourceDigest: s.sourceDigest }],
    sourceVersion: 'claim-1', sourceDigest: null, status: 'candidate', visibility: 'active',
    createdAt: retrievedAt, updatedAt: retrievedAt,
  }));
  // Only this synthetic bootstrap confirms known fixtures, once.
  const queue = ids.reduce((state, claimId) => applyMemoryCommand(state, {
    relationshipId, claimId, now: retrievedAt, kind: 'confirm',
  }), { relationships, claims: candidates, sources: initial.sources });
  const checkpoint = encoding({ schema, queue, observations: initial.revisions });
  writeFileSync(file('checkpoint'), checkpoint, { flag: 'wx', mode: 0o600 });
  return { checkpointSha256: digest(checkpoint), claims: queue.claims.length };
}

function load(bytes) {
  const state = JSON.parse(bytes);
  const { queue, observations } = state;
  if (state.schema !== schema || queue?.relationships?.length !== 1
      || queue.relationships[0].id !== relationshipId || queue.relationships[0].state !== 'active'
      || queue.claims?.length !== ids.length || queue.sources?.length !== ids.length
      || Object.keys(observations ?? {}).length !== ids.length) throw new Error('Incomplete fixture checkpoint');
  for (const [i, id] of ids.entries()) {
    const claim = queue.claims[i], source = queue.sources[i], seen = observations[id];
    const ref = claim?.sources?.[0];
    if (claim?.id !== id || claim.relationshipId !== relationshipId || claim.status !== 'confirmed'
        || claim.sourceVersion !== 'claim-1' || claim.visibility !== 'active' || claim.sources.length !== 1
        || ref?.sourceId !== id || ref.sourceVersion !== 'v1' || ref.sourceDigest !== source?.sourceDigest
        || source.id !== id || source.relationshipId !== relationshipId || source.sourceVersion !== 'v1'
        || source.visibility !== 'active' || typeof source.content !== 'string'
        || claim.statement !== source.content.trim() || digest(source.content) !== source.sourceDigest
        || !Number.isSafeInteger(seen?.version) || seen.version < 1 || typeof seen.sha256 !== 'string'
        || !/^[a-f0-9]{64}$/.test(seen.sha256)
        || (seen.version === 1 && seen.sha256 !== source.sourceDigest)) throw new Error('Inconsistent fixture checkpoint');
  }
  return state;
}

export function reopen(api, { emptyRanking = false } = {}) {
  let checkpoint, state;
  try {
    checkpoint = read('checkpoint', 16384);
    state = load(checkpoint);
  } catch {
    const before = checkpoint ? digest(checkpoint) : null;
    return { checkpoint: { before, after: before, written: false },
      oldTicket: { outcome: 'unverified', reason: 'checkpoint_invalid', uncheckedCacheIds: null, context: null, blocked: null },
      freshRead: null, observed: null, context: null };
  }
  const before = digest(checkpoint);
  const { queue, observations } = state;
  const readLive = current => observe(current);
  const asSnapshot = live => encoding(view(queue, live.sources));
  if (emptyRanking) {
    const current = readLive(observations);
    const read = api.deliver(api, asSnapshot(current), () => {
      throw new Error('An empty upstream ranking needs no second read');
    }, { ...request, ranked: [] });
    return { read, revisions: current.revisions };
  }
  let live;
  const oldTicket = api.deliver(api, encoding(queue), () => {
    live = readLive(observations);
    return asSnapshot(live);
  }, request);

  // v26 refuses to join different source revisions. Start a new lookup
  // against the verified current source view, with the same ranked IDs
  // and historical claim refs. This cannot approve an edited note.
  let freshRead = null;
  if (oldTicket.reason === 'snapshot_changed' && live) {
    freshRead = api.deliver(api, asSnapshot(live), () => asSnapshot(readLive(live.revisions)), request);
  }
  const final = freshRead ?? oldTicket;
  const accepted = live && final.outcome !== 'unverified';
  const written = Boolean(accepted && ids.some(id => observations[id].sha256 !== live.revisions[id].sha256));
  let after = before;
  if (written) {
    const next = encoding({ ...state, observations: live.revisions });
    const staging = new URL('./checkpoint.proposed.json', import.meta.url);
    writeFileSync(staging, next, { flag: 'wx', mode: 0o600 });
    renameSync(staging, file('checkpoint'));
    after = digest(read('checkpoint', 16384));
  }
  return {
    checkpoint: { before, after, written }, oldTicket, freshRead,
    observed: accepted ? live : null, context: final.context,
  };
}

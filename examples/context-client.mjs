import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

// This host handles one fixed project revision. The launcher binds real Kairos
// exports, not module names or commands supplied by project data.
export function deliver({ recallRanked, clockOrder }, bytes, reread, request) {
  const { relationshipId, retrievedAt, deliveredAt, ranked } = request;
  const check = (snapshot, ids, now) => recallRanked(
    snapshot, ids.map(claimId => ({ metadata: { claimId } })),
    { relationshipId, now, candidateBudget: 2, limit: 2 },
  );
  const trace = { retrievedAt, deliveredAt, uncheckedCacheIds: null };
  const unknown = reason => ({ ...trace, outcome: 'unverified', reason, context: null, blocked: null });
  if (!Buffer.isBuffer(bytes)) return unknown('retrieval_failed');
  let first;
  try {
    first = check(JSON.parse(bytes), ranked, retrievedAt);
  } catch {
    return unknown('retrieval_failed');
  }
  // Negative control: trusting the first check would forward these IDs.
  // Never carry the cached statements into the handoff.
  const ids = first.items.map(item => item.id);
  trace.uncheckedCacheIds = ids;
  if (!ids.length) return { ...trace, outcome: first.outcome, context: [], blocked: [] };
  const order = clockOrder(retrievedAt, deliveredAt);
  if (order !== 'ordered') return unknown('clock_' + order);

  let current;
  try {
    current = reread();
  } catch {
    return unknown('snapshot_unavailable');
  }
  // No cross-revision join in this example. A changed file needs a fresh query.
  if (!Buffer.isBuffer(current)) return unknown('snapshot_unavailable');
  if (!bytes.equals(current)) return unknown('snapshot_changed');
  const snapshot = JSON.parse(current);
  let live;
  try {
    live = check(snapshot, ids, deliveredAt);
  } catch {
    return unknown('recheck_failed');
  }
  const claims = new Map(snapshot.claims.map(c => [c.id, c]));
  const context = live.items.map(item => ({
    ...item, claimVersion: claims.get(item.id).sourceVersion, sources: claims.get(item.id).sources,
  }));
  // Explain removals AFTER selection. Only the clock changes in this fixture;
  // both claims are confirmed and each cites exactly one guide.
  const blocked = ids.filter(id => !context.some(item => item.id === id)).map(id => {
    const [ref] = claims.get(id).sources;
    const source = snapshot.sources.find(s => s.id === ref.sourceId);
    const validUntil = source.validUntil ?? null;
    const expired = clockOrder(validUntil, deliveredAt) === 'ordered';
    return { id, reason: expired ? 'source_expired' : 'ineligible', ...ref, validUntil };
  });
  return { ...trace, outcome: live.outcome, context, blocked };
}

export function run(api) {
  const open = () => readFileSync(new URL('./示例 项目.json', import.meta.url));
  const absent = () => readFileSync(new URL('./absent.json', import.meta.url));
  const bytes = open();
  const relationshipId = 'example-project';
  const retrievedAt = '2026-09-15T00:00:00.000Z';
  const at = '2026-09-15T00:00:01.000Z';
  const both = ['port', 'tests'];
  const read = (ranked, deliveredAt, reread = open) =>
    deliver(api, bytes, reread, { relationshipId, ranked, retrievedAt, deliveredAt });
  return {
    fixture: 'synthetic-external-caller', relationshipId,
    snapshotSHA256: createHash('sha256').update(bytes).digest('hex'),
    atExpiry: read(both, at),
    noHits: read([], at),
    expiredOnly: read(['port'], at),
    missingClock: read(both, null),
    unavailableOnReread: read(both, at, absent),
  };
}

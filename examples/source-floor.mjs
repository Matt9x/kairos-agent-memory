import { recallRanked } from './ranked-recall.mjs';

const valid = n => Number.isSafeInteger(n) && n >= 0;

// One reader per scope. The host, not Kairos, attests that the checkpoint
// survives a restore of the source store. Copy it; never bootstrap from hits.
export function createFloorReader(checkpoint) {
  const { origin, relationshipId, generation } = checkpoint ?? {};
  let unavailable;
  if (checkpoint == null) unavailable = 'missing_checkpoint';
  else if (origin !== 'independent') unavailable = 'not_independent';
  else if (!valid(generation) || typeof relationshipId !== 'string' || !relationshipId.trim()) {
    unavailable = 'invalid_checkpoint';
  }
  let minimum = unavailable ? null : generation;

  return function read(view, hits, options) {
    const hold = reason => ({ decision: 'withheld', reason, minimum, ranked: null });
    if (unavailable) return hold(unavailable);
    if (!view) return hold('missing_view');
    if (view.relationshipId !== relationshipId || options?.relationshipId !== relationshipId) {
      return hold('scope_mismatch');
    }
    const observed = view.generation;
    if (!valid(observed)) return hold('invalid_generation');
    if (observed < minimum) return hold('below_floor');

    // One coherent, validated view supplies both the generation and snapshot.
    // Let malformed requests fail normally. An empty successful read counts.
    const snapshot = view.snapshot;
    if (!snapshot) return hold('missing_view');
    const ranked = recallRanked(snapshot, hits, options);
    // A hit getter may have triggered another read on this reader.
    if (observed < minimum) return hold('below_floor');
    const result = { decision: 'admitted', reason: 'floor_met', minimum, ranked };
    minimum = observed;
    return result;
  };
}

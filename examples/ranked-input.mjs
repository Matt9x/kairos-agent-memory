import { limit, notes, read } from '../evaluation/ranked-window-cases.mjs';
import { currentSnapshot } from '../evaluation/ranked-window-snapshot.mjs';
import { recallRanked } from './ranked-recall.mjs';

const maxBytes = 1024;
const maxIds = 16;

// Validate the entire envelope, including the tail outside the lookup budget.
// Stop on excess bytes even when the sender has not closed the pipe yet.
async function readIds(input) {
  const bytes = Buffer.alloc(maxBytes);
  let used = 0;
  for await (const chunk of input) {
    if (used + chunk.length > maxBytes) throw new RangeError(`Input exceeds ${maxBytes} bytes.`);
    used += chunk.copy(bytes, used);
  }
  let ids;
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, used));
    ids = JSON.parse(text);
  } catch {
    // JSON.parse diagnostics may include untrusted text.
    throw new TypeError('Expected one UTF-8 JSON array of IDs.');
  }
  if (!Array.isArray(ids)) throw new TypeError('Expected one UTF-8 JSON array of IDs.');
  if (ids.length > maxIds) throw new RangeError(`At most ${maxIds} IDs are allowed.`);
  if (!ids.every(id => typeof id === 'string' && /^[a-z][a-z0-9-]{0,31}$/.test(id))) {
    throw new TypeError('Expected short IDs matching [a-z][a-z0-9-]{0,31}.');
  }
  return ids;
}

export async function replayIds(input) {
  const ids = await readIds(input);
  const hits = ids.map(claimId => ({ metadata: { claimId } }));
  const result = recallRanked(currentSnapshot(), hits, { ...read, limit, candidateBudget: 6 });

  // Describe the single adapter read; these labels never select results.
  // In this fixed fixture the only invalidations are v1 -> v2 revisions.
  // Repeats are charged even when the first occurrence was missing or stale.
  const positions = ids.slice(0, result.examined).map((id, index) => {
    if (ids.indexOf(id) !== index) return 'duplicate';
    if (result.items.some(item => item.id === id)) return 'returned';
    const note = notes.find(row => row.id === id);
    if (!note) return 'missing';
    return note.revision !== undefined ? 'stale_reference' : 'over_limit';
  });

  return {
    fixture: 'synthetic-ranked-window', supplied: ids.length,
    unexamined: ids.length - result.examined, positions, result,
  };
}

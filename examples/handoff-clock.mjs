import { assertIsoUtcTimestamp } from '../src/data/localDataCore.mjs';

// Canonical UTC strings with millisecond precision compare in time order.
// A reversed clock is not evidence that the handoff occurred before expiry.
export function clockOrder(start, end) {
  if (start == null || end == null) return 'missing';
  try {
    assertIsoUtcTimestamp(start);
    assertIsoUtcTimestamp(end);
  } catch {
    return 'invalid';
  }
  return end < start ? 'reversed' : 'ordered';
}

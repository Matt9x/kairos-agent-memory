// Diagnostic only. Build with npm run build:test, then run this script in its
// own process. The unchanged scale test still owns its data, timing and checks.
// Wrappers add overhead. Use the uninstrumented test for the latency gate.
import { DatabaseSync } from 'node:sqlite';
import { after } from 'node:test';
import { SqliteMemoryStore } from '../../dist-test/src/storage/sqliteStore.js';
import { report } from './summary.mjs';

const samples = [];
let current;
const store = SqliteMemoryStore.prototype;
const search = store.searchMemory;
store.searchMemory = function (request) {
  current = { total: 0, fts: 0, gate: 0, projection: 0, snapshot: 0, prepare: 0, prepares: 0, candidates: 0 };
  const start = performance.now();
  try {
    return search.call(this, request);
  } finally {
    current.total = performance.now() - start;
    current.evaluate = current.gate - current.projection - current.snapshot;
    samples.push(current);
    current = undefined;
  }
};

for (const [target, method, metric] of [
  [store, 'searchFtsCandidates', 'fts'],
  [store, 'gateCandidates', 'gate'],
  [store, 'loadCandidateProjection', 'projection'],
  [store, 'localSnapshotFromProjection', 'snapshot'],
  [DatabaseSync.prototype, 'prepare', 'prepare'],
]) {
  const original = target[method];
  target[method] = function (...args) {
    if (!current) return original.apply(this, args);
    const start = performance.now();
    const result = original.apply(this, args);
    current[metric] += performance.now() - start;
    if (metric === 'fts') current.candidates += result.length;
    if (metric === 'prepare') current.prepares++;
    return result;
  };
}

// gate contains projection, snapshot and evaluate (remainder). prepare overlaps
// other stages. prepares and candidates are counts. All other values are ms.
after(() => report('SCALE_PROFILE_DIAGNOSTIC', samples));
await import('../../dist-test/tests/sqlite-scale.test.js');

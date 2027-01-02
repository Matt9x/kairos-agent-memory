// Run separately from profile.mjs. Replay after the measured workload, using
// only the synthetic, single-scope database created by the existing scale test.
import assert from 'node:assert/strict';
import { after } from 'node:test';
import { SqliteMemoryStore } from '../../dist-test/src/storage/sqliteStore.js';
import { ftsQueryExpression } from '../../dist-test/src/storage/tokenizer.js';
import { report } from './summary.mjs';

const sql = {
  bm25: 'SELECT claim_id, bm25(claims_fts) AS rank FROM claims_fts WHERE claims_fts MATCH ? AND scope_id = ? ORDER BY rank ASC, claim_id ASC LIMIT ?',
  hidden: "SELECT claim_id, rank FROM claims_fts WHERE claims_fts MATCH ? AND scope_id = ? AND rank MATCH 'bm25()' ORDER BY rank ASC, claim_id ASC LIMIT ?",
  scoped: 'SELECT count(*) AS n FROM claims_fts WHERE claims_fts MATCH ? AND scope_id = ?',
  unscoped: 'SELECT count(*) AS n FROM claims_fts WHERE claims_fts MATCH ?',
};
const names = Object.keys(sql);
const calls = [];
const store = SqliteMemoryStore.prototype;
const originalFts = store.searchFtsCandidates;
store.searchFtsCandidates = function (scope, query, limit) {
  const result = originalFts.call(this, scope, query, limit);
  calls.push({ scope, query, limit, result });
  return result;
};

function compare(db, { scope, query, limit, result }, i) {
  const expression = ftsQueryExpression(query);
  const timings = {}, rows = {};
  for (let j = 0; j < names.length; j++) {
    const name = names[(i + j) % names.length];
    const args = name === 'unscoped' ? [expression]
      : name === 'scoped' ? [expression, scope] : [expression, scope, limit];
    const start = performance.now();
    const hits = db.prepare(sql[name]).all(...args);
    timings[name] = performance.now() - start;
    rows[name] = hits;
  }
  assert.deepEqual(rows.bm25, rows.hidden);
  assert.deepEqual(rows.scoped, rows.unscoped);
  assert.deepEqual(rows.bm25.map(row => ({ claimId: row.claim_id, score: -row.rank, method: 'fts5' })), result);
  timings.delta = timings.hidden - timings.bm25;
  return timings;
}

// The test intentionally ignores close failures. Surface any comparison error
// in a separate assertion so it cannot disappear in that cleanup handler.
let samples, failure;
const originalClose = store.close;
store.close = function () {
  try {
    samples = calls.map((call, i) => compare(this.db, call, i));
  } catch (error) {
    failure = error;
  } finally {
    originalClose.call(this);
  }
};
after(() => {
  if (failure) throw failure;
  assert.ok(samples, 'SQL replay did not run');
  report('SCALE_RANK_DIAGNOSTIC', samples);
});
await import('../../dist-test/tests/sqlite-scale.test.js');

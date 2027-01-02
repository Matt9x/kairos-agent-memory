import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import {
  compareHistoricalFiles, summarizeHistorical, verifiedFile, type HistoricalReplayOptions,
} from '../examples/historical-replay.js';

function fixture(t: TestContext, original: string, updated: string, suggest?: HistoricalReplayOptions['suggest']) {
  const root = mkdtempSync(join(tmpdir(), 'kairos-history-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const [a, b] = ['old', 'new'].map(sub => join(root, sub));
  mkdirSync(a!);
  mkdirSync(b!);
  writeFileSync(join(a!, 'rules.ts'), original);
  writeFileSync(join(b!, 'rules.ts'), updated);
  return { root, result: compareHistoricalFiles(a!, b!, 'rules.ts', suggest) };
}

test('a semantic change can leave a structural claim true and still trigger review', t => {
  const original = 'export function amount() { return 4; }\nexport function cost() { return amount(); }';
  const { result } = fixture(t, original, original.replace('return 4', 'return 8'));
  const row = result.counts!;
  assert.equal(row.cohort, 2);
  assert.equal(row.stillTrue, 2);
  assert.equal(row.flipped, 0);
  assert.equal(row.file.extraReview, 2);
  assert.equal(row.symbol.extraReview, 1);
  assert.equal(row.accepted.extraReview, 2);
  assert.equal(row.referenceEdges, 1);
  assert.equal(row.sharedEdges, 1);
  assert.equal(row.proposedEdges, 1);
  const summary = summarizeHistorical([row, row]);
  assert.deepEqual(summary.symbol.extraReview, { numerator: 2, denominator: 4, rate: 0.5 });
  assert.equal(summary.file.stalePass.rate, null);
  assert.equal(summary.suggestions.coveredSyntacticEdges.rate, 1);
  assert.doesNotMatch(JSON.stringify(result), /amount|cost|return 4|sourceDigest|sourceVersion/);
});

test('name deletion, arity and export changes use independent declaration labels', t => {
  const original = [
    'export function same() { return 12; }',
    'export function gone() { return 12; }',
    'export function changed() { return 12; }',
    'export function local() { return 12; }',
    'export function initiallyNamed() { return 12; }',
  ].join('\n');
  const updated = original.replace('gone()', 'other()').replace('changed()', 'changed(x: number)')
    .replace('export function local', 'function local').replace('function initiallyNamed', 'default function initiallyNamed');
  const { result } = fixture(t, original, updated);
  const row = result.counts!;
  assert.equal(row.cohort, 5);
  assert.equal(row.stillTrue, 1);
  assert.equal(row.flipped, 4);
  assert.equal(row.file.stalePass, 0);
  assert.equal(row.file.extraReview, 1);
  // The digest can omit export syntax. That must not influence the independent truth labels.
  assert.equal(row.symbol.stalePass, row.accepted.stalePass);
});

test('ambiguous declarations, invalid syntax and zero denominators stay visible', t => {
  const old = 'function a() { return 1; }\nfunction b(): string;\nfunction b() { return "one"; }';
  const row = fixture(t, old, 'function a(): number;\nfunction a() { return 1; }').result.counts!;
  assert.equal(row.excludedOldNames, 1);
  assert.equal(row.unknownNew, 1);
  assert.equal(row.flipped, 0);
  assert.equal(row.stillTrue, 0);
  assert.deepEqual(fixture(t, old, 'function a( {').result, { excluded: 'syntax-diagnostics' });
  const summary = summarizeHistorical([row]);
  assert.equal(summary.paired.rate, 0);
  assert.equal(summary.symbol.stalePass.rate, null);
  assert.equal(summary.file.extraReview.rate, null);
  assert.equal(summary.suggestions.matchedProposals.rate, null);
  assert.equal(summarizeHistorical([]).paired.rate, null);
});

test('edge oracle skips nested calls and injected suggestions receive only old code', t => {
  const old = [
    'function hidden() { return 1; }',
    'function unit() { return 1; }',
    'function rate() { const callback = () => hidden(); return unit() + unit(); }',
  ].join('\n');
  let calls = 0;
  const { result } = fixture(t, old, old.replace('hidden() { return 1', 'hidden() { return 12'),
    (id, text) => {
      assert.equal(text, old);
      calls++;
      return id.endsWith('#rate')
        ? { status: 'suggested', suggestedSourceIds: ['symbol:rules.ts#unit', 'symbol:rules.ts#hidden'] }
        : { status: 'abstained', suggestedSourceIds: [], reason: 'unsupported-expression' };
    });
  assert.equal(calls, 3);
  const summary = summarizeHistorical([result.counts!]);
  assert.equal(summary.suggestions.matchedProposals.rate, 0.5);
  assert.equal(summary.suggestions.coveredSyntacticEdges.rate, 1);
  assert.equal(summary.suggestions.abstentions['unsupported-expression'], 2);
});

test('public replay input verification rejects unexpected bytes and escaping paths', t => {
  const original = 'function ok() { return 2; }\r\n';
  const { root } = fixture(t, original, original);
  const digest = createHash('sha256').update(original).digest('hex');
  assert.equal(verifiedFile(root, 'old/rules.ts', digest).toString('utf8'), original);
  assert.throws(() => verifiedFile(root, 'old/rules.ts', 'a'.repeat(64)), /hash mismatch/);
  assert.throws(() => verifiedFile(root, '../rules.ts', digest));
});

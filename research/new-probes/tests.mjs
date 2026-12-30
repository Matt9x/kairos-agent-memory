// Local synthetic fixtures only. No network or upstream imports.
import assert from 'node:assert/strict';
import { test, after } from 'node:test';
import { mkdirSync, mkdtempSync, writeFileSync, unlinkSync, rmdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { HERE, parse, check, hash, checked, selectOld } from './contract.mjs';
import { prepareArms, oldAdvisor, resolver, evaluate } from './gate.mjs';
import { summarize } from './statistics.mjs';
import { subset, blank, audit } from './human.mjs';

const path = 'fixture.ts';
const base = resolve(HERE, 'cache');
mkdirSync(base, { recursive: true });
const folder = mkdtempSync(resolve(base, 'synthetic-'));
const inputs = [];
after(() => {
  for (const file of inputs) { unlinkSync(resolve(file, path)); rmdirSync(file); }
  rmdirSync(folder);
});
function local(text) {
  const root = mkdtempSync(resolve(folder, 'file-'));
  writeFileSync(resolve(root, path), text, { flag: 'wx' });
  inputs.push(root);
  const file = { path, sha256: hash(text) };
  const parsed = parse(path, text);
  return { root, file, parsed, read: parsed && resolver(root, path, text, parsed) };
}

const caller = 'function answer() { return helper(); }';
const helper = 'function helper() { return 3; }';
const source = caller + '\n' + helper + '\nfunction color() { return 42; }';
const old = local(source);
const selected = selectOld(0, [old.file], old.root);
const claim = selected.units.find(u => u.kind === 'primary');
const advice = oldAdvisor(path, source);
const proposal = prepareArms(claim, advice, old.read);

test('old-only source sampling keeps the edge, caller and independent neighbor', () => {
  assert.equal(selected.units.length, 3);
  assert.equal(selected.counts.neighbor, 1);
  assert.equal(check(old.parsed, claim), 'still-true');
  assert.equal(proposal.plan.suggestions.builtin.includesClaimHelper, true);
  assert.equal(proposal.plan.suggestions.compiler.includesClaimHelper, true);
  assert.throws(() => checked(old.root, { path, sha256: 'bad' }), /changed/);
  assert.throws(() => checked(old.root, { path: '../fixture.ts', sha256: 'bad' }));
});

test('a changed helper signature flips the old contract without changing the caller', () => {
  const next = local(caller + '\nfunction helper(input = 3) { return input; }');
  assert.equal(check(next.parsed, claim), 'shape-changed');
  assert.deepEqual(evaluate(proposal.states, next.read).allowed, {
    file: false, symbol: true, builtin: false, compiler: false, reference: false,
  });
});

test('a changed return value alone leaves this narrow structure true', () => {
  const next = local(source.replace('return 3', 'return 8'));
  assert.equal(check(next.parsed, claim), 'still-true');
  assert.deepEqual(evaluate(proposal.states, next.read).allowed, {
    file: false, symbol: true, builtin: false, compiler: false, reference: false,
  });
});

test('an unrelated edit blocks only whole-file binding', () => {
  const next = local(source.replace('return 42', 'return 99'));
  assert.equal(check(next.parsed, claim), 'still-true');
  assert.deepEqual(evaluate(proposal.states, next.read).allowed, {
    file: false, symbol: true, builtin: true, compiler: true, reference: true,
  });
});

test('deletion, missing call, overloads and malformed syntax remain distinct', () => {
  const next = local(caller);
  assert.equal(check(next.parsed, claim), 'missing-helper');
  assert.equal(evaluate(proposal.states, next.read).allowed.reference, false);
  assert.equal(check(parse(path, helper), claim), 'missing-caller');
  assert.equal(check(parse(path, source.replace('helper();', 'helper?.();')), claim), 'missing-direct-call');
  assert.equal(check(parse(path, source.replace('helper();', '(() => helper())();')), claim), 'missing-direct-call');
  assert.equal(check(parse(path, source + '\nfunction helper(a: number): number;'), claim), 'unknown-declaration');
  assert.equal(check(parse(path, 'function broken('), claim), 'unknown-syntax');
  assert.deepEqual(evaluate(proposal.states, () => ({ status: 'wrong-span' })), { excluded: 'next-wrong-span' });
});

test('shape distinguishes async, generator, initialized, destructuring and rest slots', () => {
  const other = local(caller + '\nfunction helper(a, b, c) { return 0; }');
  const input = selectOld(0, [other.file], other.root).units.find(u => u.kind === 'primary');
  for (const decl of ['async function helper(a,b,c)', 'function* helper(a,b,c)', 'function helper(a,b,c?)',
    'function helper(a,b,c = 0)', 'function helper({a},b,c)', 'function helper([a],b,c)', 'function helper(a,b,...c)']) {
    assert.equal(check(parse(path, caller + '\n' + decl + ' {}'), input), 'shape-changed');
  }
  assert.equal(check(parse(path, caller + '\nfunction helper(x: string, y, z) {}'), input), 'still-true');
});

test('zero denominators are null, not perfect rates', () => {
  const empty = summarize([], new Map());
  assert.equal(empty.rates.builtin.stale.rate, null);
  assert.equal(empty.contrasts.builtin.stale.relativeReduction, null);
  assert.equal(empty.contrasts.builtin.extra.relativeInterval.undefined, 10000);
});

test('cluster resampling preserves paired rows, undefined draws and discordance', () => {
  const rows = [
    { id: 'a', slot: 0, truth: 'shape-changed', allowed: { file: false, symbol: true, builtin: true, compiler: false, reference: false } },
    { id: 'b', slot: 0, truth: 'shape-changed', allowed: { file: false, symbol: true, builtin: false, compiler: false, reference: false } },
    { id: 'c', slot: 1, truth: 'still-true', allowed: { file: false, symbol: true, builtin: true, compiler: false, reference: true } },
    { id: 'd', slot: 2, truth: 'unknown-syntax', excluded: 'unknown-syntax' },
  ];
  const s = summarize(rows, new Map(rows.map(r => [r.id, {}])));
  assert.equal(s.pairedRepositories, 2);
  assert.equal(s.contrasts.builtin.stale.relativeReduction, 0.5);
  assert.ok(s.contrasts.builtin.stale.relativeInterval.undefined > 0);
  assert.equal(s.contrasts.builtin.stale.relativeInterval.low, 0.5);
  assert.equal(s.contrasts.builtin.stale.relativeInterval.high, 0.5);
  assert.equal(s.discordant.compiler.newExtraVsSymbol, 1);
  assert.equal(s.discordant.builtin.preventedExtraVsFile, 1);
});

test('blind starter takes one primary per slot independent of order and keeps missing labels', () => {
  const blind = { schema: 'kairos/m6-js-old-only-v1', split: 'development',
    units: [{ id: 'a', slot: 0, kind: 'primary' }, { id: 'b', slot: 0, kind: 'primary' },
      { id: 'c', slot: 1, kind: 'primary' }, { id: 'd', slot: 1, kind: 'neighbor' }] };
  const q = subset(blind, 'starter');
  assert.equal(q.units.length, 2);
  assert.deepEqual(q.units.map(u => u.id).sort(), subset({ ...blind, units: blind.units.reverse() }, 'starter').units.map(u => u.id).sort());
  const answers = blank(q);
  assert.equal(audit(q, answers).missingOldVerdicts, 3);
  assert.equal(audit(q, answers).rateGapToHuman, null);
  answers.rows[0].selection = 'file';
  assert.throws(() => audit(q, answers));
});

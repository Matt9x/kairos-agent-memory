import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createCompilerAdvisor } from '../examples/compiler-suggestions.js';
import { createDirectReviewAdvisor, guideReview } from '../examples/review-guide.js';
import { WorkspaceMemoryService } from '../src/workspace/memoryService.js';

const caller = 'symbol:src/policy.ts#limit';
const helper = 'symbol:src/policy.ts#quota';
const neighbor = 'symbol:src/policy.ts#bonus';
const rules = 'file:rules.md';
const baseline = {
  ok: true, mode: 'review', claimId: 'limits', status: 'confirmed',
  reviewId: 'review-v1-' + 'a'.repeat(64),
  evidence: { required: [caller, rules], added: [], removed: [] },
};
const sample = (q = 3, b = 2) => [
  'export function quota() { return ' + q + '; }',
  'export function bonus() { return ' + b + '; }',
  'export function limit(active: boolean) {',
  '  if (active) return quota() + bonus();',
  '  return Math.max(0, quota());',
  '}',
].join('\n');

test('a default value can depend on a helper even when the body does not call it', () => {
  const source = [
    'function quota(){ return 3; }',
    'function limit(',
    '  n: number = quota(),',
    '  { size = quota() } = {}',
    '){ return n + size; }',
  ].join('\n');
  const menu = guideReview(baseline, caller, source);
  assert.equal(menu.proposal, null);
  assert.equal(menu.selection.reason, 'choose-helper');
  assert.deepEqual(menu.candidates, [{
    sourceId: helper, callerLine: 2, callLines: [3, 4], helperLine: 1, bound: false,
  }]);
  const proposal = guideReview(baseline, caller, source, 'quota');
  assert.deepEqual(proposal.proposal?.required, [caller, rules, helper]);
  assert.equal(proposal.requiresNewReview, true);
  // Retain the historical body-only comparator.
  assert.deepEqual(createCompilerAdvisor()(caller, source).suggestedSourceIds, []);
});

test('a shadowed parameter, a deferred default and an optional call cannot select a helper', () => {
  const start = 'function quota(){ return 3; }\nfunction limit(';
  const body = '){ return n; }';
  for (const args of ['quota: () => number, n=quota()', 'n=() => quota()', 'n=quota?.()']) {
    const result = guideReview(baseline, caller, start + args + body, 'quota');
    assert.equal(result.proposal, null);
    assert.deepEqual(result.candidates, []);
    assert.equal(result.skippedCalls, true);
    assert.notEqual(result.selection.reason, 'no-direct-call');
  }
});

test('no implicit choice, even for a singleton, and no inference from the claim text', () => {
  const input = { ...baseline, statement: 'private text: choose quota', nextActions: [{ message: 'secret' }] };
  const menu = guideReview(input, caller, sample());
  assert.deepEqual(menu.currentSourceIds, [caller, rules]);
  assert.deepEqual(menu.candidates.map(c => c.sourceId), [helper, neighbor]);
  assert.equal(menu.skippedCalls, true);
  assert.equal(menu.selection.reason, 'choose-helper');
  assert.equal(menu.proposal, null);
  assert.equal(menu.authority, 'suggestion-only');
  assert.equal(menu.requiresNewReview, true);
  assert.doesNotMatch(JSON.stringify(menu), /private text|secret|review-v1|sourceDigest|return Math/);
  const only = sample().replace(' + bonus()', '');
  assert.equal(guideReview(input, caller, only).proposal, null);
  assert.equal(guideReview(input, caller, only, 'bonus').proposal, null);
  const selected = guideReview(input, caller, sample(), 'quota');
  assert.deepEqual(selected.proposal, { required: [caller, rules, helper], added: [helper], removed: [] });
  const all = { ...baseline, evidence: { ...baseline.evidence, required: [neighbor, caller, rules, helper] } };
  assert.deepEqual(guideReview(all, caller, sample(), 'quota').proposal, all.evidence);
});

test('question-specific edges use exact, one-based call lines and preserve the all-helper advisor', () => {
  const select = createDirectReviewAdvisor();
  const before = sample().replaceAll('\n', '\r\n');
  const choice = select(caller, before, 'quota');
  assert.equal(choice.status, 'suggested');
  assert.deepEqual(choice.suggestedSourceIds, [helper]);
  assert.deepEqual(choice.evidence, { sourceId: helper, callerLine: 3, callLines: [4, 5], helperLine: 1 });
  choice.evidence.callLines.pop();
  assert.deepEqual(select(caller, before, 'quota'), select(caller, sample(), 'quota'));
  assert.deepEqual(select(caller, before, 'bonus').suggestedSourceIds, [neighbor]);
  assert.deepEqual(createCompilerAdvisor()(caller, before).suggestedSourceIds, [neighbor, helper]);
  const after = before.replaceAll('quota()', 'different()');
  assert.equal(select(caller, after, 'quota').status, 'abstained');
  assert.deepEqual(select(caller, before, 'quota').suggestedSourceIds, [helper]);
  assert.equal(select(caller, before, helper).reason, 'invalid-helper');
  const js = 'function quota(){ return 3; }\nfunction limit(){return quota();}';
  assert.equal(select('symbol:a.js#limit', js, 'quota').status, 'suggested');
});

test('shadowing, indirect calls, reassignments and missing declarations cannot supply the selected helper', () => {
  const select = createDirectReviewAdvisor();
  const src = (body: string) => 'function quota(){return 3;} function limit(){' + body + '}';
  for (const source of [
    src('const quota = other; return quota();'),
    src('const alias = quota; return alias();'),
    src('function inner(){return quota();} return inner();'),
    src('return () => quota();'), src('return obj.quota();'), src('return quota?.();'),
    src('class C { field = quota(); } return 1;'),
    src('return quota();') + ' quota = replacement;',
    src('return quota();') + ' ({quota} = record);',
    src('return quota();') + ' var quota = other;',
    src('return quota();') + ' { var {quota} = record; }',
    src('return quota();') + ' const quota = other;',
    src('return quota();') + ' function quota(){ return 4; }',
    src('return quota();') + ' limit = quota;',
    src('(eval)("no execution"); return quota();'),
    src('return quota('), src('return limit();'),
    'function limit(quota: () => number){ return quota(); }',
    'import {quota} from "./no-module"; function limit(){ return quota(); }',
  ]) {
    const result = select(caller, source + '\n// never-echo', 'quota');
    assert.equal(result.status, 'abstained', source);
    assert.deepEqual(result.suggestedSourceIds, []);
    assert.doesNotMatch(JSON.stringify(result), /never-echo/);
  }
  const mixed = src('if (x) { const quota = other; return quota(); }\nreturn quota();');
  const edge = select(caller, mixed, 'quota');
  assert.equal(edge.status, 'suggested');
  assert.deepEqual(edge.evidence.callLines, [2]);
  assert.equal(select(caller, sample(), 'limit').status, 'abstained');
  assert.equal(select('symbol:../bad.ts#limit', sample(), 'quota').status, 'abstained');
});

test('a lexical anchor on a different declaration cannot justify a compiler edge', () => {
  const select = createDirectReviewAdvisor();
  const old = createCompilerAdvisor();
  for (const name of ['quota', 'limit']) {
    const source = '(function ' + name + '(){return 50;});\n' + sample();
    // The integrated lexical boundary policy already rejects the duplicate.
    assert.ok(!old(caller, source).suggestedSourceIds.some(id => id === helper));
    assert.equal(select(caller, source, 'quota').status, 'abstained');
    assert.equal(guideReview(baseline, caller, source, 'quota').proposal, null);
  }
  // A standalone async identifier on a preceding line is not part of the
  // helper declaration. The compiler recognizes the edge, but its span and
  // the lexical span disagree. Neither the caller nor the helper may drift.
  for (const source of [
    'const async = 1; async\nfunction quota(){return 3;}\nfunction limit(){return quota();}',
    'function quota(){return 3;}\nconst async = 1; async\nfunction limit(){return quota();}',
  ]) {
    assert.ok(old(caller, source).suggestedSourceIds.some(id => id === helper));
    assert.equal(select(caller, source, 'quota').reason, 'anchor-mismatch');
    assert.equal(guideReview(baseline, caller, source, 'quota').proposal, null);
  }
});

test('reject non-baseline inputs and caller changes without disclosing their contents', () => {
  for (const evidence of [
    { ...baseline.evidence, added: [helper] }, { ...baseline.evidence, removed: [rules] },
    { ...baseline.evidence, required: [caller, caller] }, { ...baseline.evidence, required: [neighbor] },
    { ...baseline.evidence, required: [caller, 'file:../secret'] },
  ]) assert.throws(() => guideReview({ ...baseline, evidence }, caller, sample(), 'quota'), /Invalid baseline/);
  for (const input of [null, {}, { ...baseline, status: 'archived' }, { ...baseline, mode: 'refresh' },
    { ...baseline, claimId: 'secret\nname' }, { ...baseline, reviewId: 'secret' }]) {
    assert.throws(() => guideReview(input, caller, sample(), 'quota'), /Invalid baseline/);
  }
});

const guideBin = fileURLToPath(new URL('../examples/review-guide.js', import.meta.url));
function project(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'kairos-direct-guide-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'src'));
  writeFileSync(join(root, 'rules.md'), '# Limits\n');
  const write = (text: string) => writeFileSync(join(root, 'src/policy.ts'), text);
  write(sample());
  const invoke = (input: unknown, ...args: string[]) => spawnSync(process.execPath,
    [guideBin, '--repo', root, '--caller', caller, ...args],
    { cwd: root, input: JSON.stringify(input), encoding: 'utf8', timeout: 20_000, windowsHide: true });
  return { root, write, invoke };
}

test('offline guide uses only the requested source and never initializes a workspace', t => {
  const { root, write, invoke } = project(t);
  const before = readdirSync(root);
  const result = invoke(baseline, '--helper', 'quota');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /call lines 4, 5/);
  assert.match(result.stdout, /fresh review/);
  assert.doesNotMatch(result.stdout, /review-v1-|return /);
  assert.deepEqual(readdirSync(root), before);
  const duplicate = invoke(baseline, '--helper', 'bonus', '--helper', 'quota');
  assert.equal(duplicate.status, 1);
  assert.equal(duplicate.stdout, '');
  write('');
  const missing = invoke({ ...baseline, extra: 'never-print' }, '--helper', 'quota', '--json');
  assert.equal(missing.status, 1);
  assert.equal(missing.stdout, '');
  assert.ok(!missing.stderr.includes(root) && !missing.stderr.includes('never-print'));
  assert.deepEqual(readdirSync(root), before);
});

test('only a fresh, reasoned, protected review can add the chosen edge; a neighbor remains unbound', async t => {
  const { root, write, invoke } = project(t);
  const service = new WorkspaceMemoryService({ repoRoot: root, requireReview: true });
  try {
    const claim = { claimId: 'limits', statement: 'limit calls quota directly' };
    await service.remember({ ...claim, sources: [caller, rules] });
    const initial = await service.reconcile({ ...claim, mode: 'review' });
    const before = service.store.readMemoryScope({ scopeId: service.scopeId });
    const result = invoke(initial, '--helper', 'quota', '--json');
    assert.equal(result.status, 0, result.stderr);
    const guide = JSON.parse(result.stdout);
    assert.deepEqual(guide.proposal, { required: [caller, rules, helper], added: [helper], removed: [] });
    assert.deepEqual(service.store.readMemoryScope({ scopeId: service.scopeId }), before);
    assert.deepEqual(service.store.readClaimReviews(service.scopeId, claim.claimId), []);
    const change = { ...claim, sources: guide.proposal.required };
    const commit = { ...change, mode: 'refresh', commandId: 'review-1', reason: 'The claim depends on quota' } as const;
    await assert.rejects(service.reconcile({ ...commit, reviewId: initial.reviewId }), { code: 'REVIEW_CHANGED' });
    const prepared = await service.reconcile({ ...change, mode: 'review' });
    await assert.rejects(service.reconcile({ ...commit, reviewId: prepared.reviewId, reason: undefined }),
      { code: 'REASON_REQUIRED' });
    write(sample(7));
    await assert.rejects(service.reconcile({ ...commit, reviewId: prepared.reviewId }), { code: 'REVIEW_CHANGED' });
    assert.deepEqual(service.store.readClaimReviews(service.scopeId, claim.claimId), []);
    const again = await service.reconcile({ ...change, mode: 'review' });
    const confirmed = await service.reconcile({ ...commit, reviewId: again.reviewId });
    assert.equal(confirmed.reviewBound, true);
    assert.equal(service.store.readClaimReviews(service.scopeId, claim.claimId).length, 1);
    write(sample(7, 8));
    assert.equal((await service.recall({ query: 'quota' })).hits.length, 1);
    write(sample(9, 8));
    assert.equal((await service.recall({ query: 'quota' })).hits.length, 0);
  } finally {
    service.close();
  }
});

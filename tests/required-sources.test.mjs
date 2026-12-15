import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { deploymentWalkthrough, scope } from '../examples/project-memory.mjs';
import { demonstrate, fixtureRequirements, readWithRequirements } from '../examples/required-sources.mjs';
import { recallRanked } from '../examples/ranked-recall.mjs';

const [[, active], [, revoked]] = deploymentWalkthrough();
const [guide, approval] = active.claims[0].sources;
const [testGuide] = active.claims[1].sources;
const both = ['deploy', 'tests'];
const testsOnly = ['tests'];

function inspect(snapshot, registry, reason, live, expected = testsOnly) {
  const original = structuredClone({ snapshot, registry });
  const { checks, returned, examined } = readWithRequirements(snapshot, registry);
  assert.deepEqual({ snapshot, registry }, original, 'no repair or registration side effects');
  assert.equal(examined, 2);
  assert.equal(checks[0].coverage, reason);
  assert.equal(checks[0].live, live);
  assert.equal(checks[1].live, 'returned');
  assert.deepEqual(returned, expected);
  return checks;
}

test('the host compares exact source identities, not just counts, rank or order', () => {
  for (const [refs, status] of [
    [[guide, approval], 'exact'], [[approval, guide], 'exact'],
    [[guide], 'missing_ref'], [[approval], 'missing_ref'],
    [[guide, guide], 'duplicate_ref'], [[approval, approval, guide], 'duplicate_ref'],
    [[guide, approval, testGuide], 'extra_ref'], [[guide, testGuide], 'different_refs'],
    [[], 'missing_ref'], [undefined, 'missing_ref'], [[guide, null], 'malformed_ref'],
    [[guide, { sourceId: 'approval', sourceVersion: 'v1' }], 'malformed_ref'],
  ]) {
    const snapshot = structuredClone(active);
    snapshot.claims[0].sources = refs;
    const exact = status === 'exact';
    inspect(snapshot, fixtureRequirements(), status, exact ? 'returned' : 'not_submitted',
      exact ? both : testsOnly);
  }
});

test('an absent, wrong-scope, old or ambiguous declaration never supplies its own proof', () => {
  const [deploy, tests] = fixtureRequirements();
  for (const rules of [
    [tests], [deploy, tests, deploy], [{ ...deploy, relationshipId: 'other' }, tests],
    [{ ...deploy, claimVersion: 'older' }, tests], [{ ...deploy, claimId: 'other' }, tests],
  ]) inspect(active, rules, 'unknown_requirements', 'not_submitted');
  for (const required of [null, [], ['guide', 'guide'], ['guide', ' '], ['guide', 2]]) {
    inspect(active, [{ ...deploy, required }, tests], 'invalid_requirements', 'not_submitted');
  }
  const unknown = readWithRequirements(active, undefined);
  assert.deepEqual(unknown.returned, []);
  assert.ok(unknown.checks.every(check => check.coverage === 'unknown_requirements'));
  const registry = fixtureRequirements();
  const checks = inspect(active, registry, 'exact', 'returned', both);
  checks[0].required.pop();
  assert.deepEqual(registry, fixtureRequirements());
});

test('even exact membership still needs current sources, matching versions and a confirmed note', () => {
  const rules = fixtureRequirements();
  inspect(revoked, rules, 'exact', 'source_revoked');
  inspect({ ...active, sources: active.sources.filter(s => s.id !== 'approval') },
    rules, 'exact', 'source_unavailable');
  for (const change of [
    s => { s.claims[0].status = 'needs_review'; },
    s => { s.sources[1].sourceVersion = 'v2'; },
    s => { s.sources[1].sourceDigest = 'changed'; },
    s => { s.sources[1].validUntil = scope.now; },
  ]) {
    const snapshot = structuredClone(active);
    change(snapshot);
    inspect(snapshot, rules, 'exact', 'ineligible');
  }
});

test('the independent declaration catches an omitted dependency even after revocation', () => {
  const snapshot = structuredClone(revoked);
  snapshot.claims[0].sources = [guide];
  const listedOnly = recallRanked(snapshot, both.map(claimId => ({ metadata: { claimId } })),
    { ...scope, limit: 2, candidateBudget: 2 });
  assert.deepEqual(listedOnly.items.map(item => item.id), both);
  const checks = inspect(snapshot, fixtureRequirements(), 'missing_ref', 'not_submitted');
  assert.deepEqual(checks[0].cited, ['guide']);
  assert.deepEqual(checks[0].required, ['guide', 'approval']);
});

test('the independent note also fails closed if its own rule or source is missing', () => {
  const [deploy] = fixtureRequirements();
  const noRule = readWithRequirements(active, [deploy]);
  assert.deepEqual(noRule.returned, ['deploy']);
  assert.equal(noRule.checks[1].coverage, 'unknown_requirements');
  const noSource = readWithRequirements({
    ...revoked, sources: revoked.sources.filter(s => s.id !== 'test-guide'),
  }, fixtureRequirements());
  assert.deepEqual(noSource.returned, []);
  assert.equal(noSource.checks[1].live, 'source_unavailable');
});

test('unavailable scope and ambiguous canonical identity stop the affected read', () => {
  const foreign = structuredClone(active);
  foreign.claims[0].relationshipId = 'other';
  const checks = inspect(foreign, fixtureRequirements(), 'unknown_claim', 'not_submitted');
  assert.equal(checks[0].cited, null);
  assert.equal(checks[0].required, null);
  const moved = structuredClone(revoked);
  moved.sources[1].relationshipId = 'other';
  inspect(moved, fixtureRequirements(), 'exact', 'source_unavailable');
  for (const table of ['sources', 'claims']) {
    const duplicate = structuredClone(active);
    duplicate[table].push(duplicate[table][0]);
    assert.throws(() => readWithRequirements(duplicate, fixtureRequirements()), /Duplicate canonical/);
  }
});

test('the real CLI exposes both checks per row and no actionable statements', () => {
  const root = new URL('../', import.meta.url);
  const run = (...args) => execFileSync(process.execPath, ['examples/required-sources.mjs', ...args],
    { encoding: 'utf8', cwd: root });
  const output = run('--json');
  const report = JSON.parse(output);
  assert.deepEqual(report, demonstrate());
  assert.deepEqual(report.listedOnlyOnLastRow, both);
  assert.equal(report.rows.length, 9);
  assert.ok(report.rows.every(row => row.examined === 2 && row.checks[1].live === 'returned'));
  assert.deepEqual(report.rows.at(-1).returned, testsOnly);
  assert.doesNotMatch(output, /Deploy build|statement|pageContent/);
  assert.match(run(), /Revoked +\| exact +\| source_revoked +\| tests/);
  assert.ok(readFileSync(new URL('README.md', root), 'utf8').includes('node examples/required-sources.mjs'));
});

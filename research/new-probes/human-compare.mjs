// Supplemental, post-registration analysis for an actual reviewer return.
// Pure replay: no publication, upstream execution or synthetic human labels.
import assert from 'node:assert/strict';
import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { HERE, check, checked, hashFile, json, parse } from './contract.mjs';
import { arms, codeHashes, evaluate, oldAdvisor, prepareArms, resolver } from './gate.mjs';
import { subset, audit } from './human.mjs';

const ratio = (n, d) => d ? n / d : null;
const sum = (values, selector) => values.filter(selector).length;

export function anchorIds(row, parsed, path) {
  if (row.selection === 'file') return ['file:' + path];
  assert.equal(row.selection, 'anchors');
  return row.anchors.map(([line, column]) => {
    const found = [...parsed.fns].filter(([, fn]) => fn?.position.line === line && fn.position.column === column);
    assert.equal(found.length, 1, 'Selection must locate exactly one old declaration');
    return 'symbol:' + path + '#' + found[0][0];
  });
}

export function compare(rows) {
  if (!rows.length) return null;
  const output = {};
  for (const [metric, stable] of [['stale', false], ['extra', true]]) {
    const group = rows.filter(r => r.stable === stable);
    const error = sum(group, r => r.chosen !== stable);
    const paired = {};
    for (const arm of arms) {
      const errors = sum(group, r => r.allowed[arm] !== stable);
      paired[arm] = {
        errors, rate: ratio(errors, group.length), armMinusSelected: ratio(errors - error, group.length),
        armOnlyErrors: sum(group, r => r.allowed[arm] !== stable && r.chosen === stable),
        selectedOnlyErrors: sum(group, r => r.allowed[arm] === stable && r.chosen !== stable),
      };
    }
    output[metric] = { denominator: group.length, contributingRepositories: new Set(group.map(r => r.slot)).size,
      selectedErrors: error, selectedRate: ratio(error, group.length), paired };
  }
  return output;
}

function subject(item, parsed) {
  const caller = [...parsed.fns].find(([, f]) => f?.position.line === item.declaration.line &&
    f?.position.column === item.declaration.column);
  assert.ok(caller);
  const called = [...caller[1].calls].find(([, c]) => c.line === item.call.line && c.column === item.call.column);
  assert.ok(called);
  return { ...item, caller: caller[0], helper: called[0] };
}

export function run(folder, responsePath, cache) {
  const expectedSeal = '1bffaba1099378cdff82b18fc56e2b5b351466544df021890f0801dea4df142e';
  assert.equal(hashFile(resolve(folder, 'seal.json')), expectedSeal);
  const stamp = json(resolve(folder, 'seal.json'));
  for (const [file, digest] of Object.entries(stamp.inputs)) assert.equal(hashFile(resolve(folder, file)), digest);
  assert.deepEqual(codeHashes(), stamp.product, 'Pinned product build changed');
  assert.equal(hashFile(resolve(folder, 'observations.json')), '58af62cb172307fcbaa559d5669266466d86517a33b6ea8414070b817ce4b3b2');
  const response = json(responsePath);
  const blind = json(resolve(folder, 'blind.json'));
  const questions = subset(blind, response.rows.length === 37 ? 'starter' : 'full');
  const coverage = audit(questions, response);
  const plans = new Map(json(resolve(folder, 'plans.json')).plans.map(row => [row.id, row]));
  const results = new Map(json(resolve(folder, 'observations.json')).results.map(row => [row.id, row]));
  const currentSlots = new Map(json(resolve(folder, 'next.json')).rows.map(row => [row.slot, row]));
  const paired = [];
  const exclusions = {};
  const exclude = key => { exclusions[key] = (exclusions[key] ?? 0) + 1; };
  for (const [index, row] of response.rows.entries()) {
    if (row.oldVerdict !== true) { exclude(row.oldVerdict === null ? 'missing' : 'not-confirmed-old'); continue; }
    if (row.selection === 'abstain') { exclude('abstained'); continue; }
    const item = questions.units[index];
    const oldRoot = resolve(cache, 'old', String(item.slot));
    checked(oldRoot, item.notice);
    const oldSource = checked(oldRoot, item);
    const parsed = parse(item.path, oldSource);
    const unit = subject(item, parsed);
    assert.equal(check(parsed, unit), 'still-true');
    const ids = anchorIds(row, parsed, item.path);
    const old = resolver(oldRoot, item.path, oldSource, parsed);
    const advise = oldAdvisor(item.path, oldSource);
    const prepared = prepareArms(unit, advise, old);
    assert.deepEqual(prepared.plan, plans.get(row.id));
    const observation = results.get(row.id);
    if (observation.excluded) { exclude(observation.excluded); continue; }
    // The additional arm is isolated. The original reference is verified before reuse.
    const selected = prepareArms(unit, u => {
      const prior = advise(u);
      return { ...prior, sources: { ...prior.sources, reference: ids } };
    }, old);
    if (selected.plan.excluded) { exclude(selected.plan.excluded); continue; }
    const nextRoot = resolve(cache, 'next', String(item.slot));
    const current = currentSlots.get(item.slot);
    checked(nextRoot, current.notice);
    const nextSource = checked(nextRoot, current.files.find(f => f.path === item.path));
    const nextTree = parse(item.path, nextSource);
    assert.equal(check(nextTree, unit), observation.truth);
    const next = resolver(nextRoot, item.path, nextSource, nextTree);
    assert.deepEqual(evaluate(prepared.states, next).allowed, observation.allowed);
    const alternate = evaluate(selected.states, next);
    if (alternate.excluded) { exclude(alternate.excluded); continue; }
    paired.push({ slot: item.slot, stable: observation.truth === 'still-true',
      chosen: alternate.allowed.reference, allowed: observation.allowed });
  }
  assert.equal(Object.values(exclusions).reduce((a, b) => a + b, paired.length), questions.units.length);
  return { schema: 'kairos/m6-js-submitted-selection-v1', evidence: 'unverified-respondent-identity',
    basis: 'frozen-structural-checks', responseSha256: hashFile(responsePath),
    coverage, paired: paired.length, exclusions, differences: compare(paired) };
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [answer, cache] = process.argv.slice(2);
  assert.ok(answer && cache, 'Pass a response file and private cache root');
  console.log(JSON.stringify(run(resolve(HERE, 'evidence/holdout'), resolve(answer), resolve(cache)), null, 2));
}

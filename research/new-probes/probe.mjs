// Usage: node probe.mjs freeze|seal|score evidence cache development|holdout
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { HERE, ROOT, checked, check, compilerVersion, design, hashFile, json, lock, parse, selectOld } from './contract.mjs';
import { codeHashes, evaluate, normalization, oldAdvisor, prepareArms, resolver } from './gate.mjs';

const [mode, evidencePath, cachePath, split] = process.argv.slice(2);
assert.ok(['development', 'holdout'].includes(split) && ['freeze', 'seal', 'score'].includes(mode));
const evidence = resolve(evidencePath);
const cache = resolve(cachePath);
const directory = resolve(evidence, split);
const releaseFile = resolve(evidence, 'releases.json');
const releases = json(releaseFile);
assert.equal(releases.designSha256, hashFile(resolve(HERE, 'design.json')));
for (const [file, expected] of Object.entries(releases.exclusions.inputSha256)) {
  assert.equal(hashFile(resolve(ROOT, file)), expected, 'Historical exclusion input changed');
}
const all = [...design.development, ...design.holdout];
assert.deepEqual(releases.rows.map(row => row.package), all);
const owners = new Set(releases.exclusions.owners);
for (const [i, row] of releases.rows.entries()) {
  assert.equal(row.slot, i);
  assert.equal(row.split, design.development.includes(row.package) ? 'development' : 'holdout');
  const names = [row.old?.repository, row.next?.repository].filter(Boolean).map(r => r.split('/')[0]);
  if (!row.excluded) {
    assert.equal(row.old.repository, row.next.repository);
    assert.ok(names.length && !owners.has(names[0]), 'Repeated or historical owner');
    assert.ok(Date.parse(row.old.published) < Date.parse(design.oldBefore));
    assert.ok(Date.parse(row.next.published) < Date.parse(design.nextBefore));
    assert.ok(Date.parse(row.old.published) < Date.parse(row.next.published));
    assert.notEqual(row.old.gitHead, row.next.gitHead);
    for (const release of [row.old, row.next]) {
      assert.match(release.gitHead, /^[a-f0-9]{40}$/);
      assert.match(release.integrity, /^sha512-[a-zA-Z0-9+/]{86}==$/);
      assert.ok(design.licenses.includes(release.license));
    }
  }
  for (const name of names) owners.add(name);
}

function snapshots(stage) {
  const doc = json(resolve(directory, stage + '.json'));
  assert.equal(doc.split, split);
  assert.equal(doc.stage, stage);
  assert.equal(doc.releaseLockSha256, hashFile(releaseFile));
  assert.deepEqual(doc.rows.map(r => r.slot), releases.rows.filter(r => r.split === split && !r.excluded).map(r => r.slot));
  for (const r of doc.rows) {
    const ref = releases.rows[r.slot];
    assert.equal(r.package, ref.package);
    if (r.excluded) continue;
    assert.equal(r.archiveSha256, r.receivedSha256);
    assert.equal(r.license, ref[stage].license);
    checked(resolve(cache, stage, String(r.slot)), r.notice);
    assert.equal(new Set(r.files.map(f => f.path)).size, r.files.length);
  }
  return doc.rows;
}

function stamps(files, dir) {
  return Object.fromEntries(files.map(file => [file, hashFile(resolve(dir, file))]));
}

function oldEnvironment() {
  return { schema: 'kairos/m6-js-release-plan-v1', split, candidate: design.candidate,
    runtime: process.version, compilerVersion, normalization, product: codeHashes(),
    scripts: stamps(['PROTOCOL.md', 'design.json', 'registry.py', 'snapshots.py', 'contract.mjs', 'gate.mjs', 'probe.mjs'], HERE),
    releaseLockSha256: hashFile(releaseFile), oldSnapshotSha256: hashFile(resolve(directory, 'old.json')) };
}

function seal() {
  return { ...oldEnvironment(), schema: 'kairos/m6-js-release-seal-v1',
    additionalScripts: stamps(['statistics.mjs', 'review.mjs', 'tests.mjs'], HERE),
    inputs: stamps(['old.json', 'blind.json', 'plans.json', 'next.json'], directory) };
}

function oldOnly(rows) {
  const units = [];
  const files = [];
  const selection = [];
  const plans = [];
  for (const row of rows) {
    if (row.excluded) { selection.push({ slot: row.slot, excluded: row.excluded }); continue; }
    const repo = resolve(cache, 'old', String(row.slot));
    const selected = selectOld(row.slot, row.files, repo);
    selection.push({ slot: row.slot, counts: selected.counts, diagnostics: selected.diagnostics });
    for (const path of new Set(selected.units.map(u => u.path))) {
      const members = selected.units.filter(u => u.path === path);
      const source = row.files.find(f => f.path === path);
      const text = checked(repo, source);
      const parsed = parse(path, text);
      const advise = oldAdvisor(path, text);
      const old = resolver(repo, path, text, parsed);
      const group = { slot: row.slot, source, members: [] };
      for (const unit of members) {
        const { caller, helper, ...blind } = unit;
        const ref = releases.rows[row.slot];
        units.push({ ...blind, package: row.package, oldVersion: ref.old.version, notice: row.notice });
        const initiallyTrue = check(parsed, unit) === 'still-true';
        const plan = initiallyTrue ? prepareArms(unit, advise, old).plan : { id: unit.id, excluded: 'old-assertion-failed' };
        plans.push(plan);
        group.members.push({ unit, plan });
      }
      files.push(group);
    }
  }
  assert.equal(new Set(units.map(u => u.id)).size, units.length);
  const blindHash = lock(resolve(directory, 'blind.json'), { schema: 'kairos/m6-js-old-only-v1', split, units });
  const planHash = lock(resolve(directory, 'plans.json'), { ...oldEnvironment(), blindHash, selection, plans });
  console.log(JSON.stringify({ split, units: units.length, slots: new Set(units.map(u => u.slot)).size,
    primary: units.filter(u => u.kind === 'primary').length, oldExclusions: plans.filter(p => p.excluded).length, blindHash, planHash }));
  return files;
}

function score(files, nextRows) {
  const results = [];
  for (const { slot, source, members } of files) {
    const previousRoot = resolve(cache, 'old', String(slot));
    const nextRoot = resolve(cache, 'next', String(slot));
    const row = nextRows.find(r => r.slot === slot);
    const { path } = source;
    const text = checked(previousRoot, source);
    const parsed = parse(path, text);
    const advise = oldAdvisor(path, text);
    const old = resolver(previousRoot, path, text, parsed);
    const prepared = members.map(({ unit, plan }) => {
      if (plan.excluded) return { unit, plan };
      const actual = prepareArms(unit, advise, old);
      assert.deepEqual(actual.plan, plan, 'Old arm drift');
      return { unit, plan, states: actual.states };
    });
    const current = row.files?.find(f => f.path === path);
    const nextText = current && checked(nextRoot, current);
    const nextParsed = current && parse(path, nextText);
    const next = nextParsed && resolver(nextRoot, path, nextText, nextParsed);
    const unavailable = row.excluded || row.missing?.[path];
    assert.ok(!!current !== !!unavailable, 'Current input must be verified or explicitly unavailable');
    for (const { unit, plan, states } of prepared) {
      const result = { id: unit.id, slot, kind: unit.kind };
      const truth = unavailable ? 'unknown-' + unavailable : check(nextParsed, unit);
      result.truth = truth;
      if (plan.excluded) result.excluded = plan.excluded;
      else if (truth.startsWith('unknown-')) result.excluded = truth;
      else Object.assign(result, evaluate(states, next));
      results.push(result);
    }
  }
  return results;
}

if (mode !== 'freeze') {
  for (const name of ['blind.json', 'plans.json', 'next.json']) assert.ok(existsSync(resolve(directory, name)));
  if (mode === 'score') assert.ok(existsSync(resolve(directory, 'seal.json')), 'Seal before scoring');
  const digest = lock(resolve(directory, 'seal.json'), seal());
  console.log('Seal SHA-256 ' + digest);
}
if (mode !== 'seal') {
  const files = oldOnly(snapshots('old'));
  if (mode === 'score') {
    const results = score(files, snapshots('next'));
    const digest = lock(resolve(directory, 'observations.json'), {
      schema: 'kairos/m6-js-observations-v1', split, sealSha256: hashFile(resolve(directory, 'seal.json')), results,
    });
    console.log('Observations SHA-256 ' + digest);
  }
}

// Offline, reproducible redacted scoring. No product code or upstream source needed.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const read = path => JSON.parse(readFileSync(path, 'utf8'));
const digest = file => createHash('sha256').update(readFileSync(file)).digest('hex');
const design = read(resolve(HERE, 'design.json'));
const modes = ['file', 'symbol', 'builtin', 'compiler', 'reference'];
const comparisons = ['builtin', 'compiler', 'reference'];
const metrics = [['stale', 'symbol'], ['extra', 'file']];
const tally = (obj, name, n = 1) => { obj[name] = (obj[name] ?? 0) + n; };
const round = x => x == null ? null : +x.toFixed(8);
const div = (n, d) => d ? n / d : null;
const mean = values => values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;
const dist = values => {
  const counts = {};
  for (const key of values) tally(counts, key);
  return counts;
};

function cluster(rows) {
  const counts = {
    paired: rows.length, stale: 0, extra: 0,
    errors: Object.fromEntries(modes.map(m => [m, { stale: 0, extra: 0 }])),
    discordant: Object.fromEntries(comparisons.map(m => [m, {
      newStaleVsSymbol: 0, preventedStaleVsSymbol: 0, newExtraVsSymbol: 0,
      newExtraVsFile: 0, preventedExtraVsFile: 0, preventedExtraVsSymbol: 0,
    }])),
  };
  for (const row of rows) {
    const stable = row.truth === 'still-true';
    const metric = stable ? 'extra' : 'stale';
    counts[metric]++;
    const { allowed } = row;
    assert.ok(modes.every(m => typeof allowed[m] === 'boolean'));
    for (const name of modes) if (allowed[name] !== stable) counts.errors[name][metric]++;
    for (const name of comparisons) {
      const d = counts.discordant[name];
      if (!stable) {
        if (allowed[name] && !allowed.symbol) d.newStaleVsSymbol++;
        if (!allowed[name] && allowed.symbol) d.preventedStaleVsSymbol++;
      } else {
        if (!allowed[name] && allowed.symbol) d.newExtraVsSymbol++;
        if (allowed[name] && !allowed.symbol) d.preventedExtraVsSymbol++;
        if (!allowed[name] && allowed.file) d.newExtraVsFile++;
        if (allowed[name] && !allowed.file) d.preventedExtraVsFile++;
      }
    }
  }
  return counts;
}

function interval(values) {
  const n = values.length;
  values.sort((a, b) => a - b);
  return {
    defined: n, undefined: design.bootstrap.replicates - n,
    low: n ? round(values[Math.ceil(n * 0.025) - 1]) : null,
    high: n ? round(values[Math.ceil(n * 0.975) - 1]) : null,
  };
}

function moments(values) {
  const avg = mean(values);
  const variance = values.length < 2 ? null :
    values.reduce((sum, x) => sum + (x - avg) ** 2, 0) / (values.length - 1);
  return { repositories: values.length, mean: round(avg), sampleVariance: round(variance) };
}

function paired(clusters, totals, arm, metric, comparator) {
  const baseline = totals.errors[comparator][metric];
  const observed = totals.errors[arm][metric];
  const support = clusters.filter(c => c[metric] > 0);
  const variation = moments(support.map(c => (c.errors[comparator][metric] - c.errors[arm][metric]) / c[metric]));
  const draws = { relative: [], absolute: [] };
  let state = design.bootstrap.seed;
  for (let i = 0; i < design.bootstrap.replicates; i++) {
    let n = 0, b = 0, a = 0;
    for (let j = 0; j < clusters.length; j++) {
      state = (Math.imul(1664525, state) + 1013904223) >>> 0;
      const c = clusters[Math.floor(state * clusters.length / 2 ** 32)];
      n += c[metric];
      b += c.errors[comparator][metric];
      a += c.errors[arm][metric];
    }
    if (b) draws.relative.push(1 - a / b);
    if (n) draws.absolute.push((b - a) / n);
  }
  return {
    comparator, candidateErrors: observed, baselineErrors: baseline, denominator: totals[metric],
    baselineErrorRepositories: clusters.filter(c => c.errors[comparator][metric] > 0).length,
    relativeReduction: round(baseline ? 1 - observed / baseline : null), relativeInterval: interval(draws.relative),
    absoluteReduction: round(div(baseline - observed, totals[metric])), absoluteInterval: interval(draws.absolute),
    equalRepositoryAbsoluteReduction: variation,
  };
}

export function summarize(rows, plans) {
  const usable = rows.filter(r => r.allowed);
  const perRepository = [];
  for (const slot of [...new Set(rows.map(r => r.slot))]) {
    const full = rows.filter(r => r.slot === slot);
    const valid = full.filter(r => r.allowed);
    perRepository.push({ slot, original: full.length, exclusions: dist(full.filter(r => r.excluded).map(r => r.excluded)), ...cluster(valid) });
  }
  const clustered = perRepository.filter(r => r.paired);
  const total = cluster(usable);
  const rates = {};
  for (const mode of modes) {
    rates[mode] = {};
    for (const [metric] of metrics) {
      const support = clustered.filter(c => c[metric]);
      rates[mode][metric] = {
        numerator: total.errors[mode][metric], denominator: total[metric],
        rate: round(div(total.errors[mode][metric], total[metric])),
        equalRepository: moments(support.map(c => c.errors[mode][metric] / c[metric])),
      };
    }
  }
  const contrasts = {};
  for (const arm of comparisons) {
    contrasts[arm] = {};
    for (const [metric, comparator] of metrics) {
      contrasts[arm][metric] = paired(clustered, total, arm, metric, comparator);
    }
  }
  const diagnostics = {};
  for (const arm of ['builtin', 'compiler']) {
    const items = rows.map(r => plans.get(r.id).suggestions?.[arm]).filter(Boolean);
    const cases = items.filter(a => a.includesClaimHelper != null);
    diagnostics[arm] = {
      byUnit: dist(items.map(a => a.status)), abstentions: dist(items.filter(a => a.reason).map(a => a.reason)),
      proposedCountByUnit: items.reduce((n, a) => n + a.count, 0),
      oldEdgeCoverage: { numerator: cases.filter(a => a.includesClaimHelper).length, denominator: cases.length },
    };
  }
  return {
    original: rows.length, oldRepositoryCount: perRepository.length, pairedRepositories: clustered.length,
    paired: total.paired, exclusions: dist(rows.filter(r => r.excluded).map(r => r.excluded)),
    truthBeforePairedExclusions: dist(rows.map(r => r.truth)), pairedTruth: dist(usable.map(r => r.truth)),
    rates, contrasts, diagnostics, discordant: total.discordant, perRepository,
  };
}

export function report(evidence, split) {
  const dir = resolve(evidence, split);
  const obs = read(resolve(dir, 'observations.json'));
  const seal = read(resolve(dir, 'seal.json'));
  assert.equal(obs.split, split);
  assert.equal(obs.sealSha256, digest(resolve(dir, 'seal.json')));
  assert.equal(seal.releaseLockSha256, digest(resolve(evidence, 'releases.json')));
  assert.equal(seal.additionalScripts['statistics.mjs'], digest(resolve(HERE, 'statistics.mjs')));
  assert.equal(seal.scripts['design.json'], digest(resolve(HERE, 'design.json')));
  for (const [file, sha] of Object.entries(seal.inputs)) assert.equal(digest(resolve(dir, file)), sha);
  const releases = read(resolve(evidence, 'releases.json')).rows.filter(r => r.split === split);
  const old = read(resolve(dir, 'old.json')).rows;
  const next = read(resolve(dir, 'next.json')).rows;
  const units = read(resolve(dir, 'blind.json')).units;
  const prepared = read(resolve(dir, 'plans.json'));
  const plans = new Map(prepared.plans.map(p => [p.id, p]));
  assert.equal(units.length, plans.size);
  assert.equal(obs.results.length, units.length);
  const labels = ['still-true', 'missing-caller', 'missing-helper', 'missing-direct-call', 'shape-changed'];
  for (const [index, row] of obs.results.entries()) {
    const unit = units[index];
    assert.ok(plans.has(row.id) && row.id === unit.id && row.slot === unit.slot && row.kind === unit.kind);
    assert.ok(!!row.excluded !== !!row.allowed);
    assert.ok(labels.includes(row.truth) || (row.truth.startsWith('unknown-') && row.excluded));
  }
  const s = {};
  for (const name of ['primary', 'caller', 'neighbor']) s[name] = summarize(obs.results.filter(r => r.kind === name), plans);
  const flow = {
    preregistered: releases.length, metadata: dist(releases.map(r => r.excluded ?? 'accepted')),
    oldPackages: dist(old.map(r => r.excluded ?? 'verified')),
    nextPackages: dist(next.map(r => r.excluded ?? 'verified')),
    oldEligibleFiles: old.reduce((n, r) => n + (r.files?.length ?? 0), 0),
    oldScreen: {}, nextSelectedPaths: next.reduce((n, r) => n + (r.files?.length ?? 0), 0),
  };
  for (const row of prepared.selection) for (const [name, n] of Object.entries(row.counts ?? {})) tally(flow.oldScreen, name, n);
  const result = {
    schema: 'kairos/m6-js-release-results-v1', split, candidate: design.candidate,
    evidence: 'paired-structural-only', observationSha256: digest(resolve(dir, 'observations.json')),
    bootstrap: design.bootstrap, designLimits: design.registeredMinimum, flow, ...s,
    humanSelection: null, humanGap: null, defaultChange: false,
  };
  const file = resolve(dir, 'summary.json');
  const bytes = JSON.stringify(result, null, 2) + '\n';
  if (existsSync(file)) assert.equal(readFileSync(file, 'utf8'), bytes, 'Summary changed');
  else writeFileSync(file, bytes, { flag: 'wx' });
  console.log(JSON.stringify({ split, sha256: digest(file), flow, pairedRepos: s.primary.pairedRepositories,
    paired: s.primary.paired, truth: s.primary.pairedTruth, builtin: s.primary.contrasts.builtin,
    compiler: s.primary.contrasts.compiler, neighbor: s.neighbor.discordant }, null, 2));
  return result;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [evidence, split] = process.argv.slice(2);
  assert.ok(['development', 'holdout'].includes(split));
  report(evidence, split);
}

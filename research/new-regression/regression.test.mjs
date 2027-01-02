import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { here, setup } from './locked.mjs';

const read = name => JSON.parse(readFileSync(resolve(here, 'evidence/' + name + '.json')));
const priorRows = JSON.parse(readFileSync(resolve(here, '../new-probes/evidence/holdout/observations.json'))).results;
const decision = read('decisions');
const report = read('summary');

test('retain original IDs, exclusions, truth and every old-arm decision', () => {
  assert.equal(priorRows.length, 1519);
  assert.equal(decision.records.length, priorRows.length);
  for (const [index, before] of priorRows.entries()) {
    const row = decision.records[index];
    assert.equal(row.id, before.id);
    assert.equal(row.truth, before.truth);
    assert.equal(row.originallyExcluded, before.excluded ?? null);
    assert.deepEqual(row.original, before.allowed ?? null);
    if (!before.allowed) assert.equal(row.revised, null);
    else {
      const { targeted, ...others } = row.revised;
      assert.deepEqual(others, before.allowed);
      if (row.kind !== 'primary') assert.equal(targeted, before.allowed.symbol);
    }
  }
  assert.deepEqual(decision.changes, []);
  assert.deepEqual(decision.losses, []);
  assert.equal(decision.restored.length, 2);
  assert.equal(report.humanComparison, null);
});

test('boundary census separates additions, removals, corrections and unclassified spans', () => {
  const b = read('boundaries'), actual = read('classification'), extra = read('residual');
  assert.equal(b.groups.allOldFiles.files, 2894);
  assert.equal(b.groups.enrolledFiles.files, 133);
  assert.equal(b.perRepository.length, 37);
  assert.equal(actual.rows.length, b.differences.length);
  const keys = new Set(b.differences.map(d => d.anchorId));
  assert.equal(keys.size, 201);
  for (const r of [...actual.rows, ...extra.extra]) assert.ok(keys.has(r.anchorId));
  assert.ok(b.differences.every(d => !d.transition.startsWith('exact -> ')));
  assert.equal(extra.extra.length, 13);
  assert.equal(extra.retainedAccessors.length, 84);
  assert.equal(extra.variables.length, 55);
});

test('guidance adds exactly the one known premise and never expands an unselected control', () => {
  for (const r of decision.records) {
    if (!r.revised) continue;
    if (r.guideReason === 'direct-call') {
      assert.equal(r.kind, 'primary');
      assert.equal(r.revised.targeted, r.revised.reference);
    } else assert.equal(r.revised.targeted, r.revised.symbol);
  }
  assert.equal(report.primary.revised.targeted.stale.denominator, 62);
  assert.equal(report.primary.revised.targeted.extra.numerator, 169);
  assert.equal(report.primary.pairedIntervals[0].relativeReduction, null);
  assert.equal(report.primary.pairedIntervals[2].introduced, 29);
  assert.equal(report.primary.pairedIntervals[3].avoided, 18);
});

test('synthetic demonstrations distinguish the correction from two remaining legacy limitations',
  { skip: process.env.KAIROS_REGRESSION_BUILD !== '1' }, async () => {
    const { before, after, ts } = await setup(process.env.KAIROS_REGRESSION_CACHE, process.env.KAIROS_REGRESSION_REPO);
    const source = 'function badge(): {} { const memo = {};return 3; }';
    const getter = 'class Draft { get rank(){ return 1; } }';
    const variable = 'const walk = () => 1\npaint();';
    const list = (version, text) => version.policy.builtinSymbolExtractor.extractSymbols('fixture.ts', text);
    assert.notEqual(list(before, source)[0].endIndex, source.length);
    assert.equal(list(after, source)[0].endIndex, source.length);
    const statement = ts.createSourceFile('fixture.ts', variable, ts.ScriptTarget.Latest).statements[0];
    for (const build of [before, after]) {
      assert.deepEqual(list(build, getter).map(d => d.symbolPath), ['Draft', 'Draft.get']);
      assert.equal(list(build, variable)[0].endIndex - statement.end, 9);
    }
  });

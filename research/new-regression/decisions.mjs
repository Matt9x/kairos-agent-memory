// Run exactly the sealed assertions. Original exclusions can only appear in diagnostics.
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { setup, store } from './locked.mjs';

function guided(unit, decide, text, parsed) {
  const caller = 'symbol:' + unit.path + '#' + unit.caller;
  const helper = unit.kind === 'primary' ? unit.helper : undefined;
  const result = decide(caller, text, helper);
  const expected = helper ? 'symbol:' + unit.path + '#' + helper : undefined;
  if (result.status === 'suggested') {
    assert.ok(expected, 'Control received a helper');
    assert.deepEqual(result.suggestedSourceIds, [expected]);
    const { callerLine, helperLine, callLines, sourceId } = result.evidence;
    assert.equal(sourceId, expected);
    assert.equal(callerLine, unit.declaration.line);
    assert.equal(helperLine, parsed.fns.get(helper).position.line);
    assert.ok(callLines.includes(unit.call.line));
  } else {
    assert.equal(result.status, 'abstained');
    assert.deepEqual(result.suggestedSourceIds, []);
  }
  return { sources: [caller, ...result.suggestedSourceIds], reason: result.reason };
}

export async function decideAll(cache, repo) {
  const { slots, before, after, locate, blind, scores, plans, evidence } = await setup(cache, repo);
  const records = [], restored = [], changes = [], losses = [];
  const { arms } = before.gate;
  const basePlans = new Map(plans.plans.map(r => [r.id, r]));
  const baseScores = new Map(scores.map(r => [r.id, r]));
  const wanted = new Map(blind.map(r => [r.id, r]));
  let files = 0, available = 0;
  for (const slot of slots) {
    const old = locate('old', slot);
    const sample = before.contract.selectOld(slot, old.row.files, old.dir);
    const selected = plans.selection.find(r => r.slot === slot);
    assert.deepEqual(sample.counts, selected.counts);
    assert.deepEqual(sample.diagnostics, selected.diagnostics);
    const current = locate('next', slot);
    for (const path of new Set(sample.units.map(u => u.path))) {
      files++;
      const rows = sample.units.filter(u => u.path === path);
      const raw = before.contract.checked(old.dir, old.row.files.find(f => f.path === path));
      const tree = before.contract.parse(path, raw);
      const target = after.guide.createDirectReviewAdvisor();
      const variant = module => ({ advise: module.gate.oldAdvisor(path, raw),
        resolveOld: module.gate.resolver(old.dir, path, raw, tree), ...module.gate });
      const v1 = variant(before), v2 = variant(after);

      // Nothing below reads a current file until all six old states for this file exist.
      const prepared = rows.map(unit => {
        const { caller, helper, ...meta } = unit;
        const baseline = wanted.get(unit.id);
        assert.ok(baseline);
        const { package: pkg, oldVersion, notice, ...original } = baseline;
        assert.deepEqual(meta, original);
        assert.equal(before.contract.check(tree, unit), 'still-true');
        const prior = v1.prepareArms(unit, v1.advise, v1.resolveOld);
        assert.deepEqual(prior.plan, basePlans.get(unit.id));
        const updated = v2.prepareArms(unit, v2.advise, v2.resolveOld);
        const guidedChoice = guided(unit, target, raw, tree);
        // Reuse the verified engine to run a sixth independent grounded proposal.
        // Its reference slot is private to this second replay. No source is selected by the scorer.
        const one = v2.prepareArms(unit, u => {
          const strategy = v2.advise(u);
          return { ...strategy, sources: { ...strategy.sources, reference: guidedChoice.sources } };
        }, v2.resolveOld);
        const changedBindings = arms.filter(name => prior.plan.anchors[name].stamp !== updated.plan.anchors[name].stamp);
        const changedAdvice = ['builtin', 'compiler'].filter(name =>
          JSON.stringify(prior.plan.suggestions[name]) !== JSON.stringify(updated.plan.suggestions[name]));
        const upgraded = prior.plan.excluded ? null : v2.evaluate(prior.states, v2.resolveOld);
        return { unit, prior, updated, one, changedBindings, changedAdvice, upgraded, reason: guidedChoice.reason };
      });
      const replacement = current.row.files.find(f => f.path === path);
      const missing = current.row.missing?.[path];
      assert.ok(!!replacement !== !!missing);
      if (replacement) available++;
      const newText = replacement && before.contract.checked(current.dir, replacement);
      const nextTree = replacement && before.contract.parse(path, newText);
      const resolveNew = version => nextTree && version.resolver(current.dir, path, newText, nextTree);
      const a = resolveNew(v1), b = resolveNew(v2);
      for (const { unit, prior, updated, one, changedBindings, changedAdvice, upgraded, reason } of prepared) {
        const registered = baseScores.get(unit.id);
        const truth = missing ? 'unknown-' + missing : before.contract.check(nextTree, unit);
        assert.equal(registered.truth, truth);
        const evaluate = (variant, state, next) => {
          if (state.plan.excluded) return { excluded: state.plan.excluded };
          if (truth.startsWith('unknown-')) return { excluded: truth };
          return variant.evaluate(state.states, next);
        };
        const previous = evaluate(v1, prior, a);
        assert.deepEqual({ id: unit.id, slot, kind: unit.kind, truth, ...previous }, registered,
          'Baseline replay disagrees at ' + unit.id);
        const combined = evaluate(v2, updated, b);
        const guide = evaluate(v2, one, b);
        const invalid = combined.excluded ?? guide.excluded;
        const decisions = invalid ? null : { ...combined.allowed, targeted: guide.allowed.reference };
        if (decisions && unit.kind !== 'primary') assert.equal(decisions.targeted, decisions.symbol);
        const migrated = upgraded?.allowed ? arms.filter(k => !upgraded.allowed[k]) : [];
        const record = {
          id: unit.id, slot, kind: unit.kind, truth, originallyExcluded: registered.excluded ?? null,
          oldBindingChanges: changedBindings, oldAdviceChanges: changedAdvice,
          upgradeBlocks: migrated, upgradeUnknown: upgraded?.excluded ?? null, guideReason: reason,
          original: previous.allowed ?? null, revised: registered.allowed ? decisions : null,
        };
        if (registered.excluded) {
          if (decisions) restored.push({ id: unit.id, slot, kind: unit.kind, truth, excluded: registered.excluded,
            diagnosticOnly: decisions });
          else if (invalid !== registered.excluded) record.changedExclusion = invalid;
        } else if (!decisions) {
          losses.push({ id: unit.id, slot, kind: unit.kind, reason: invalid });
          record.newExclusion = invalid;
        } else {
          const inconsistent = arms.filter(k => previous.allowed[k] !== decisions[k]);
          if (inconsistent.length) changes.push({ id: unit.id, slot, kind: unit.kind, inconsistent });
        }
        records.push(record);
      }
    }
  }
  assert.equal(files, 133);
  assert.equal(available, 98);
  assert.equal(records.length, blind.length);
  assert.equal(new Set(records.map(r => r.id)).size, blind.length);
  assert.deepEqual(records.map(r => r.id), blind.map(r => r.id));
  const payload = { schema: 'kairos/js-known-decisions-v1', files, available, restored, changes, losses, records };
  const sha = store(resolve(evidence, 'decisions.json'), payload);
  console.log(JSON.stringify({ files, available, exclusionsRestoredOutsideRates: restored.length,
    changedRegisteredRows: changes.length, losses: losses.length, sha }));
  return payload;
}

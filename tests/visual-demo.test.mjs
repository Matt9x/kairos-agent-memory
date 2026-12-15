import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, posix } from 'node:path';
import { applyMemoryCommand } from '../src/features/memory/memoryCore.mjs';
import { deploymentIds, deploymentWalkthrough, rankedIds, recall, scope, walkthrough } from '../examples/project-memory.mjs';
import { session } from '../examples/visual/playback.mjs';
import { budgets, choices, placements, rankFrame, relevanceFrame } from '../examples/visual/rank.mjs';

const root = new URL('../', import.meta.url);

test('the browser session exposes the exact snapshots and context from the CLI', () => {
  const frames = [...session()];
  assert.deepEqual(frames.map(({ step, snapshot }) => [step, snapshot]), [...walkthrough()]);
  assert.deepEqual(frames.map(frame => frame.eligible), [
    ['port', 'tests'], ['tests'], ['tests'], ['tests'], ['port', 'tests'],
  ]);
  for (const frame of frames) {
    assert.deepEqual(frame.rankedIds, rankedIds);
    assert.deepEqual(frame.scope, scope);
    assert.deepEqual(frame.context, recall(frame.snapshot, rankedIds, scope));
  }
  // Resuming or restarting the example must not overwrite the prior v1 trace.
  assert.equal(frames[1].snapshot.claims[0].sources[0].sourceVersion, 'v1');
  assert.deepEqual(session().next().value, frames[0]);
});

test('revocation alone blocks the confirmed deployment note before reconciliation', () => {
  const [initial, revoked] = [...session('approval')];
  const [guide, approval, tests] = initial.snapshot.sources;
  assert.deepEqual(revoked.snapshot, {
    ...initial.snapshot, sources: [guide, { ...approval, invalidatedAt: scope.now }, tests],
  });
  assert.equal(revoked.snapshot.claims[0].status, 'confirmed');
  assert.deepEqual(revoked.snapshot.claims[0].sources, [
    { sourceId: 'guide', sourceVersion: 'v1', sourceDigest: null },
    { sourceId: 'approval', sourceVersion: 'v1', sourceDigest: null },
  ]);
  assert.deepEqual(initial.context, ['Deploy build 42.', 'Test with Vitest.']);
  assert.deepEqual(revoked.eligible, ['tests']);
  assert.deepEqual(revoked.context, ['Test with Vitest.']);
});

test('each named dependency is necessary, and losing the test guide only blocks tests', () => {
  const { snapshot } = session('approval').next().value;
  for (const id of ['guide', 'approval', 'test-guide']) {
    const expected = id === 'test-guide' ? ['Deploy build 42.'] : ['Test with Vitest.'];
    for (const sources of [
      snapshot.sources.filter(item => item.id !== id),
      snapshot.sources.map(item => item.id === id ? { ...item, invalidatedAt: scope.now } : item),
    ]) {
      assert.deepEqual(recall({ ...snapshot, sources }, deploymentIds, scope), expected, id);
    }
  }
});

test('replacement, reference refresh and memory confirmation are distinct actions', () => {
  const frames = [...session('approval')];
  assert.deepEqual(frames.map(({ step, snapshot }) => [step, snapshot]), [...deploymentWalkthrough()]);
  assert.deepEqual(frames.map(frame => frame.eligible), [
    ['deploy', 'tests'], ['tests'], ['tests'], ['tests'], ['tests'], ['deploy', 'tests'],
  ]);
  const [initial, , review, renewed, edited, confirmed] = frames.map(frame => frame.snapshot);
  const original = initial.claims[0];
  assert.equal(review.claims[0].status, 'needs_review');
  assert.deepEqual(review.claims[0].sources, original.sources);
  assert.deepEqual(renewed.claims, review.claims);
  assert.equal(renewed.sources[1].sourceVersion, 'v2');
  for (const state of [review, renewed]) {
    assert.throws(() => applyMemoryCommand(state, { ...scope, kind: 'confirm', claimId: 'deploy' }),
      /refresh evidence/i);
  }
  assert.equal(edited.claims[0].status, 'needs_review');
  assert.deepEqual(edited.claims[0].sources, [
    original.sources[0], { ...original.sources[1], sourceVersion: 'v2' },
  ]);
  assert.equal(confirmed.claims[0].status, 'confirmed');
  assert.deepEqual(confirmed.claims[0].sources, edited.claims[0].sources);
  for (const { snapshot, context } of frames) {
    assert.deepEqual(snapshot.claims[1], initial.claims[1]);
    assert.deepEqual(context, recall(snapshot, deploymentIds, scope));
    assert.equal(context.at(-1), 'Test with Vitest.');
  }
});

test('old source replay differs before and after retaining the reconciled claim state', () => {
  const [initial, revoked, reconciled, renewed] = [...session('approval')].map(frame => frame.snapshot);
  const read = (claimsAt, sourcesAt) => recall(
    { ...claimsAt, sources: sourcesAt.sources }, deploymentIds, scope,
  );
  const onlyTests = ['Test with Vitest.'];
  assert.deepEqual(read(revoked, revoked), onlyTests);
  // Reading does not record the revocation in the claim. A caller that
  // presents the same old active v1 as current has hidden the revocation.
  assert.deepEqual(read(revoked, initial), ['Deploy build 42.', ...onlyTests]);
  assert.deepEqual(read(revoked, renewed), onlyTests);
  // Keeping the reconciled claim snapshot prevents this source-only replay.
  // This does not test persistence or an entire snapshot being rolled back.
  assert.deepEqual(read(reconciled, initial), onlyTests);
});

test('the two scenarios can be interleaved and restarted independently', () => {
  const port = session();
  const deploy = session('approval');
  assert.deepEqual(port.next().value, session('port').next().value);
  assert.deepEqual(deploy.next().value, session('approval').next().value);
  assert.equal(deploy.next().value.step, 'Approval revoked');
  assert.equal(port.next().value.step, 'Source changed');
  assert.equal(session('approval').next().value.step, 'Initial');
  assert.equal(deploy.next().value.step, 'Reconciled');
  assert.throws(() => session('unknown').next(), /Unknown memory scenario/);
});

test('the portable file is deterministic and embeds the original modules, including the core', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'kairos-visual-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const file of ['examples', 'src', 'evaluation', 'LICENSE']) {
    cpSync(new URL(file, root), join(dir, file), { recursive: true });
  }
  function build() {
    execFileSync(process.execPath, ['examples/visual/build.mjs'], { cwd: dir });
    return readFileSync(join(dir, 'dist/kairos.html'), 'utf8');
  }
  const page = build();
  assert.equal(build(), page);
  assert.ok(page.includes(readFileSync(new URL('LICENSE', root), 'utf8')));
  assert.doesNotMatch(page, /(?:src|href)="(?!data:|#)/);
  assert.match(page, /default-src 'none'/);
  const css = page.match(/<style>([\s\S]*?)<\/style>/)[1];
  const digest = createHash('sha256').update(css).digest('base64');
  assert.ok(page.includes(`style-src 'sha256-${digest}'`));

  const modules = new Map();
  function verify(url) {
    const script = Buffer.from(url.split(',')[1], 'base64').toString('utf8');
    const [, file] = script.match(/\n\/\/# sourceURL=kairos\/(.+)\n$/);
    const body = script.slice(0, script.lastIndexOf('\n//# sourceURL='));
    const original = body.replace(/from '(data:text\/javascript;base64,[^']+)'/g, (_, nested) => {
      const path = posix.relative(posix.dirname(file), verify(nested));
      return `from '${path.startsWith('.') ? path : './' + path}'`;
    });
    assert.equal(original, readFileSync(new URL(file, root), 'utf8'), file);
    modules.set(file, url);
    return file;
  }
  const [, entry] = page.match(/<script type="module" src="(data:[^"]+)"/);
  assert.equal(verify(entry), 'examples/visual/view.mjs');
  assert.ok(modules.has('src/features/memory/memoryCore.mjs'));
  assert.ok(modules.has('src/data/localDataCore.mjs'));
  const replay = await import(modules.get('examples/visual/replay.mjs'));
  assert.deepEqual(replay.readReplay('#port/2'), { scenario: 'port', step: 2 });
  assert.deepEqual(replay.readReplay('#port/200'), { scenario: 'port', step: 1 });
  assert.equal(replay.replayCode('rank', { leading: 5, budget: 6 }), '#rank/5/6');
  const portable = await import(modules.get('examples/visual/playback.mjs'));
  assert.deepEqual([...portable.session()], [...session()]);
  assert.deepEqual([...portable.session('approval')], [...session('approval')]);
  assert.ok(modules.has('examples/ranked-recall.mjs'));
  const ranked = await import(modules.get('examples/visual/rank.mjs'));
  for (const leading of choices) {
    for (const budget of budgets) assert.deepEqual(ranked.rankFrame(leading, budget), rankFrame(leading, budget));
  }
  for (const placement of placements) {
    for (const depth of budgets) assert.deepEqual(ranked.relevanceFrame(placement, depth), relevanceFrame(placement, depth));
  }
});

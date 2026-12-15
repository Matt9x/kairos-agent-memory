import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { session } from '../examples/visual/playback.mjs';
import { budgets, choices, rankFrame, relevanceFrame } from '../examples/visual/rank.mjs';
import { readReplay, replayCode } from '../examples/visual/replay.mjs';

const expected = new Map();
for (const scenario of ['port', 'approval']) {
  const frames = [...session(scenario)];
  frames.forEach((_, i) => expected.set(`#${scenario}/${i + 1}`, { scenario, step: i + 1 }));
}
for (const budget of budgets) {
  for (const leading of choices) {
    const name = leading === 'empty' ? 'empty' : 'rank/' + leading;
    expected.set(`#${name}/${budget}`, { scenario: 'rank', leading, budget });
  }
}
const pairs = [['front', 3], ['spread', 3], ['spread', 6], ['front', 6]];
pairs.forEach(([leading, budget], i) => {
  expected.set('#relevance/' + (i + 1), { scenario: 'relevance', leading, budget });
});

test('every documented frame has a unique canonical replay code, independent of URL or language', () => {
  assert.equal(expected.size, 25);
  for (const [code, target] of expected) {
    assert.deepEqual(readReplay(code), target);
    assert.equal(replayCode(target.scenario, target), code);
    assert.equal(replayCode(target.scenario, { ...target, path: 'ignored', locale: 'zh' }), code);
    const copy = readReplay(code);
    copy.step = 100;
    assert.deepEqual(readReplay(code), target);
  }
  assert.throws(() => replayCode('port', { step: 0 }), /No replay code/);
  assert.throws(() => replayCode('rank', { leading: 1, budget: 4 }), /No replay code/);
});

test('only exact codes select a state; unrecognized text cannot supply parameters', () => {
  for (const fragment of [
    undefined, null, '', '#', 'port/2', '#PORT/2', '#port/02', '#port/2.0', '#port/+2', '#port/2/',
    '#port/0', '#port/6', '#port/2\n', '#approval/7', '#rank/4/6', '#rank/5/4', '#rank/empty/3',
    '#empty/0', '#relevance/5', '#%70ort/2', '#port/2#extra', '#approval/1?token=data',
    '#../other', '#<b>example</b>', '#port/' + '9'.repeat(1024), '#__proto__',
  ]) {
    assert.deepEqual(readReplay(fragment), { scenario: 'port', step: 1 });
  }
});

test('the four README examples replay real memory checks and a fixed manual relevance label', () => {
  const guide = readFileSync(new URL('../examples/visual/README.md', import.meta.url), 'utf8');
  for (const [code, ids] of [
    ['#port/2', ['tests']], ['#approval/4', ['tests']],
    ['#rank/5/6', ['tests']], ['#relevance/3', ['room', 'report']],
  ]) {
    assert.ok(guide.includes('`' + code + '`'));
    const { scenario, step, leading, budget } = readReplay(code);
    if (step) {
      assert.deepEqual([...session(scenario)][step - 1].eligible, ids);
    } else {
      const frame = (scenario === 'rank' ? rankFrame : relevanceFrame)(leading, budget);
      assert.deepEqual(frame.result.items.map(item => item.id), ids);
      if (scenario === 'relevance') {
        assert.deepEqual(frame.manual.returned.map(item => item.label), ['unrelated', 'relevant']);
      }
    }
  }
});

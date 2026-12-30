// Only authored, closed, fixed JavaScript fixtures are evaluated. No path, input text or package is an operand.
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { createHash } from 'node:crypto';

export const sha = data => createHash('sha256').update(data).digest('hex');
export const subjects = [
  ['forward', 'Forward.read', 'boolean', 'undefined'],
  ['reverse', 'Reverse.read', 'undefined', 'boolean'],
  ['repeated', 'amount', 11, 12],
  ['second-declarator', 'chosen', 21, 22],
  ['method-arrow', 'Overlay.price', 31, 32],
  ['method-reference', 'Alias.quote', 41, 42],
  ['stable-field-neighbor', 'Forward.stable', 51, 51],
  ['stable-method-neighbor', 'Overlay.stable', 52, 52],
  ['stable-function', 'beside', 53, 53],
].map(([id, name, initial, changed]) => Object.freeze({
  id, name, initial, changed, source: 'symbol:fixture.js#' + name, mutable: initial !== changed,
}));
export const affected = subjects.filter(s => s.mutable);
export const controls = subjects.filter(s => !s.mutable);
export const statement = (s, stage) => 'boundarycheck ' + s.id + ' returns ' + JSON.stringify(s[stage]);

function fixture(stage) {
  assert.ok(['initial','changed','corrected'].includes(stage));
  const original = stage === 'initial', corrected = stage === 'corrected';
  const gap = corrected ? ' ' : '\n    ';
  const lines = [
    'class Forward {',
    '  read = () => typeof' + gap + (original ? 'true;' : 'undefined;'),
    '  stable() { return 51; }',
    '}',
    'class Reverse {',
    '  read = () => typeof' + gap + (original ? 'undefined;' : 'true;'),
    '}',
    ...(corrected ? [] : ['var amount = () => 10;']),
    'var amount = () => ' + (original ? 11 : 12) + ';',
    ...(corrected ? ['var chosen = () => 22;'] : [
      'var chosen = () => 20;',
      'var marker = 0, chosen = () => ' + (original ? 21 : 22) + ';',
    ]),
    'class Overlay {',
    ...(corrected ? ['  price() { return 32; }'] : [
      '  price() { return 30; }',
      '  price = () => ' + (original ? 31 : 32) + ';',
    ]),
    '  stable() { return 52; }',
    '}',
    'function early() { return 41; }',
    'function later() { return 42; }',
    'class Alias {',
    ...(corrected ? ['  quote() { return 42; }'] : [
      '  quote() { return 40; }',
      '  quote = ' + (original ? 'early;' : 'later;'),
    ]),
    '}',
    'function beside() { return 53; }',
  ];
  return lines.join('\n') + '\n';
}

export const sources = Object.fromEntries(['initial','changed','corrected'].map(stage => [stage,fixture(stage)]));
export function observations() {
  const expression = '[new Forward().read(),new Reverse().read(),amount(),chosen(),new Overlay().price(),' +
    'new Alias().quote(),new Forward().stable(),new Overlay().stable(),beside()]';
  const result = {};
  for (const [stage, code] of Object.entries(sources)) {
    const values = Array.from(runInNewContext(code + expression, Object.create(null), {
      timeout: 1000, contextCodeGeneration: { strings:false, wasm:false },
    }));
    const target = stage === 'initial' ? 'initial' : 'changed';
    assert.deepEqual(values, subjects.map(s => s[target]));
    result[stage] = { sha256:sha(code), values };
  }
  return result;
}

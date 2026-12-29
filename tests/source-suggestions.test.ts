import assert from 'node:assert/strict';
import test from 'node:test';
import { suggestSourceDependencies } from '../src/code-provenance/sourceSuggestions.js';

const target = 'symbol:src/retry.ts#maxRetries';
const quotaId = 'symbol:src/retry.ts#quota';
const bonusId = 'symbol:src/retry.ts#bonus';
const helpers = 'export function quota() { return 3; }\nfunction bonus() { return 2; }\n';
const caller = (body: string, params = '') => 'export function maxRetries(' + params + ') { ' + body + ' }';

test('suggestions are extra same-file symbol IDs in first-call order, without duplicates', () => {
  for (const [text, ids] of [
    [caller('return quota();'), [quotaId]],
    [caller('return quota() + 1;'), [quotaId]],
    [caller('return bonus() + quota() + bonus();'), [bonusId, quotaId]],
    [caller('/* bonus() */ return quota /* note */ ( )'), [quotaId]],
    ['export function maxRetries(): number { return quota(); }', [quotaId]],
  ] as const) {
    const result = suggestSourceDependencies(target, helpers + text);
    assert.deepEqual(result, { status: 'suggested', suggestedSourceIds: ids }, text);
  }
  const typed = 'function quota(x: number, add: number){return x + add;}'
    + 'function bonus(y?: number){return y ?? 0;}'
    + caller('return quota(x, 2) * bonus(y);', 'x: number, y?: number');
  assert.deepEqual(suggestSourceDependencies(target, typed), {
    status: 'suggested', suggestedSourceIds: [quotaId, bonusId],
  });
  const js = 'symbol:lib/retry.mjs#maxRetries';
  assert.deepEqual(suggestSourceDependencies(js, caller('return quota();') + helpers), {
    status: 'suggested', suggestedSourceIds: ['symbol:lib/retry.mjs#quota'],
  });
});

test('static helpers are not inferred from comments, types, data or transitive calls', () => {
  assert.deepEqual(suggestSourceDependencies(target, helpers + caller('/* quota() */ return 1 + 2;')), {
    status: 'none', suggestedSourceIds: [],
  });
  const indirect = 'function upstream(){ return 3; } function quota(){return upstream();}';
  assert.deepEqual(suggestSourceDependencies(target, indirect + caller('return quota();')), {
    status: 'suggested', suggestedSourceIds: [quotaId],
  });
  for (const text of [
    caller('return "quota()";'),
    caller('return `quota()`;'),
    caller('return /quota()/;'),
    caller('return (quota)();'),
    caller('return policy.quota();'),
    caller('return this.quota();'),
    caller('return policy["quota"]();'),
    caller('return quota?.();'),
    caller('return\nquota();'),
    caller('return /* newline\n*/ quota();'),
    caller('return quota() + unknown();'),
    caller('return maxRetries();'),
    caller('return quota();', 'quota'),
    caller('return quota();', 'quota: () => number'),
    caller('const quota = () => 99; return quota();'),
    caller('function quota(){return 99;} return quota();'),
    caller('return quota(x);', '{x}'),
    caller('return quota();') + 'function quota() {return 99;}',
    caller('return quota();') + 'function maxRetries() {return 99;}',
    caller('return quota();') + 'quota = () => 99;',
    caller('return quota();') + 'function mutate(){ quota = () => 99; }',
    caller('return alias();') + 'const alias = quota;',
    'const maxRetries = () => quota();',
  ]) {
    const result = suggestSourceDependencies(target, helpers + text);
    assert.equal(result.status, 'abstained', text);
    assert.deepEqual(result.suggestedSourceIds, [], text);
    assert.ok(result.reason, text);
  }
});

test('unsupported sources and unresolved declarations abstain without echoing input', () => {
  for (const id of [
    'file:src/retry.ts', 'symbol:src/retry.py#maxRetries',
    'symbol:../retry.ts#maxRetries', 'symbol:node_modules/demo/retry.ts#maxRetries',
    'symbol:src/retry.ts#Missing', 'symbol:src/retry.ts#C.maxRetries',
  ]) {
    const result = suggestSourceDependencies(id, helpers + caller('return quota();') + '// secret-fixture');
    assert.equal(result.status, 'abstained');
    assert.deepEqual(result.suggestedSourceIds, []);
    assert.equal(JSON.stringify(result).includes('secret-fixture'), false);
    assert.equal(JSON.stringify(result).includes(id), false);
  }
  const unresolved = 'import {quota} from "./quota.js";' + caller('return quota();');
  assert.equal(suggestSourceDependencies(target, unresolved).status, 'abstained');
  assert.equal(suggestSourceDependencies(target, caller('return quota();')).status, 'abstained');
  assert.equal(suggestSourceDependencies(target, '').status, 'abstained');
});

test('a named function expression is not a visible top-level declaration', () => {
  for (const text of [
    '(function quota(){return 3;})(); function maxRetries(){return quota();}',
    'void function quota(){return 3;} function maxRetries(){return quota();}',
    'function quota(){return 3;} (function maxRetries(){return quota();})();',
    'function quota(){return 3;} function maxRetries(){return quota();} eval("quota = fn")',
  ]) {
    const result = suggestSourceDependencies('symbol:demo.js#maxRetries', text);
    assert.equal(result.status, 'abstained');
    assert.deepEqual(result.suggestedSourceIds, []);
  }
});

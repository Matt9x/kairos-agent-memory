import assert from 'node:assert/strict';
import test from 'node:test';
import { createCompilerAdvisor } from '../examples/compiler-suggestions.js';
import { suggestSourceDependencies } from '../src/code-provenance/sourceSuggestions.js';

const target = 'symbol:policy.ts#limit';
const helper = 'function quota(i: number) { return i * 2; }';
const code = (body: string) => helper + '\nexport function limit(i: number) { ' + body + ' }';

test('compiler advisor resolves only top-level direct identifiers in the supplied file', () => {
  const suggest = createCompilerAdvisor();
  const src = code('if (i < 0) return 0; return Math.max(1, quota(i));');
  assert.equal(suggestSourceDependencies(target, src).status, 'abstained');
  assert.deepEqual(suggest(target, src), { status: 'suggested', suggestedSourceIds: ['symbol:policy.ts#quota'] });
  const js = 'export function quota(){return 2;} export function limit(){return quota();}';
  assert.deepEqual(suggest('symbol:policy.js#limit', js).suggestedSourceIds, ['symbol:policy.js#quota']);
  const withImport = 'import { other } from "./never-load";\n' + code('return other(quota(i));');
  assert.deepEqual(suggest(target, withImport).suggestedSourceIds, ['symbol:policy.ts#quota']);
});

test('no suggestion for shadowed, rebound, ambiguous, nested or indirect calls', () => {
  const suggest = createCompilerAdvisor();
  for (const src of [
    code('let quota = () => 4; return quota();'),
    code('const alias = quota; return alias(i);'),
    code('return obj.quota(i);'),
    code('return () => quota(i);'),
    code('return limit(i);'),
    code('return quota(i);') + '\nquota = other;',
    code('return quota(i);') + '\n({quota} = other);',
    code('return quota(i);') + '\nfunction quota(){return 1;}',
    code('return quota(i);') + '\neval("no execution");',
    code('return quota('),
  ]) assert.deepEqual(suggest(target, src).suggestedSourceIds, []);
  assert.deepEqual(suggest('symbol:../x.ts#limit', code('return quota(i);')).suggestedSourceIds, []);
  assert.equal(suggest('symbol:test.py#limit', 'def limit(): pass').status, 'abstained');
});

test('source changes invalidate the one-file analysis and returned arrays are isolated', () => {
  const suggest = createCompilerAdvisor();
  const src = code('return quota(i);');
  suggest(target, src).suggestedSourceIds.length = 0;
  assert.equal(suggest(target, src).suggestedSourceIds.length, 1);
  assert.equal(suggest(target, code('return 3;')).suggestedSourceIds.length, 0);
  assert.equal(suggest(target, src).suggestedSourceIds.length, 1);
});

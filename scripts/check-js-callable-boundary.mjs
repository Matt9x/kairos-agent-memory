// Optional, isolated diagnosis of the previously excluded old declaration.
// The only files opened in the supplied directory are two byte-pinned data inputs.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { resolveRepoPath } from '../dist-test/src/code-provenance/sourceUri.js';
import * as policy from '../dist-test/src/code-provenance/symbolResolver.js';

const root = process.argv[2];
if (!root || process.argv.length !== 3) throw new Error('Expected the local old-release slot 25 directory');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
function verified(path, expected) {
  const bytes = readFileSync(resolveRepoPath(root, path));
  assert.equal(hash(bytes), expected, 'Unexpected archive member');
  return bytes;
}
verified('LICENSE.txt', 'c91de20bdc82cf4db26ac49e77670ca864a3c1da4179606eefe32436aa114d98');
const path = 'src/locales/fr/constants.ts';
const old = verified(path, 'f3261af36cd8defa1dedafb59176df92db064133b0b899e740854b1007bfd730');
const text = old.toString('utf8').replace(/\r\n?/g, '\n');
const tree = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, false);
assert.equal(tree.parseDiagnostics.length, 0);
const line = i => tree.getLineAndCharacterOfPosition(i).line + 1;
const declarations = tree.statements.filter(n => ts.isFunctionDeclaration(n) && n.name && line(n.getStart(tree)) === 168);
assert.equal(declarations.length, 1);
const [declaration] = declarations;
const symbol = policy.builtinSymbolExtractor.extractSymbols(path, text)
  .find(item => item.symbolPath === declaration.name.text);
assert.ok(symbol);
assert.equal(symbol.startIndex, declaration.getStart(tree));
const result = {
  assertion: 'e7632b067f0ec582374f4e4d',
  evidence: 'post-hoc-old-boundary-only',
  boundary: policy.BUILTIN_JS_CALLABLE_BOUNDARY_VERSION ?? 'legacy',
  normalization: policy.BUILTIN_SYMBOL_NORMALIZATION_VERSION,
  compiler: ts.version,
  expected: [line(declaration.getStart(tree)), line(declaration.end - 1)],
  observed: [symbol.startLine, symbol.endLine],
  endDeltaUTF16: symbol.endIndex - declaration.end,
  digest: hash(policy.normalizeJsCode(text.slice(symbol.startIndex, symbol.endIndex))),
};
if (result.boundary === 'legacy') {
  assert.equal(result.endDeltaUTF16, -372);
  assert.equal(result.digest, '8c95dc592c0355fcbfd734764001bb08d390d175a73895eb64a6939329c00181');
} else {
  assert.equal(result.endDeltaUTF16, 0);
  assert.deepEqual(result.observed, result.expected);
}
console.log(JSON.stringify(result));

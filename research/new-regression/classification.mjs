// Determine what the old lexer actually captured at a removed range.
// This is a secondary source-coordinate audit, separate from primary claim validity.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { setup, store } from './locked.mjs';

export async function classify(cache, repo) {
  const { before, after, evidence, ts, slots, locate } = await setup(cache, repo);
  const audit = JSON.parse(readFileSync(resolve(evidence, 'boundaries.json'), 'utf8'));
  const changes = new Map(audit.differences.map(d => [d.anchorId, d]));
  const rows = [], counts = {}, scoped = {}, kept = {}, wrongBefore = {}, wrongAfter = {};
  function inc(target, name) { target[name] = (target[name] ?? 0) + 1; }
  for (const slot of slots) {
    const { dir, row } = locate('old', slot);
    for (const file of row.files) {
      const text = before.contract.checked(dir, file);
      const tree = ts.createSourceFile(file.path, text, ts.ScriptTarget.Latest, true,
        /\.[cm]?js$/i.test(file.path) ? ts.ScriptKind.JS : ts.ScriptKind.TS);
      assert.equal(tree.parseDiagnostics.length, 0);
      const starts = new Map(), declarations = new Map(), functionExpressions = new Map();
      function register(id, n, kind, body) {
        const location = { id, kind, hasBody: !!body, start: n.getStart(tree), end: n.end };
        starts.set(location.start, location);
        if (!id) return;
        if (!declarations.has(id)) declarations.set(id, []);
        declarations.get(id).push(location);
      }
      function nameOf(node) {
        return node?.name && ts.isIdentifier(node.name) ? node.name.text : null;
      }
      for (const statement of tree.statements) {
        if (ts.isClassDeclaration(statement) && statement.name) {
          const key = statement.name.text;
          register(key, statement, 'class', true);
          for (const member of statement.members) {
            const type = ts.isConstructorDeclaration(member) ? 'constructor' :
              ts.isGetAccessor(member) ? 'getter' : ts.isSetAccessor(member) ? 'setter' :
              ts.isMethodDeclaration(member) ? 'method' : ts.isPropertyDeclaration(member) ? 'field' : null;
            if (!type) continue;
            const name = type === 'constructor' ? 'constructor' : nameOf(member);
            register(name ? key + '.' + name : null, member, type, member.body ?? member.initializer);
          }
        }
        if (ts.isFunctionDeclaration(statement) && statement.name) register(statement.name.text, statement, 'function', statement.body);
        if (ts.isVariableStatement(statement)) {
          const list = statement.declarationList.declarations;
          if (list.length === 1) register(nameOf(list[0]), statement, 'variable', list[0].initializer);
        }
        if (ts.isInterfaceDeclaration(statement)) register(nameOf(statement), statement, 'interface', true);
        if (ts.isEnumDeclaration(statement)) register(nameOf(statement), statement, 'enum', true);
        if (ts.isTypeAliasDeclaration(statement)) register(nameOf(statement), statement, 'type', true);
      }
      function expressions(node) {
        if (ts.isFunctionExpression(node) && node.name) functionExpressions.set(node.getStart(tree), node.end);
        ts.forEachChild(node, expressions);
      }
      expressions(tree);
      const extract = api => new Map(api.policy.builtinSymbolExtractor.extractSymbols(file.path, text).map(d => [d.symbolPath, d]));
      const a = extract(before), b = extract(after);

      function inspect(name, d) {
        if (!d) return 'absent';
        const parsed = starts.get(d.startIndex);
        if (!parsed) return functionExpressions.has(d.startIndex) ? 'named-expression' : 'outside-scope';
        if (!parsed.id) return 'computed-or-other-name';
        if (parsed.id !== name) return parsed.kind + '-wrong-name';
        if (!parsed.hasBody) return 'no-implementation';
        const candidates = declarations.get(name);
        if (candidates.length !== 1) return 'multiple-declarations';
        if (parsed.end !== d.endIndex) return parsed.kind + '-wrong-end';
        return 'exact-' + parsed.kind;
      }

      for (const name of new Set([...a.keys(), ...b.keys()])) {
        const key = before.contract.key('anchor', slot, 'symbol:' + file.path + '#' + name);
        const x = inspect(name, a.get(name)), y = inspect(name, b.get(name));
        if (x !== 'absent') inc(wrongBefore, x);
        if (y !== 'absent') inc(wrongAfter, y);
        const change = changes.get(key);
        if (!change) {
          assert.equal(x, y);
          inc(kept, x);
          continue;
        }
        const transition = x + ' -> ' + y;
        inc(counts, transition);
        if (change.enrolled) inc(scoped, transition);
        rows.push({ anchorId: key, slot, oldRange: x, revisedRange: y });
      }
    }
  }
  assert.equal(rows.length, changes.size);
  const output = { schema: 'kairos/js-old-actual-ranges-v1', allDescriptorsBefore: wrongBefore, allDescriptorsAfter: wrongAfter,
    unchanged: kept, changed: counts, enrolledChanges: scoped, rows };
  console.log(JSON.stringify({ counts, scoped, kept, sha256: store(resolve(evidence, 'classification.json'), output) }));
}

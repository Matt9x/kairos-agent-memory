// Post-hoc follow-up for removals outside simple top-level declarations and retained non-callable issues.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { setup, store } from './locked.mjs';

export async function residual(cache, repo) {
  const { before, after, evidence, ts, slots, locate } = await setup(cache, repo);
  const read = name => JSON.parse(readFileSync(resolve(evidence, name + '.json')));
  const details = read('classification');
  const unclassified = new Set(details.rows.filter(r => r.oldRange === 'outside-scope').map(r => r.anchorId));
  const extra = [], retainedAccessors = [], variables = [];
  for (const slot of slots) {
    const { dir, row } = locate('old', slot);
    for (const file of row.files) {
      const text = before.contract.checked(dir, file);
      const source = ts.createSourceFile(file.path, text, ts.ScriptTarget.Latest, true,
        /\.[cm]?js$/i.test(file.path) ? ts.ScriptKind.JS : ts.ScriptKind.TS);
      assert.equal(source.parseDiagnostics.length, 0);
      const load = mod => new Map(mod.policy.builtinSymbolExtractor.extractSymbols(file.path, text).map(s => [s.symbolPath, s]));
      const legacy = load(before), current = load(after);
      function tokenAt(node, index) {
        for (const child of node.getChildren(source)) {
          if (child.getStart(source) <= index && child.end > index) return tokenAt(child, index);
        }
        return node;
      }
      for (const [name, symbol] of legacy) {
        if (current.has(name)) continue;
        const anchorId = before.contract.key('anchor', slot, 'symbol:' + file.path + '#' + name);
        if (!unclassified.has(anchorId)) continue;
        const first = tokenAt(source, symbol.startIndex);
        const property = ts.findAncestor(first, n => ts.isGetAccessor(n) || ts.isSetAccessor(n));
        if (property && ts.isClassExpression(property.parent) && ts.isIdentifier(property.name) &&
            property.getStart(source) === symbol.startIndex && property.end === symbol.endIndex &&
            !name.endsWith('.' + property.name.text)) {
          extra.push({ anchorId, slot, classification: ts.isGetAccessor(property) ? 'class-expression-getter-wrong-name' :
            'class-expression-setter-wrong-name' });
          continue;
        }
        assert.equal(first.kind, ts.SyntaxKind.NullKeyword);
        assert.ok(ts.isCallExpression(first.parent) && ts.isPropertyDeclaration(first.parent.parent));
        extra.push({ anchorId, slot, classification: 'method-started-inside-property-initializer' });
      }
      function members(node) {
        if (ts.isGetAccessor(node) || ts.isSetAccessor(node)) {
          if (ts.isIdentifier(node.name)) {
            for (const [name, descriptor] of current) {
              if (descriptor.kind !== 'method' || descriptor.startIndex !== node.getStart(source) ||
                  name.endsWith('.' + node.name.text)) continue;
              const anchorId = before.contract.key('anchor', slot, 'symbol:' + file.path + '#' + name);
              assert.deepEqual(legacy.get(name), descriptor);
              retainedAccessors.push({ slot, anchorId, line: descriptor.startLine,
                type: ts.isGetAccessor(node) ? 'getter-wrong-name' : 'setter-wrong-name' });
            }
          }
        }
        ts.forEachChild(node, members);
      }
      members(source);
      for (const n of source.statements) {
        if (!ts.isVariableStatement(n) || n.declarationList.declarations.length !== 1) continue;
        const def = n.declarationList.declarations[0];
        if (!ts.isIdentifier(def.name)) continue;
        const name = def.name.text;
        const d = current.get(name);
        if (!d || d.startIndex !== n.getStart(source) || d.endIndex === n.end) continue;
        assert.deepEqual(legacy.get(name), d);
        const fn = def.initializer && (ts.isArrowFunction(def.initializer) || ts.isFunctionExpression(def.initializer));
        const norm = after.policy.normalizeJsCode;
        variables.push({
          slot, anchorId: before.contract.key('anchor', slot, 'symbol:' + file.path + '#' + name),
          line: d.startLine, directFunctionInitializer: !!fn, delta: d.endIndex - n.end,
          normalizedTextChanged: norm(text.slice(d.startIndex, d.endIndex)) !== norm(text.slice(d.startIndex, n.end)),
        });
      }
    }
  }
  assert.equal(extra.length, unclassified.size);
  const classify = (rows, field) => rows.reduce((c, r) => { c[r[field]] = (c[r[field]] ?? 0) + 1; return c; }, {});
  const counts = { removals: classify(extra, 'classification'), retainedAccessors: classify(retainedAccessors, 'type'),
    variableEndDifferences: variables.length, earlier: variables.filter(v => v.delta < 0).length,
    later: variables.filter(v => v.delta > 0).length, directFunctionInitializers: variables.filter(v => v.directFunctionInitializer).length,
    differentCanonicalText: variables.filter(v => v.normalizedTextChanged).length };
  const result = { schema: 'kairos/js-old-remaining-v1', counts, extra, retainedAccessors, variables };
  console.log(JSON.stringify({ counts, sha256: store(resolve(evidence, 'residual.json'), result) }));
}

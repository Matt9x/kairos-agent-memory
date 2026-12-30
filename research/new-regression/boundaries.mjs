// All eligible old files for the original 37 owners, with the 133 enrolled files separated.
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { setup, store, hash } from './locked.mjs';

function reference(ts, path, text) {
  const tree = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, false,
    /\.[cm]?js$/i.test(path) ? ts.ScriptKind.JS : ts.ScriptKind.TS);
  assert.equal(tree.parseDiagnostics.length, 0, 'Expected registered parseable old file');
  const names = new Map();
  function add(key, kind, node, eligible = true) {
    const start = node.getStart(tree);
    const end = node.end;
    const span = { kind, start, end, lines: [tree.getLineAndCharacterOfPosition(start).line + 1,
      tree.getLineAndCharacterOfPosition(end - 1).line + 1] };
    names.set(key, names.has(key) || !eligible ? null : span);
  }
  for (const node of tree.statements) {
    if (ts.isFunctionDeclaration(node) && node.name) add(node.name.text, 'declaration', node, !!node.body);
    else if (ts.isClassDeclaration(node) && node.name) {
      const owner = node.name.text;
      add(owner, 'class', node);
      for (const member of node.members) {
        if (ts.isConstructorDeclaration(member)) add(owner + '.constructor', 'method', member, !!member.body);
        if (ts.isMethodDeclaration(member) && ts.isIdentifier(member.name))
          add(owner + '.' + member.name.text, 'method', member, !!member.body);
        if (ts.isPropertyDeclaration(member) && ts.isIdentifier(member.name) && member.initializer &&
          (ts.isArrowFunction(member.initializer) || ts.isFunctionExpression(member.initializer)))
          add(owner + '.' + member.name.text, 'method', member);
      }
    } else if (ts.isInterfaceDeclaration(node)) add(node.name.text, 'interface', node);
    else if (ts.isEnumDeclaration(node)) add(node.name.text, 'enum', node);
    else if (ts.isTypeAliasDeclaration(node)) add(node.name.text, 'type', node);
    else if (ts.isVariableStatement(node) && node.declarationList.declarations.length === 1) {
      const def = node.declarationList.declarations[0];
      if (ts.isIdentifier(def.name) && def.initializer &&
        (ts.isArrowFunction(def.initializer) || ts.isFunctionExpression(def.initializer)))
        add(def.name.text, 'variable', node);
    }
  }
  return names;
}

function extract(module, path, text) {
  const api = module.policy.builtinSymbolExtractor;
  const map = new Map();
  for (const d of api.extractSymbols(path, text)) {
    assert.ok(!map.has(d.symbolPath));
    map.set(d.symbolPath, { kind: d.kind, start: d.startIndex, end: d.endIndex, lines: [d.startLine, d.endLine],
      sha256: hash(api.normalizeSymbol(text.slice(d.startIndex, d.endIndex), path)) });
  }
  return map;
}

const status = (ref, item) => {
  if (ref === null) return 'ambiguous-or-signature';
  if (!ref) return 'outside-reference';
  if (!item) return 'absent';
  const kind = ['declaration', 'variable'].includes(ref.kind) ? 'function' : ref.kind;
  return item.start === ref.start && item.end === ref.end && item.kind === kind &&
    item.lines[0] === ref.lines[0] && item.lines[1] === ref.lines[1] ? 'exact' : 'mismatch';
};

function counters() {
  return { files: 0, before: 0, after: 0, unchanged: 0, added: 0, removed: 0, modified: 0,
    digestChanged: 0, changesByKind: {}, referenceTransitions: {}, topLevelFunctionTransitions: {} };
}

const increase = (m, name) => { m[name] = (m[name] ?? 0) + 1; };

export async function inspect(cache, repo) {
  const { before, after, locate, slots, blind, evidence, ts } = await setup(cache, repo);
  const directory = resolve(evidence, 'boundaries.json');
  const groups = { allOldFiles: counters(), enrolledFiles: counters(), otherScreenedFiles: counters() };
  const perRepository = [], differences = [];
  const enrolled = new Set(blind.map(u => u.slot + '\0' + u.path));
  for (const slot of slots) {
    const { dir, row } = locate('old', slot);
    const per = { slot, ...counters() };
    perRepository.push(per);
    for (const file of row.files) {
      const selected = enrolled.has(slot + '\0' + file.path);
      const buckets = [groups.allOldFiles, selected ? groups.enrolledFiles : groups.otherScreenedFiles, per];
      const text = before.contract.checked(dir, file);
      const expected = reference(ts, file.path, text);
      const a = extract(before, file.path, text), b = extract(after, file.path, text);
      for (const bucket of buckets) {
        bucket.files++;
        bucket.before += a.size;
        bucket.after += b.size;
      }
      for (const key of new Set([...a.keys(), ...b.keys(), ...expected.keys()])) {
        const x = a.get(key), y = b.get(key), ref = expected.get(key);
        const transition = status(ref, x) + ' -> ' + status(ref, y);
        const delta = !x && !y ? null : !x ? 'added' : !y ? 'removed' :
          JSON.stringify(x) === JSON.stringify(y) ? 'unchanged' : 'modified';
        for (const bucket of buckets) {
          increase(bucket.referenceTransitions, transition);
          if (ref?.kind === 'declaration') increase(bucket.topLevelFunctionTransitions, transition);
          if (!delta) continue;
          bucket[delta]++;
          if (x && y && x.sha256 !== y.sha256) bucket.digestChanged++;
          if (delta !== 'unchanged') increase(bucket.changesByKind, ref?.kind ?? 'unclassified');
        }
        if (delta && delta !== 'unchanged') {
          const anchorId = before.contract.key('anchor', slot, 'symbol:' + file.path + '#' + key);
          const detail = { slot, enrolled: selected, fileSha256: file.sha256, anchorId,
            delta, transition, before: x ?? null, after: y ?? null, independent: ref ?? null };
          differences.push(detail);
          if (transition.startsWith('exact -> ') && transition !== 'exact -> exact') {
            console.log('Investigate', slot, file.sha256, anchorId, transition);
          }
        }
      }
    }
  }
  assert.equal(groups.allOldFiles.files, 2894);
  assert.equal(groups.enrolledFiles.files, 133);
  for (const c of [...Object.values(groups), ...perRepository]) {
    assert.equal(c.before, c.unchanged + c.modified + c.removed);
    assert.equal(c.after, c.unchanged + c.modified + c.added);
  }
  const sum = store(directory, { schema: 'kairos/js-known-boundaries-v1', groups, perRepository, differences });
  console.log(JSON.stringify({ groups, changed: differences.length, sha256: sum }));
}

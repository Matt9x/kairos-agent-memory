// Independent structural assertions. This module imports no Kairos code.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve, relative, sep, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';

export const HERE = fileURLToPath(new URL('.', import.meta.url));
export const ROOT = existsSync(resolve(HERE, '../../src/code-provenance'))
  ? resolve(HERE, '../..') : resolve(HERE, '../hold');
const ts = createRequire(resolve(ROOT, 'package.json'))('typescript');
assert.equal(ts.version, '5.9.3');
export const compilerVersion = ts.version;
export const json = path => JSON.parse(readFileSync(path, 'utf8'));
export const design = json(resolve(HERE, 'design.json'));
export const hash = bytes => createHash('sha256').update(bytes).digest('hex');
export const hashFile = path => hash(readFileSync(path));
export const key = (...parts) => hash([design.seed, ...parts].join('\0'));
export const compare = (a, b) => a === b ? 0 : a < b ? -1 : 1;
export const count = (record, name, amount = 1) => { record[name] = (record[name] ?? 0) + amount; };
export const encode = data => JSON.stringify(data, null, 2) + '\n';

export function lock(path, data) {
  const body = encode(data);
  if (existsSync(path)) assert.equal(hashFile(path), hash(body), 'Reproduction differs from frozen output');
  else writeFileSync(path, body, { flag: 'wx' });
  return hash(body);
}

export function checked(base, record) {
  const path = record.path;
  assert.ok(/^[A-Za-z0-9@_.\/-]+$/.test(path) && path.split('/').every(s => s && !s.startsWith('.')));
  const file = realpathSync(resolve(base, path));
  const rel = relative(realpathSync(base), file);
  assert.ok(!isAbsolute(rel) && rel.split(sep)[0] !== '..');
  const bytes = readFileSync(file);
  assert.equal(hash(bytes), record.sha256, 'Snapshot bytes changed');
  return bytes.toString('utf8').replace(/\r\n?/g, '\n');
}

function shape(node) {
  const slots = node.parameters.map(p => {
    const binding = ts.isObjectBindingPattern(p.name) ? 'object' : ts.isArrayBindingPattern(p.name) ? 'array' : 'ordinary';
    return [binding, !!p.questionToken, !!p.dotDotDotToken, !!p.initializer];
  });
  return { slots, async: !!ts.getModifiers(node)?.some(m => m.kind === ts.SyntaxKind.AsyncKeyword), generator: !!node.asteriskToken };
}

export function parse(path, source) {
  try {
    const tree = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, false,
      /\.[cm]?js$/i.test(path) ? ts.ScriptKind.JS : ts.ScriptKind.TS);
    if (tree.parseDiagnostics?.length !== 0) return null;
    const fns = new Map();
    const position = i => {
      const p = tree.getLineAndCharacterOfPosition(i);
      return { line: p.line + 1, column: p.character + 1 };
    };
    for (const node of tree.statements) {
      if (!ts.isFunctionDeclaration(node) || !node.name) continue;
      const name = node.name.text;
      if (!node.body || fns.has(name)) {
        fns.set(name, null);
        continue;
      }
      const start = node.getStart(tree);
      const end = node.end;
      fns.set(name, { node, start, end, position: position(start), endLine: position(end - 1).line,
        shape: shape(node), calls: new Map() });
    }
    for (const [caller, fn] of fns) {
      if (!fn) continue;
      function collect(node) {
        if (ts.isFunctionLike(node) || ts.isClassLike(node)) return;
        if (ts.isCallExpression(node) && !node.questionDotToken && ts.isIdentifier(node.expression)) {
          const name = node.expression.text;
          if (name !== caller && fns.get(name) && !fn.calls.has(name)) fn.calls.set(name, position(node.getStart(tree)));
        }
        ts.forEachChild(node, collect);
      }
      collect(fn.node.body);
    }
    return { fns };
  } catch (error) {
    if (error instanceof RangeError) return null;
    throw error;
  }
}

// Re-run the predicate from the named declaration and the old slot specification.
// This second traversal does not consume the edge collector or any advisor output.
export function check(parsed, unit) {
  if (!parsed) return 'unknown-syntax';
  const { caller, helper, expected } = unit;
  const target = parsed.fns.get(caller);
  const other = parsed.fns.get(helper ?? caller);
  if (target === null || other === null) return 'unknown-declaration';
  if (!target) return 'missing-caller';
  if (!other) return 'missing-helper';
  if (helper != null) {
    const todo = [target.node.body];
    let found = false;
    while (todo.length && !found) {
      const n = todo.pop();
      if (ts.isFunctionLike(n) || ts.isClassLike(n)) continue;
      if (n.kind === ts.SyntaxKind.CallExpression && !n.questionDotToken &&
        n.expression.kind === ts.SyntaxKind.Identifier && n.expression.text === helper) found = true;
      else ts.forEachChild(n, child => { todo.push(child); });
    }
    if (!found) return 'missing-direct-call';
  }
  const declaration = other.node;
  if (expected.async !== !!declaration.modifiers?.find(m => m.kind === ts.SyntaxKind.AsyncKeyword) ||
      expected.generator !== !!declaration.asteriskToken ||
      declaration.parameters.length !== expected.slots.length) return 'shape-changed';
  for (const [i, param] of declaration.parameters.entries()) {
    const [binding, optional, rest, initialized] = expected.slots[i];
    const kind = param.name.kind;
    if (kind !== { ordinary: ts.SyntaxKind.Identifier, object: ts.SyntaxKind.ObjectBindingPattern,
      array: ts.SyntaxKind.ArrayBindingPattern }[binding] || !!param.questionToken !== optional ||
      !!param.dotDotDotToken !== rest || !!param.initializer !== initialized) return 'shape-changed';
  }
  return 'still-true';
}

export function selectOld(slot, files, base) {
  const counts = {
    checked: 0, syntaxFailures: 0, ambiguousOldNames: 0, declarations: 0, withoutEdge: 0,
    edges: 0, filesWithEdge: 0, deferredFiles: 0, edgesBeyondFileCap: 0, edgesBeyondUnitCap: 0,
    selectedFiles: 0, primary: 0, caller: 0, neighbor: 0, neighborsBeyondCap: 0,
  };
  const candidates = [];
  const diagnostics = [];
  for (const file of files) {
    const parsed = parse(file.path, checked(base, file));
    counts.checked++;
    if (!parsed) { counts.syntaxFailures++; diagnostics.push(file.path); continue; }
    const edges = [];
    for (const [caller, decl] of parsed.fns) {
      if (!decl) { counts.ambiguousOldNames++; continue; }
      counts.declarations++;
      for (const helper of decl.calls.keys()) {
        edges.push({ path: file.path, caller, helper, rank: key(file.path, caller, helper) });
      }
    }
    if (!edges.length) { counts.withoutEdge++; continue; }
    counts.edges += edges.length;
    candidates.push({ file, edges, rank: key(file.path) });
  }
  candidates.sort((a, b) => b.edges.length - a.edges.length || compare(a.rank, b.rank));
  counts.filesWithEdge = candidates.length;
  const top = candidates.slice(0, design.screen.filePairs);
  counts.deferredFiles = candidates.length - top.length;
  const available = top.flatMap(f => f.edges).sort((a, b) => compare(a.rank, b.rank));
  counts.edgesBeyondFileCap = counts.edges - available.length;
  const selected = available.slice(0, design.screen.edgesPerRepo);
  counts.edgesBeyondUnitCap = available.length - selected.length;
  const units = [];
  for (const { file } of top) {
    const rows = selected.filter(e => e.path === file.path);
    if (!rows.length) continue;
    counts.selectedFiles++;
    const parsed = parse(file.path, checked(base, file));
    function add(kind, caller, helper = null) {
      const decl = parsed.fns.get(caller);
      const expected = parsed.fns.get(helper ?? caller).shape;
      const unit = { slot, path: file.path, sha256: file.sha256, kind, caller, helper, expected,
        id: key('assertion', slot, file.path, kind, caller, helper ?? '').slice(0, 24),
        declaration: decl.position, call: helper == null ? null : decl.calls.get(helper) };
      units.push(unit);
      counts[kind]++;
    }
    for (const { caller, helper } of rows) add('primary', caller, helper);
    for (const name of new Set(rows.map(r => r.caller))) add('caller', name);
    const endpoints = new Set(rows.flatMap(e => [e.caller, e.helper]));
    const others = [...parsed.fns.keys()].filter(n => parsed.fns.get(n) && !endpoints.has(n));
    others.sort((a, b) => compare(key(file.path, a), key(file.path, b)));
    for (const name of others.slice(0, design.screen.neighborsPerFile)) add('neighbor', name);
    counts.neighborsBeyondCap += Math.max(0, others.length - design.screen.neighborsPerFile);
  }
  assert.equal(counts.primary + counts.edgesBeyondFileCap + counts.edgesBeyondUnitCap, counts.edges);
  return { units, counts, diagnostics };
}

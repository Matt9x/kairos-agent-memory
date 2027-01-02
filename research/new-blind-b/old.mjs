// Old material only. Read registered metadata and byte-pinned source data. Never import a data file.
import { readFileSync, realpathSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve, relative, isAbsolute, sep, dirname } from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';

export const here = fileURLToPath(new URL('.', import.meta.url));
export const project = existsSync(resolve(here, '../../src/code-provenance')) ? resolve(here, '../..') : resolve(here, '../qualified');
export const study = resolve(project, 'research/new-semantic');
export const sha = bytes => createHash('sha256').update(bytes).digest('hex');
export const privateDir = resolve(here, 'cache/old-review');
export const announcement = 'kairos/m6-lexical-b/owner-starter/1';
export const serialize = data => Buffer.from(JSON.stringify(data) + '\n');
export const read = name => JSON.parse(readFileSync(name, 'utf8'));
export const key = (...values) => sha(JSON.stringify(['kairos-m6-helper-facts-v1', ...values]));

export function safeFile(root, path, expected) {
  assert.match(path, /^[a-zA-Z0-9@_./-]+$/);
  assert.ok(path.split('/').every(s => s && !s.startsWith('.')));
  const real = realpathSync(resolve(root, path));
  const rel = relative(realpathSync(root), real);
  assert.ok(!isAbsolute(rel) && rel.split(sep)[0] !== '..', 'Input must remain under the given root');
  const bytes = readFileSync(real);
  assert.equal(sha(bytes), expected, 'Changed input');
  return bytes;
}
export function save(file, data) {
  const content = Buffer.isBuffer(data) || typeof data === 'string' ? data : serialize(data);
  if (existsSync(file)) assert.equal(sha(readFileSync(file)), sha(content), 'Existing output differs');
  else {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content, { flag: 'wx' });
  }
}
export async function compiler() {
  const file = 'node_modules/typescript/lib/typescript.js';
  safeFile(project, file, '3ae902c92cc44dace175c0e69e13a4b0899f6983c6121d76b9ab8dd5795e7675');
  const {default: ts} = await import(pathToFileURL(resolve(project, file)));
  assert.equal(ts.version, '5.9.3');
  return ts;
}
export function oldIndex() {
  const baseline = JSON.parse(safeFile(study, 'evidence/holdout/blind.json',
    'a21edaf032e285544a31dc4fbaa10a7f219590f59cd0a1fe60d40bad65a6384d'));
  const old = JSON.parse(safeFile(study, 'evidence/holdout/old.json',
    '87f4d04dad8b4325b9c9d0a3077fe9c5e4bdc14d6558237a2fcfe4dc613f673c'));
  const materials = new Map(old.rows.map(row => [row.slot, row]));
  const lexical = baseline.units.filter(u => u.kind === 'lexical');
  assert.equal(lexical.length, 2071);
  const identities = new Set(lexical.map(u => u.slot));
  assert.equal(identities.size, 68);
  const labels = new Map([...identities].sort((a,b) => a-b).map((slot,i) => [slot, 'B'+String(i+1).padStart(2,'0')]));
  const items = lexical.map(u => {
    const pkg = materials.get(u.slot);
    assert.ok(!pkg.excluded && pkg.files.some(f => f.path === u.path && f.sha256 === u.fileSha256));
    return { u, owner: labels.get(u.slot), notice: pkg.notice, id: sha('blind-b/v1/question\0'+u.id).slice(0,24),
      rank: sha(announcement + '\0' + u.id) };
  });
  assert.equal(new Set(items.map(i => i.id)).size, items.length);
  const choices = new Map();
  for (const item of items) {
    if (!choices.has(item.owner) || item.rank < choices.get(item.owner).rank) choices.set(item.owner, item);
  }
  const starter = [...choices.values()].map(item => item.id);
  return { items, starter };
}

export function parse(ts, path, bytes) {
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes).replace(/\r\n?/g, '\n');
  const tree = ts.createSourceFile('/source.' + path.split('.').at(-1).toLowerCase(), text, ts.ScriptTarget.Latest, true);
  assert.equal(tree.parseDiagnostics.length, 0);
  const declarations = [], names = new Set(), ambiguous = new Set();
  for (const n of tree.statements) {
    if (!ts.isFunctionDeclaration(n) || !n.name) continue;
    const name = n.name.text;
    if (!n.body || names.has(name)) ambiguous.add(name);
    names.add(name);
    const p = tree.getLineAndCharacterOfPosition(n.getStart(tree));
    declarations.push({ name, line:p.line+1, column:p.character+1, node:n });
  }
  return { tree, text, ambiguous, declarations: declarations.filter(d => !ambiguous.has(d.name)) };
}

export function pairFor(item, parsed) {
  const {u} = item;
  const choices = [];
  for (const caller of parsed.declarations.filter(d => d.line === u.callerLine)) {
    for (const subject of parsed.declarations.filter(d => d.line === u.subjectLine)) {
      if (key('id', u.slot, u.path, caller.name, subject.name).slice(0,24) === u.edge) choices.push({caller, subject});
    }
  }
  assert.equal(choices.length, 1, 'Frozen declaration coordinates did not disambiguate');
  assert.equal(key('unit',u.edge,u.kind,u.expected).slice(0,24), u.id);
  return choices[0];
}

// Reconstruct only a prompt token at a time from the authorized local old AST.
// No occurrence locations or counts go to the reviewer.
export function question(ts, fn, expected) {
  const k = ts.SyntaxKind;
  const ops = new Map([['==',k.EqualsEqualsToken], ['!=',k.ExclamationEqualsToken], ['===',k.EqualsEqualsEqualsToken],
    ['!==',k.ExclamationEqualsEqualsToken], ['<',k.LessThanToken], ['>',k.GreaterThanToken],
    ['<=',k.LessThanEqualsToken], ['>=',k.GreaterThanEqualsToken]].map(([label,kind]) => [kind,label]));
  function literal(n) {
    if (!n) return;
    if (ts.isStringLiteral(n) && n.text.length <= 64) return ['string',n.text];
    if (ts.isNumericLiteral(n) && Number.isFinite(Number(n.text))) return ['number',Number(n.text)];
    if ([k.FalseKeyword,k.TrueKeyword,k.NullKeyword].includes(n.kind)) return ['constant',n.kind];
  }
  const fmt = pair => pair[0] === 'constant' ? new Map([[k.FalseKeyword,'false'],[k.TrueKeyword,'true'],[k.NullKeyword,'null']]).get(pair[1]) : JSON.stringify(pair[1]);
  const hits = [];
  function record(type, datum, phrase) {
    if (type === expected.type && key(type, datum) === expected.term) hits.push(phrase);
  }
  function visit(n) {
    if (ts.isFunctionLike(n) || ts.isClassLike(n) || ts.isTypeNode(n)) return;
    if (ts.isPropertyAccessExpression(n) && ts.isIdentifier(n.name) ||
      ts.isElementAccessExpression(n) && ts.isStringLiteral(n.argumentExpression) && n.argumentExpression.text.length <= 64) {
      const prop = ts.isPropertyAccessExpression(n) ? n.name.text : n.argumentExpression.text;
      record('member', prop, '访问名为 ' + JSON.stringify(prop) + ' 的成员。点号或常量字符串下标均计入。');
    }
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && !n.questionDotToken) {
      record('call',n.expression.text,'直接使用裸标识符 ' + JSON.stringify(n.expression.text) + ' 调用函数。排除可选调用。');
    }
    if (ts.isBinaryExpression(n) && ops.has(n.operatorToken.kind)) {
      for (const side of ['left','right']) {
        const val = literal(n[side]);
        if (val) record('guard',[n.operatorToken.kind,side,val], '比较运算符 ' + ops.get(n.operatorToken.kind) +
          ' 的' + (side === 'left' ? '左' : '右') + '侧直接使用字面量 ' + fmt(val) + '。');
      }
    }
    if (ts.isCaseClause(n) && literal(n.expression)) {
      const val = literal(n.expression);
      record('guard',['case',val],'switch 的 case 标签直接使用字面量 ' + fmt(val) + '。');
    }
    if (ts.isReturnStatement(n) && literal(n.expression)) {
      const val = literal(n.expression);
      record('return',val,'return 直接返回字面量 ' + fmt(val) + '。');
    }
    ts.forEachChild(n,visit);
  }
  visit(fn.body);
  assert.ok(hits.length === expected.count && new Set(hits).size === 1, 'Frozen prompt could not be reconstructed');
  return hits[0];
}

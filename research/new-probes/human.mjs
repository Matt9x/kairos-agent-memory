// Build a private editor-only review folder. Only the old index and old cache are inputs.
// No imports of Kairos, its advice, the new input, or scored labels.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { resolve, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const read = path => JSON.parse(readFileSync(path, 'utf8'));
const text = value => JSON.stringify(value, null, 2) + '\n';
const seed = 'kairos-m6-js-release-1';
const rank = unit => hash(seed + '\0blind-one\0' + unit.id);

export function subset(blind, scope) {
  assert.equal(blind.schema, 'kairos/m6-js-old-only-v1');
  assert.ok(['starter', 'full'].includes(scope));
  const units = blind.units.filter(u => u.kind === 'primary');
  const bySlot = new Map();
  for (const unit of units) {
    const old = bySlot.get(unit.slot);
    if (!old || rank(unit) < rank(old)) bySlot.set(unit.slot, unit);
  }
  const chosen = scope === 'starter' ? [...bySlot.values()] : units;
  return {
    schema: 'kairos/m6-js-old-questions-v1', split: blind.split, scope, seed,
    population: units.length, ownerCount: bySlot.size, units: chosen,
  };
}

export function blank(questions) {
  return {
    schema: 'kairos/m6-js-old-responses-v1', questionsSha256: hash(text(questions)),
    rows: questions.units.map(({ id }) => ({ id, oldVerdict: null, selection: null, anchors: [] })),
  };
}

export function audit(questions, answers) {
  assert.equal(questions.schema, 'kairos/m6-js-old-questions-v1');
  assert.equal(answers.schema, 'kairos/m6-js-old-responses-v1');
  assert.equal(answers.questionsSha256, hash(text(questions)), 'Wrong question set');
  assert.deepEqual(answers.rows.map(r => r.id), questions.units.map(u => u.id), 'Unexpected, missing or reordered IDs');
  const result = {
    scope: questions.scope, population: questions.population, assigned: answers.rows.length,
    unassigned: questions.population - answers.rows.length,
    unreviewed: 0, oldTrue: 0, oldFalse: 0, oldUnknown: 0,
    anchors: 0, file: 0, abstain: 0, unassessedNewTruth: questions.population,
    rateGapToHuman: null,
  };
  for (const row of answers.rows) {
    assert.deepEqual(Object.keys(row).sort(), ['anchors', 'id', 'oldVerdict', 'selection']);
    assert.ok(Array.isArray(row.anchors));
    assert.ok([null, true, false, 'unknown'].includes(row.oldVerdict));
    if (row.oldVerdict !== true) {
      assert.equal(row.selection, null, 'Cannot choose sources for an unverified assertion');
      result[row.oldVerdict === null ? 'unreviewed' : row.oldVerdict === false ? 'oldFalse' : 'oldUnknown']++;
    } else {
      result.oldTrue++;
      assert.ok(['file', 'anchors', 'abstain'].includes(row.selection));
      result[row.selection]++;
    }
    if (row.selection !== 'anchors') assert.equal(row.anchors.length, 0);
    else {
      assert.ok(row.anchors.length > 0);
      assert.equal(new Set(row.anchors.map(a => JSON.stringify(a))).size, row.anchors.length);
      for (const location of row.anchors) {
        assert.ok(Array.isArray(location) && location.length === 2);
        assert.ok(location.every(n => Number.isSafeInteger(n) && n > 0));
      }
    }
  }
  result.missingOldVerdicts = result.unreviewed + result.unassigned;
  result.unresolvedOldTruth = result.missingOldVerdicts + result.oldUnknown;
  return result;
}

function put(dir, name, data) {
  const target = resolve(dir, name);
  assert.ok(relative(dir, target).split(sep)[0] !== '..');
  if (existsSync(target)) assert.equal(hash(readFileSync(target)), hash(data), 'Different existing output');
  else writeFileSync(target, data, { flag: 'wx' });
}

const instructions = [
  '# 旧版人工复核',
  '',
  '请离线阅读 questions.json 和同目录的纯文本源码。版本、文件名和函数声明、调用的起始行列都来自旧版。行列从 1 开始，列按 UTF-16 代码单元计。请勿运行代码、查看新版、检索建议或查阅任何实验结果。',
  '',
  '逐条判断旧文件中调用方是否含有指定的、非可选的裸标识符调用，且能找到该名称唯一的顶层函数声明及给出的参数形状。忽略嵌套函数和类。每个形式参数依次标识绑定形式、可选、剩余参数和有无初始化器。另核对 async 与生成器标记。只判断声明语法。',
  '',
  '复制 answers.json 为独立答卷，保留记录顺序与问题散列。oldVerdict 取 true、false 或 "unknown"，留空为 null。仅当确认旧断言成立时填写 selection。按自己的判断选择足够核验此断言的最小来源，可填 "file"、"anchors" 或 "abstain"。选 anchors 时把全部所需函数的声明起点写成 [[行,列],...]，包括你认为必要的调用方。其他情况 anchors 为空数组。不要填写身份、代码或自由文本。',
  '',
  '只提供旧版事实判断和来源选择。后续由隔离的研究者验证每个所选位置、消除重复、锁定答卷，再核对当前版本。请勿把空白模板或自动生成内容当作人工判断。',
  '',
].join('\n');

export function build(blind, dir, scope, oldRoot = null) {
  const questions = subset(blind, scope);
  const answers = blank(questions);
  if (oldRoot != null) {
    assert.ok(!existsSync(dir), 'Private material requires a fresh directory');
    mkdirSync(dir, { recursive: true });
    const root = realpathSync(oldRoot);
    const seen = new Set();
    for (const u of questions.units) {
      assert.ok(Number.isSafeInteger(u.slot) && u.slot >= 0);
      for (const item of [u, u.notice]) {
        assert.match(item.sha256, /^[a-f0-9]{64}$/);
        if (seen.has(item.sha256)) continue;
        assert.ok(/^[A-Za-z0-9@_.\/-]+$/.test(item.path) && item.path.split('/').every(s => s && !s.startsWith('.')));
        const src = realpathSync(resolve(root, String(u.slot), item.path));
        assert.equal(relative(root, src).split(sep)[0], String(u.slot));
        const bytes = readFileSync(src);
        assert.equal(hash(bytes), item.sha256, 'Old file integrity mismatch');
        put(dir, item.sha256 + '.txt', bytes);
        seen.add(item.sha256);
      }
    }
    put(dir, 'README.md', instructions + '\n以每条记录的 sha256 加 .txt 打开对应源码，以 notice.sha256 加 .txt 打开相应许可。\n');
  } else mkdirSync(dir, { recursive: true });
  put(dir, 'questions.json', text(questions));
  put(dir, 'answers.json', text(answers));
  put(dir, 'coverage.json', text(audit(questions, answers)));
  return audit(questions, answers);
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [command, first, second, scope, oldRoot] = process.argv.slice(2);
  if (command === 'audit') console.log(text(audit(read(first), read(second))));
  else {
    assert.ok(command === 'index' || command === 'private');
    assert.equal(command === 'private', !!oldRoot, 'Expected an old cache only when preparing a private folder');
    console.log(text(build(read(first), resolve(second), scope, oldRoot)));
  }
}

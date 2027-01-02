// Shared by the offline page and the response validator. No answer key or outcome fields.
export const responseSchema = 'kairos/lexical-b-response/1';
export function requireField(condition, msg) {
  if (!condition) throw new Error(msg);
}
export function exactKeys(value, names) {
  return !!value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === names.length && names.every(k => Object.hasOwn(value, k));
}
export function emptyAnswer(id) {
  return { id, direct: null, occurrences: null, selection: null, anchors: [] };
}
export function validateRow(id, row) {
  requireField(exactKeys(row, ['id','direct','occurrences','selection','anchors']) && row.id === id, '题号、顺序或字段不匹配。');
  requireField([null, true, false, 'unknown'].includes(row.direct), '调用关系无效。');
  requireField(Array.isArray(row.anchors), '声明位置须以数组列出。');
  if (row.direct === true) {
    requireField(Number.isSafeInteger(row.occurrences) && row.occurrences >= 0 && row.occurrences <= 393216, '请填写出现次数，可以是零。');
    requireField(['anchors', 'file', 'abstain'].includes(row.selection), '请选择核对范围。');
  } else {
    requireField(row.occurrences === null && row.selection === null, '未确认直接调用时，次数和来源应为空。');
  }
  if (row.selection === 'anchors') {
    requireField(row.anchors.length > 0, '请填写至少一个声明起点。');
    const seen = new Set();
    for (const pair of row.anchors) {
      requireField(Array.isArray(pair) && pair.length === 2 &&
        pair.every(n => Number.isSafeInteger(n) && n > 0 && n <= 393216), '行列必须是正整数。');
      const coordinate = pair.join(':');
      requireField(!seen.has(coordinate), '声明位置不能重复。');
      seen.add(coordinate);
    }
  } else requireField(row.anchors.length === 0, '当前来源选择不能带有声明位置。');
  return { id, direct: row.direct, occurrences: row.occurrences, selection: row.selection, anchors: row.anchors };
}
export function scopeQuestions(index, scope) {
  requireField(['starter','full'].includes(scope), '题单范围无效。');
  if (scope === 'full') return index.questions;
  const rows = new Map(index.questions.map(q => [q.id, q]));
  return index.starter.map(id => rows.get(id));
}
export function blank(index, scope) {
  return { schema: responseSchema, scope, studySha256: index.digest,
    rows: scopeQuestions(index, scope).map(q => emptyAnswer(q.id)) };
}
export function validate(index, data) {
  requireField(exactKeys(data, ['schema','scope','studySha256','rows']) && data.schema === responseSchema, '答卷格式不匹配。');
  requireField(data.studySha256 === index.digest, '答卷的题单摘要不匹配。');
  const items = scopeQuestions(index, data.scope);
  requireField(Array.isArray(data.rows) && data.rows.length === items.length, '题目数量不匹配。');
  return items.map((item, i) => {
    try { return validateRow(item.id, data.rows[i]); }
    catch (e) { throw new Error('第 ' + (i+1) + ' 项无效。' + e.message); }
  });
}
export function tally(index, rows) {
  const result = { universe: index.questions.length, assigned: rows.length, recorded: 0, unassigned: index.questions.length - rows.length,
    notReviewed: 0, uncertain: 0, noDirectCall: 0, reportedDirect: 0, file: 0, anchors: 0, abstain: 0 };
  for (const row of rows) {
    if (row.direct === null) { result.notReviewed++; continue; }
    result.recorded++;
    if (row.direct === 'unknown') result.uncertain++;
    else if (!row.direct) result.noDirectCall++;
    else { result.reportedDirect++; result[row.selection]++; }
  }
  result.missing = result.unassigned + result.notReviewed;
  return result;
}

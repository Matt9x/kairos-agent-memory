(() => {
'use strict';
const $ = id => document.getElementById(id);
const info = JSON.parse($('old-index').textContent);
const byId = new Map(info.questions.map(q => [q.id, q]));
const scopes = { starter: info.starter.map(id => byId.get(id)), full: info.questions };
const known = new Set(scopes.full.map(q => q.sha256));
const loaded = new Map(), saved = new Map(), changes = new Set();
const version = 'kairos/m6-js-old-responses-v1';
let scope = 'starter', i = 0, edited = false, activeLine = 0, busy = false, searchText;
const units = () => scopes[scope];
const unit = () => units()[i];
const loc = pos => pos.line + ':' + pos.column;
const msg = (s, error = false) => {
  $('status').dataset.kind = error ? 'error' : 'info';
  $('status').textContent = s;
};
const formMsg = (s, error = false) => {
  $('validation').dataset.kind = error ? 'error' : 'info';
  $('validation').textContent = s;
};
const askDiscard = () => !edited || window.confirm('当前选择还未记录。放弃本题的改动并继续吗？');
const selected = name => document.querySelector('input[name="' + name + '"]:checked')?.value;
const setRadio = (name, val) => document.querySelectorAll('input[name="' + name + '"]').forEach(r => {
  r.checked = val != null && r.value === String(val);
});
const validKeys = (obj, fields) => obj && typeof obj === 'object' && !Array.isArray(obj) &&
  Object.keys(obj).sort().join('|') === [...fields].sort().join('|');
const ensure = (condition, explanation) => { if (!condition) throw new Error(explanation); };
const empty = id => ({ id, oldVerdict: null, selection: null, anchors: [] });

function verifyRow(q, row) {
  ensure(validKeys(row, ['id', 'oldVerdict', 'selection', 'anchors']) && row.id === q.id,
    '题号、顺序或字段不符。');
  ensure([null, true, false, 'unknown'].includes(row.oldVerdict), '旧断言判断无效。');
  ensure(Array.isArray(row.anchors), '声明位置必须是数组。');
  if (row.oldVerdict === true) ensure(['file','anchors','abstain'].includes(row.selection), '请选择来源范围。');
  else ensure(row.selection === null, '这项判断不能指定来源。');
  if (row.selection === 'anchors') {
    const valid = new Set(info.declarations[q.sha256].map(p => p.join(':')));
    const seen = new Set();
    ensure(row.anchors.length > 0, '请选择至少一处声明起点。');
    for (const a of row.anchors) {
      ensure(Array.isArray(a) && a.length === 2 && a.every(v => Number.isSafeInteger(v) && v > 0) &&
        valid.has(a.join(':')), '位置须对应本文件唯一的顶层函数声明起点。');
      ensure(!seen.has(a.join(':')), '同一个声明起点只能选择一次。');
      seen.add(a.join(':'));
    }
  } else ensure(!row.anchors.length, '此项不接受单独的声明位置。');
  return { id: q.id, oldVerdict: row.oldVerdict, selection: row.selection, anchors: row.anchors };
}

function verifyBatch(batch) {
  ensure(validKeys(batch, ['schema','questionsSha256','rows']) && batch.schema === version, '不支持此答卷格式。');
  const name = Object.keys(scopes).find(n => info.digests[n] === batch.questionsSha256);
  ensure(name, '题单摘要不匹配。');
  const items = scopes[name];
  ensure(Array.isArray(batch.rows) && batch.rows.length === items.length, '题目数量不匹配。');
  const rows = [];
  for (const [index, q] of items.entries()) {
    try { rows.push(verifyRow(q, batch.rows[index])); }
    catch (error) { throw new Error('第 ' + (index + 1) + ' 项无效。' + error.message); }
  }
  return { name, rows };
}

function progress() {
  const rows = units();
  const complete = rows.filter(q => saved.has(q.id)).length;
  $('progress').textContent = '已记录 ' + complete + ' / ' + rows.length;
  $('meter').max = rows.length; $('meter').value = complete;
  $('todo').disabled = complete === rows.length;
  $('previous').disabled = i === 0; $('next').disabled = i === rows.length - 1;
  $('starter').setAttribute('aria-pressed', String(scope === 'starter'));
  $('full').setAttribute('aria-pressed', String(scope === 'full'));
  $('starter').textContent = '每仓一题 · ' + scopes.starter.length;
  $('full').textContent = '全部题目 · ' + scopes.full.length;
  const menu = document.createDocumentFragment();
  for (const [index, item] of rows.entries()) {
    const prefix = String(index + 1).padStart(String(rows.length).length, '0');
    const text = prefix + '   ' + item.package + '   ' + item.path + '   L' + item.call.line;
    menu.append(new Option((saved.has(item.id) ? '✓ ' : '') + text, String(index)));
  }
  $('question').replaceChildren(menu);
  $('question').value = String(i);
  const other = saved.size - complete;
  $('exportScope').textContent = '当前导出 ' + rows.length + ' 题，未审 ' + (rows.length - complete) + ' 题。' +
    (other ? ' 另有 ' + other + ' 条记录需切换到全部题目导出。' : '');
  $('reviewState').textContent = saved.has(unit().id) ? '已记录' : '待审';
  $('clear').hidden = !saved.has(unit().id);
}

function move(index, nextScope = scope, force = false) {
  if (!force && !askDiscard()) { $('question').value = String(i); return; }
  scope = nextScope;
  i = Math.min(Math.max(0, index), units().length - 1);
  render();
}

function nextBlank() {
  for (let delta = 1; delta <= units().length; delta++) {
    const index = (i + delta) % units().length;
    if (!saved.has(units()[index].id)) return index;
  }
  return -1;
}

function paintShape(q) {
  const s = q.expected;
  const signature = (s.async ? '异步' : '同步') + (s.generator ? '生成器' : '函数') + ' · ' + s.slots.length + ' 个形参';
  $('shape').textContent = '被调用方　' + signature;
  $('slots').replaceChildren();
  for (const [type, optional, rest, initial] of s.slots) {
    const item = document.createElement('li');
    const label = { ordinary: '普通参数', object: '对象解构', array: '数组解构' }[type];
    item.textContent = [label, optional && '可选', rest && '剩余参数', initial && '有初始化器'].filter(Boolean).join(' · ');
    $('slots').append(item);
  }
}

function anchors() {
  const value = $('anchors').value.trim();
  if (!value) return [];
  return value.split(/[,，]/).map(item => {
    ensure(/^\s*\d+\s*[:：]\s*\d+\s*$/.test(item), '请按“行号:列号”填写，多处用逗号分开。');
    return item.split(/[:：]/).map(Number);
  });
}

function draft() {
  const q = unit();
  const verdict = selected('old');
  ensure(loaded.has(q.sha256), '请先载入与本题匹配的旧文件。');
  ensure(verdict, '请选择旧断言是否成立。');
  const option = verdict === 'true' ? selected('choice') : null;
  return verifyRow(q, { id: q.id, oldVerdict: verdict === 'unknown' ? verdict : verdict === 'true',
    selection: option ?? null, anchors: option === 'anchors' ? anchors() : [] });
}

function paintEntry() {
  const verified = loaded.has(unit().sha256);
  $('verdict').disabled = !verified;
  $('premises').hidden = selected('old') !== 'true';
  $('premises').disabled = !verified;
  $('anchorGroup').hidden = $('premises').hidden || selected('choice') !== 'anchors';
  $('anchors').disabled = !verified;
  $('save').disabled = true;
  try {
    draft();
    $('save').disabled = false;
    formMsg(edited ? '选择尚未记录。' : '可继续核对或修改此题。');
  } catch (err) { formMsg(err.message, edited && !$('anchorGroup').hidden); }
  let chosen = [];
  if (!$('anchorGroup').hidden) { try { chosen = anchors().map(a => a.join(':')); } catch {} }
  $('code').querySelectorAll('button.ln').forEach(button => {
    button.setAttribute('aria-pressed', String(chosen.includes(button.dataset.pos)));
  });
}

function toggle(pos) {
  if ($('anchorGroup').hidden) {
    formMsg('请先独立判断断言成立，并选择“函数声明”。');
    return;
  }
  let current;
  try { current = anchors().map(a => a.join(':')); } catch (err) { formMsg(err.message, true); return; }
  $('anchors').value = (current.includes(pos) ? current.filter(p => p !== pos) : [...current, pos]).join(', ');
  edited = true;
  paintEntry();
}

function jump(number) {
  const parent = $('code'), el = parent.children[number - 1];
  if (!el) return;
  if (activeLine > 0) parent.children[activeLine - 1]?.classList.remove('focused');
  activeLine = number;
  el.classList.add('focused');
  parent.scrollTop += el.getBoundingClientRect().top - parent.getBoundingClientRect().top - parent.clientHeight / 3;
  parent.scrollLeft = 0;
  const marker = el.querySelector('mark');
  if (marker) {
    const left = marker.getBoundingClientRect().left - parent.getBoundingClientRect().left;
    if (left > parent.clientWidth * .75) parent.scrollLeft = left - parent.clientWidth * .35;
  }
}

function paintSource(q) {
  const source = loaded.get(q.sha256);
  const verified = source !== undefined;
  $('empty').hidden = verified;
  $('reader').hidden = !verified;
  $('verified').textContent = verified ? '哈希已核验' : '待核对';
  $('verified').classList.toggle('verified', verified);
  $('query').value = '';
  searchText = '';
  $('code').replaceChildren();
  activeLine = 0;
  if (!verified) return;
  const decl = new Map();
  for (const [row, col] of info.declarations[q.sha256]) {
    if (!decl.has(row)) decl.set(row, []);
    decl.get(row).push(col);
  }
  const fragment = document.createDocumentFragment();
  source.split('\n').forEach((line, idx) => {
    const n = idx + 1;
    const wrapper = document.createElement('div');
    wrapper.className = 'line' + (n === q.declaration.line ? ' target' : '') + (n === q.call.line ? ' call' : '');
    const simple = decl.get(n)?.length === 1;
    const label = document.createElement(simple ? 'button' : 'span');
    label.textContent = String(n);
    label.className = 'ln';
    if (simple) {
      const pos = n + ':' + decl.get(n)[0];
      label.dataset.pos = pos; label.title = '切换声明 ' + pos;
      label.setAttribute('aria-label', label.title);
      label.addEventListener('click', () => toggle(pos));
    } else if (decl.has(n)) label.title = '同一行有多个声明，请填写列号。' + decl.get(n).join('、');
    const content = document.createElement('span');
    if (n === q.call.line) {
      const offset = q.call.column - 1;
      const tail = line.slice(offset);
      const word = /^[\p{ID_Start}$_][\p{ID_Continue}$]*/u.exec(tail)?.[0] ?? tail.slice(0, 1);
      const mark = document.createElement('mark');
      mark.textContent = word;
      content.textContent = line.slice(0, offset);
      content.append(mark, document.createTextNode(tail.slice(word.length)));
    } else content.textContent = line;
    wrapper.append(label, content);
    fragment.append(wrapper);
  });
  $('code').append(fragment);
  jump(q.call.line);
}

function find() {
  const term = $('query').value;
  if (!term) return;
  const lines = loaded.get(unit().sha256).split('\n');
  const start = term === searchText ? activeLine : 0;
  searchText = term;
  for (let k = 0; k < lines.length; k++) {
    const index = (start + k) % lines.length;
    if (lines[index].includes(term)) {
      jump(index + 1);
      msg('已定位至第 ' + (index + 1) + ' 行。');
      return;
    }
  }
  msg('当前文件未找到这段文本。');
}

function render() {
  edited = false;
  const q = unit();
  progress();
  $('package').textContent = q.package + '  ' + q.oldVersion;
  $('path').textContent = q.path;
  $('target').textContent = '声明 ' + loc(q.declaration);
  $('call').textContent = '调用 ' + loc(q.call);
  $('sha').textContent = q.sha256;
  $('local').textContent = '旧版缓存位置  ' + q.slot + '/' + q.path;
  $('license').textContent = '许可  ' + q.notice.path + '  ·  ' + q.notice.sha256;
  $('unitId').textContent = q.id;
  paintShape(q);
  const row = saved.get(q.id) ?? empty(q.id);
  setRadio('old', row.oldVerdict);
  setRadio('choice', row.selection);
  $('anchors').value = row.anchors.map(a => a.join(':')).join(', ');
  paintSource(q);
  paintEntry();
}

async function loadFiles(files) {
  ensure(files.length <= 500, '一次最多选择 500 份文件。');
  ensure(window.crypto?.subtle, '当前浏览器不能在本地核对 SHA-256，请使用新版 Chromium 浏览器。');
  let added = 0, rejected = 0, repeated = 0;
  for (const file of files) {
    if (file.size > 184320) { rejected++; continue; }
    try {
      const bytes = await file.arrayBuffer();
      const raw = await crypto.subtle.digest('SHA-256', bytes);
      const sha = Array.from(new Uint8Array(raw), b => b.toString(16).padStart(2, '0')).join('');
      if (!known.has(sha)) { rejected++; continue; }
      if (loaded.has(sha)) { repeated++; continue; }
      const source = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes).replace(/\r\n?/g, '\n');
      loaded.set(sha, source);
      added++;
    } catch { rejected++; }
  }
  paintSource(unit());
  paintEntry();
  const current = loaded.has(unit().sha256);
  msg('新增 ' + added + ' 份，重复 ' + repeated + ' 份，忽略 ' + rejected + ' 份。' +
    (current ? ' 当前文件已核验。' : ' 仍需选择本题对应的旧文件。'), !current);
}

async function importAnswers(file) {
  ensure(file.size <= 4 * 1024 * 1024, '答卷过大。');
  let value;
  try { value = JSON.parse(await file.text()); } catch { throw new Error('无法读取答卷 JSON。'); }
  const { name, rows } = verifyBatch(value);
  const incoming = rows.filter(row => row.oldVerdict !== null);
  for (const row of incoming) {
    const current = saved.get(row.id);
    ensure(!current || JSON.stringify(current) === JSON.stringify(row), '已有记录与载入内容冲突，未导入任何记录。');
  }
  if (!askDiscard()) return;
  for (const row of incoming) saved.set(row.id, row);
  const firstBlank = scopes[name].findIndex(q => !saved.has(q.id));
  move(firstBlank < 0 ? 0 : firstBlank, name, true);
  msg('校验通过，载入 ' + incoming.length + ' 条非空记录。答卷来源需另行确认。');
}

async function localRead(input, action) {
  const files = [...input.files];
  input.value = '';
  if (!files.length || busy) return;
  busy = true;
  try { await action(files); }
  catch (err) { msg(err.message, true); }
  finally { busy = false; }
}

function exportAnswers() {
  if (edited) { msg('请先记录本题，避免遗漏未保存的选择。', true); return; }
  const batch = { schema: version, questionsSha256: info.digests[scope],
    rows: units().map(q => saved.get(q.id) ?? empty(q.id)) };
  verifyBatch(batch);
  const raw = new Blob([JSON.stringify(batch, null, 2) + '\n'], { type: 'application/json' });
  const url = URL.createObjectURL(raw);
  const link = document.createElement('a');
  link.href = url;
  link.download = (info.synthetic ? 'synthetic-' : '') + 'kairos-m6-' + scope + '-answers.json';
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
  for (const q of units()) changes.delete(q.id);
  msg('已请求下载当前范围的 ' + units().length + ' 题答卷。请确认文件已保存。');
}

$('previous').onclick = () => move(i - 1);
$('next').onclick = () => move(i + 1);
$('question').onchange = event => move(Number(event.target.value));
$('todo').onclick = () => { const n = nextBlank(); if (n >= 0) move(n); };
for (const name of Object.keys(scopes)) $(name).onclick = () => {
  if (scope !== name) {
    const idx = scopes[name].findIndex(q => q.id === unit().id);
    move(idx < 0 ? 0 : idx, name);
  }
};
$('save').onclick = () => {
  try {
    const row = draft();
    saved.set(row.id, row);
    changes.add(row.id);
    edited = false;
    const n = nextBlank();
    move(n < 0 ? i : n, scope, true);
    msg(n < 0 ? '当前范围已记录完毕，请导出答卷。' : '已暂存此题，已定位下个未审项目。离开前请导出答卷。');
  } catch (err) { formMsg(err.message, true); }
};
$('clear').onclick = () => {
  if (!window.confirm('清除此题的记录吗？')) return;
  saved.delete(unit().id); changes.add(unit().id);
  render(); msg('已清除此题的记录。');
};
for (const element of document.querySelectorAll('input[type=radio], #anchors')) {
  element.oninput = () => { edited = true; paintEntry(); };
}
$('jumpDecl').onclick = () => jump(unit().declaration.line);
$('jumpCall').onclick = () => jump(unit().call.line);
$('find').onclick = find;
$('query').onkeydown = e => { if (e.key === 'Enter') find(); };
$('load').onclick = $('choose').onclick = () => $('files').click();
$('files').onchange = e => localRead(e.target, loadFiles);
$('import').onclick = () => $('answers').click();
$('answers').onchange = e => localRead(e.target, files => importAnswers(files[0]));
$('export').onclick = exportAnswers;
window.addEventListener('beforeunload', e => {
  if (edited || changes.size) { e.preventDefault(); e.returnValue = ''; }
});
render();
if (info.synthetic) msg('本页仅含测试用合成题，不能作为人工答卷。');
})();

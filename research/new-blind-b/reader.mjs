const el = id => document.getElementById(id);
const info = JSON.parse(el('old-index').textContent);
const groups = { starter:scopeQuestions(info,'starter'), full:scopeQuestions(info,'full') };
const knownFiles = new Set(groups.full.map(q => q.sha256));
const sources = new Map(), recorded = new Map(), dirty = new Set();
let scope = 'starter', cursor = 0, cards, edited = false, activeLine = 0, search = '', shownScope;
const current = () => groups[scope][cursor];
const radio = name => document.querySelector('input[name="'+name+'"]:checked')?.value;
const setRadio = (name, value) => document.querySelectorAll('input[name="'+name+'"]').forEach(input => {
  input.checked = input.value === value;
});
const notify = (msg, error = false, id = 'status') => {
  el(id).textContent = msg;
  el(id).dataset.kind = error ? 'error' : 'info';
};
const discard = () => !edited || confirm('当前选择还未记录。放弃本题的改动吗？');
const ready = () => !!cards && sources.has(current().sha256);
async function digest(bytes) {
  requireField(window.crypto?.subtle, '需要支持本地 SHA-256 的浏览器。');
  const raw = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(raw), b => b.toString(16).padStart(2,'0')).join('');
}
function anchors() {
  const text = el('anchors').value.trim();
  if (!text) return [];
  return text.split(/[,，]/).map(s => {
    requireField(/^\s*\d+\s*[:：]\s*\d+\s*$/.test(s), '声明起点请按“行号:列号”填写，多处用逗号隔开。');
    return s.split(/[:：]/).map(Number);
  });
}
function draft() {
  requireField(ready(), '请先载入本地题卡与匹配的旧文件。');
  const selected = radio('direct');
  requireField(selected, '请选择是否有这项直接调用。');
  const row = emptyAnswer(current().id);
  row.direct = selected === 'unknown' ? selected : selected === 'yes';
  if (row.direct === true) {
    row.occurrences = el('count').valueAsNumber;
    row.selection = radio('choice');
    if (row.selection === 'anchors') {
      row.anchors = anchors();
      const lines = sources.get(current().sha256);
      for (const [r, col] of row.anchors) {
        requireField(lines[r-1] && col <= lines[r-1].length, '声明位置超过文件范围。');
      }
    }
  }
  return validateRow(row.id,row);
}
function feedback() {
  el('verdict').disabled = !ready();
  el('details').hidden = radio('direct') !== 'yes';
  el('premises').disabled = !ready();
  el('count').disabled = el('anchors').disabled = !ready();
  el('anchorGroup').hidden = radio('choice') !== 'anchors';
  el('save').disabled = true;
  let locations = [];
  try {
    const row = draft();
    locations = row.anchors.map(a => a[0]);
    el('save').disabled = false;
    notify(edited ? '当前选择尚未记录。' : '可继续核对或修改此题。', false, 'validation');
  } catch (err) { notify(err.message, edited, 'validation'); }
  el('code').querySelectorAll('.ln[aria-pressed=true]').forEach(n => n.setAttribute('aria-pressed','false'));
  for (const n of locations) el('code').children[n-1]?.firstElementChild.setAttribute('aria-pressed','true');
}
function updateMenu() {
  const set = groups[scope];
  const count = set.filter(q=>recorded.has(q.id)).length;
  el('progress').textContent = '已记录 '+count+' / '+set.length;
  el('meter').max = set.length;
  el('meter').value = count;
  el('todo').disabled = count === set.length;
  el('previous').disabled = cursor === 0;
  el('next').disabled = cursor === set.length-1;
  el('starter').textContent = '每个所有者一题 · '+groups.starter.length;
  el('full').textContent = '全部题目 · '+groups.full.length;
  for (const key of ['starter','full']) el(key).setAttribute('aria-pressed',String(scope===key));
  if (shownScope !== scope) {
    const fragment = document.createDocumentFragment();
    for (const [n,q] of set.entries()) fragment.append(new Option(
      (n+1)+' · '+q.owner+' · '+q.sha256.slice(0,10)+' · 第 '+q.line+' 行',String(n)));
    el('question').replaceChildren(fragment);
    shownScope = scope;
  }
  el('question').value = String(cursor);
  el('exportScope').textContent = '本次导出 '+set.length+' 题，其中 '+(set.length-count)+' 题未审。'+
    (recorded.size>count ? '另有 '+(recorded.size-count)+' 条记录需切到全部题目导出。' : '');
  el('reviewState').textContent = recorded.has(current().id) ? '已记录' : '待审';
  el('clear').hidden = !recorded.has(current().id);
}
function jump(number) {
  const panel = el('code'), row = panel.children[number-1];
  if (!row) return;
  panel.children[activeLine-1]?.classList.remove('focused');
  row.classList.add('focused');
  activeLine = number;
  panel.scrollTop += row.getBoundingClientRect().top-panel.getBoundingClientRect().top-panel.clientHeight/3;
  panel.scrollLeft = 0;
}
function selectLine(number,line) {
  if (el('details').hidden || el('anchorGroup').hidden || !ready()) {
    notify('如需记录这行，请先选择“函数声明”。');
    return;
  }
  const col = line.search(/\S/)+1;
  if (!col) return;
  let coords;
  try { coords = anchors().map(a=>a.join(':')); } catch (err) { notify(err.message,true); return; }
  const pos = number+':'+col;
  el('anchors').value = (coords.includes(pos) ? coords.filter(a=>a!==pos) : [...coords,pos]).join(', ');
  edited = true;
  feedback();
}
function renderText() {
  const q = current(), lines = sources.get(q.sha256), card = cards?.get(q.id);
  el('questionLabel').textContent = q.owner+' · '+q.sha256.slice(0,12);
  el('target').textContent = '调用方声明 '+q.line+':'+q.column;
  el('unitId').textContent = q.id;
  el('sha').textContent = q.sha256;
  el('notice').textContent = '许可在 notices 文件夹内，文件名为 '+info.notices[q.owner]+'.txt';
  el('subject').textContent = card?.target ?? '待载入';
  el('prompt').textContent = card ? '请数出被调方自身有几处以下操作。'+card.prompt : '题卡与旧文件均核对哈希后方可记录。';
  el('promptsState').textContent = cards ? '旧题卡已核验' : '待载入题卡';
  el('sourceState').textContent = lines ? '旧文件已核验' : '待载入旧文件';
  el('empty').hidden = !!lines;
  el('reader').hidden = !lines;
  el('begin').textContent = cards ? '选择旧文件' : '选择题卡';
  el('code').replaceChildren();
  el('query').value = '';
  activeLine = 0;
  search = '';
  if (lines) {
    const fragment = document.createDocumentFragment();
    for (const [index, line] of lines.entries()) {
      const n = index+1;
      const row = document.createElement('div');
      row.className = 'line' + (n === q.line ? ' target' : '');
      const label = document.createElement('button');
      label.className = 'ln';
      label.textContent = String(n);
      label.setAttribute('aria-label','选择第 '+n+' 行');
      label.onclick = () => selectLine(n,line);
      const content = document.createElement('span');
      content.textContent = line;
      row.append(label,content);
      fragment.append(row);
    }
    el('code').append(fragment);
    jump(q.line);
  }
  feedback();
}
function move(n, nextScope=scope, force=false) {
  if (!force && !discard()) { el('question').value=String(cursor); return; }
  scope = nextScope; cursor = Math.min(groups[scope].length-1, Math.max(0,n));
  const row = recorded.get(current().id) ?? emptyAnswer(current().id);
  setRadio('direct',row.direct===true?'yes':row.direct===false?'no':row.direct);
  setRadio('choice',row.selection);
  el('count').value = row.occurrences ?? '';
  el('anchors').value = row.anchors.map(p=>p.join(':')).join(', ');
  edited = false;
  updateMenu();
  renderText();
}
function pending() {
  const rows = groups[scope];
  for (let d=1;d<=rows.length;d++) {
    const n = (cursor+d)%rows.length;
    if (!recorded.has(rows[n].id)) return n;
  }
  return -1;
}
function choose(id,handler) {
  el(id).onchange = async event => {
    const files = [...event.target.files];
    event.target.value = '';
    if (!files.length) return;
    try { await handler(files); }
    catch (err) { notify(err instanceof SyntaxError?'文件不是有效的 JSON。':err.message,true); }
  };
}
choose('promptFile',async ([file])=>{
  requireField(file.size <= 4*1024*1024,'题卡过大。');
  const bytes = await file.arrayBuffer();
  requireField(await digest(bytes) === info.promptsSha256,'题卡与本批次哈希不匹配。');
  const data = JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
  requireField(data.schema==='kairos/lexical-b-private-prompts/1' && data.cards.length === groups.full.length,'题卡格式不匹配。');
  const fresh = new Map();
  for(const [n,card] of data.cards.entries()) {
    requireField(exactKeys(card,['id','target','prompt']) && card.id === groups.full[n].id &&
      typeof card.target === 'string' && typeof card.prompt === 'string','题目或字段不匹配。');
    fresh.set(card.id,card);
  }
  cards = fresh;
  renderText();notify('题卡哈希已核验。可继续选择本地旧文件。');
});
choose('files',async files=>{
  requireField(files.length<=500,'一次最多可选 500 个文件。');
  let accepted = 0, repeated = 0, rejected = 0;
  for (const file of files) {
    if(file.size > 393216) { rejected++;continue; }
    const bytes = await file.arrayBuffer(), key = await digest(bytes);
    if(!knownFiles.has(key)){rejected++;continue;}
    if(sources.has(key)){repeated++;continue;}
    const value = new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);
    sources.set(key, value.split(/\r\n?|[\n\u2028\u2029]/));
    accepted++;
  }
  renderText();
  notify('新增 '+accepted+' 份，重复 '+repeated+' 份，忽略 '+rejected+' 份。',!sources.has(current().sha256));
});
choose('answers',async ([file])=>{
  requireField(file.size<=8*1024*1024,'答卷过大。');
  const batch = JSON.parse(await file.text());
  const rows = validate(info,batch).filter(row=>row.direct!==null);
  for (const row of rows) {
    const prior = recorded.get(row.id);
    requireField(!prior || JSON.stringify(prior)===JSON.stringify(row),'记录有冲突，本批次未导入。');
  }
  if (!discard()) return;
  for (const row of rows) recorded.set(row.id,row);
  move(groups[batch.scope].findIndex(q=>!recorded.has(q.id)),batch.scope,true);
  notify('已载入 '+rows.length+' 条非空记录，未判定对错。');
});
function exportRecords() {
  if (edited) { notify('请先记录当前选择，再导出答卷。', true);return; }
  const out = blank(info,scope);
  out.rows = out.rows.map(row=>recorded.get(row.id)??row);
  validate(info,out);
  const url = URL.createObjectURL(new Blob([JSON.stringify(out)+'\n'],{type:'application/json'}));
  const link=document.createElement('a');
  link.href=url;
  link.download=(info.synthetic?'synthetic-':'')+'kairos-b-'+scope+'.answers.json';
  document.body.append(link);link.click();link.remove();
  setTimeout(()=>URL.revokeObjectURL(url),30000);
  out.rows.forEach(row=>dirty.delete(row.id));
  notify('已请求下载当前范围的答卷。请确认文件已保存。');
}
function find() {
  const text = el('query').value, lines = sources.get(current().sha256);
  if(!text || !lines) return;
  const start = text===search?activeLine:0;
  search = text;
  for(let n=0;n<lines.length;n++) {
    const i = (n+start)%lines.length;
    if(lines[i].includes(text)) {jump(i+1);notify('已定位第 '+(i+1)+' 行。');return;}
  }
  notify('本文件未找到指定文本。');
}
el('jump').onclick=()=>jump(current().line);
el('find').onclick=find;
el('query').onkeydown=e=>{if(e.key==='Enter')find();};
el('openPrompts').onclick=()=>el('promptFile').click();
el('openSources').onclick=()=>el('files').click();
el('begin').onclick=()=>el(cards?'files':'promptFile').click();
el('import').onclick=()=>el('answers').click();
el('export').onclick=exportRecords;
for(const s of ['starter','full']) el(s).onclick=()=>{
  if(scope!==s)move(groups[s].findIndex(q=>q.id===current().id),s);
};
el('previous').onclick=()=>move(cursor-1);
el('next').onclick=()=>move(cursor+1);
el('todo').onclick=()=>{const n=pending();if(n>=0)move(n);};
el('question').onchange=e=>move(Number(e.target.value));
for(const node of document.querySelectorAll('input[type=radio], #count, #anchors'))node.oninput=()=>{edited=true;feedback();};
el('clear').onclick=()=>{
  if(!confirm('清除当前记录吗？')) return;
  recorded.delete(current().id);dirty.add(current().id);move(cursor,scope,true);notify('已清除当前记录。');
};
el('save').onclick=()=>{
  try {
    const row=draft();
    recorded.set(row.id,row);
    dirty.add(row.id);
    const n=pending();
    move(n<0?cursor:n,scope,true);
    notify(n<0?'已记录完当前范围，请导出答卷。':'已暂存记录，已定位下个未审项目。');
  } catch(err) { notify(err.message,true,'validation'); }
};
window.addEventListener('beforeunload', e=>{
  if(edited||dirty.size){e.preventDefault();e.returnValue='';}
});
move(0);
if (info.synthetic) notify('合成测试专用页面。此处记录不能用于真人审阅。');

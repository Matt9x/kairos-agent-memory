// The original nine recovery reads remain intact. Mount this optional
// chapter afterwards, so its inputs never enter the recovery controller.
const template = get('comparison').content;
const recovery = document.querySelector('main');
get('subtitle').replaceWith(template.querySelector('#chapters'));
recovery.before(template);
const lab = {
  en: {
    'chapter-title': 'Replay', 'chapter-conflicts': 'Conflicts', 'chapter-recovery': 'Recovery',
    'look-title': 'One extra check.', 'look-accent': 'Which note?',
    'look-lead': 'The reader needs one daytime theme. Start with the teal brief. The gold badge has its own colour.',
    'scene-title': 'Compare three recorded orders', 'case-one': '1. Sketch last',
    'case-two': '2. Another teal', 'case-three': '3. Badge moves up',
    ranking: 'Input · retrieval order', a: 'Brief', b: 'Sketch', badge: 'Badge', a2: 'Insert',
    teal: 'Teal', plum: 'Plum', gold: 'Gold',
    blind: 'Next rank', directed: 'Same field', allRanked: 'All ranks',
    confirm_conflict: 'Conflict · ask a person', none_seen_in_window: 'No conflict seen yet',
    skipped: 'Not checked: ', complete: 'Whole sample checked', checked: 'Checked: ',
    hidden: 'Only the field lookup finds the plum sketch in one extra check. Rank two is a badge.',
    'matching-peer': 'Now the next rank finds the sketch. The field index picks the teal insert first: a2 sorts before b.',
    'both-miss': 'Both miss the sketch. The next rank is the badge; the index picks the insert. Only the full read sees both themes.',
    cost: (rows, keys, ids) => '+ counts extra notes checked. Only the field lookup needs an index: '
      + rows + ' rows to build, then ' + keys + ' key and ' + ids + ' IDs read. Not a timing test.',
    'inspect-lookup': 'Inspect this read and reproduce it', 'data-title': 'The recorded read',
    'data-info': 'Three examples from a 12-case synthetic report. The hash covers its full JSON output, not just this row.',
    'lab-check': 'Look up the case name in rows. The index nominates IDs in lexical order, not colours. No note wins automatically.',
    boundary: 'Offline replay of fixed synthetic reads. Seeing no conflict in a sample of two leaves the other notes unchecked.',
  },
  zh: {
    'chapter-title': '离线回放', 'chapter-conflicts': '冲突对照', 'chapter-recovery': '恢复检查',
    'look-title': '再查一条，', 'look-accent': '选哪条？',
    'look-lead': '阅读器的日间主题只能用一种颜色。先读青色初稿，金色徽章另算。',
    'scene-title': '切换三种固定排序', 'case-one': '1. 草图排末尾',
    'case-two': '2. 多一条青色', 'case-three': '3. 徽章提前',
    ranking: '输入 · 检索顺序', a: '初稿', b: '草图', badge: '徽章', a2: '附页',
    teal: '青色', plum: '紫色', gold: '金色',
    blind: '顺读下一条', directed: '查相同字段', allRanked: '读完全部',
    confirm_conflict: '发现冲突，交人确认', none_seen_in_window: '已查范围内未见冲突',
    skipped: '还没查：', complete: '已核对完整样本', checked: '已核对：',
    hidden: '同字段索引直接找到紫色草图。按排名多查一条，只读到了金色徽章。',
    'matching-peer': '这次按排名能找到草图。索引按编号排序，先选了同为青色的附页 a2，漏掉了草图 b。',
    'both-miss': '两边都漏了草图。顺读遇到徽章，索引先选了附页，只有完整对照看见了青、紫两种主题色。',
    cost: (rows, keys, ids) => '+ 表示额外核验的条数。只有同字段方案要建索引：先处理 ' + rows
      + ' 行元数据，查询时再查 ' + keys + ' 个键、读 ' + ids + ' 个编号。这里没有测耗时。',
    'inspect-lookup': '查看本次记录与复现命令', 'data-title': '证据来源',
    'data-info': '从 12 个合成对照中选出 3 例。下方摘要对应完整报告的 JSON 输出，而非当前这一行。',
    'lab-check': '在 rows 里按案例名复核。索引按编号排序提名，未使用颜色，也不会自动选定主题。',
    boundary: '离线回放固定合成案例。只查两条时，未见冲突的结论仅限于已查范围。',
  },
};

function node(tag, text, cls) {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (text) el.textContent = text;
  return el;
}
function paintLab() {
  const c = lab[lang];
  const active = selected('chapter') === 'conflicts';
  recovery.hidden = active;
  get('conflicts').hidden = !active;
  put('chapter-title', c['chapter-title']);
  put('chapter-conflicts', c['chapter-conflicts']);
  put('chapter-recovery', c['chapter-recovery']);
  document.querySelector('footer code').textContent = 'Kairos / ' + selected('chapter');
  if (!active) return paint();
  document.title = 'Kairos · ' + c['chapter-conflicts'];
  for (const [key, value] of Object.entries(c)) {
    if (typeof value === 'string' && get(key)) put(key, value);
  }
  const row = lookup.rows.find(item => item.input.name === selected('scene'));
  const { input, allRanked, indexBuild, lookup: probe } = row;
  const notes = allRanked.slots.flatMap(slot => slot.evidence);
  function tag(id, rank) {
    const { value } = notes.find(note => note.id === id);
    const el = node(rank ? 'li' : 'span', '', 'sample');
    el.dataset.id = id;
    el.dataset.colour = value;
    if (rank) el.append(node('small', '0' + rank));
    el.append(node('code', id));
    if (rank) el.append(node('span', c[id]), node('b', c[value]));
    else el.append(node('span', ' ' + c[value], 'visually-hidden'));
    return el;
  }
  get('ranked').replaceChildren(...input.ranked.map((id, i) => tag(id, i + 1)));
  const phrases = [];
  get('reads').replaceChildren(...['blind', 'directed', 'allRanked'].map(name => {
    const { ids, decision, coverage, extraChecks } = row[name];
    const card = node('article');
    card.dataset.method = name;
    card.dataset.decision = decision;
    const title = node('h3', c[name]);
    title.append(node('code', '+' + extraChecks));
    const list = node('div', '', 'seen');
    list.append(node('span', c.checked, 'visually-hidden'), ...ids.map(id => tag(id)));
    const rest = coverage.extent === 'closed_sample' ? c.complete : c.skipped + coverage.unexamined.join(', ');
    card.append(title, list, node('strong', c[decision]), node('p', rest));
    phrases.push(c[name] + ': ' + ids.join(', ') + '. ' + c[decision] + '. ' + rest);
    return card;
  }));
  put('explain', c[input.name]);
  put('cost', c.cost(indexBuild.metadataRows, probe.keyLookups, probe.postingIdsRead));
  put('lab-command', copy[lang].reproduce);
  put('look-sha', 'SHA-256  ' + lookup.sha256);
  put('look-trace', JSON.stringify(row, null, 2));
  put('look-update', [c[input.name], ...phrases].join(' · '));
}
get('language').addEventListener('click', paintLab);
for (const input of document.querySelectorAll('#chapters input, #scenes input')) {
  input.addEventListener('change', paintLab);
}
paintLab();

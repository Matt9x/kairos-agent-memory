// This optional chapter displays archived observations, not live rules.
const sourceTemplate = get('source-lab-template').content;
const sourceChapter = sourceTemplate.querySelector('main');
get('chapters').querySelector('.choices').append(sourceTemplate.querySelector('#source-tab'));
document.querySelector('footer').before(sourceChapter);
const sourceRadio = get('source-tab').querySelector('input');
sourceRadio.checked = true;
const sourceCopy = {
  en: {
    'source-tab-name':'Sources','source-kicker':'Source Lab · Three captured edits',
    'source-title':'Does this evidence','source-accent':'still hold?',
    'source-lead':'The same four saved notes face three checks. Find what changed, then see what each check keeps.',
    'source-case-label':'Pick a captured input change',
    'case-credits':'1. Credits only','case-contrast':'2. A linked section','case-missing':'3. Missing entry',
    'source-delta-label':'What changed','source-before-label':'Before','source-after-label':'After',
    'source-outcomes-label':'What reaches the agent',
    whole:'Whole file',direct:'Direct anchor',closed:'Declared dependencies',
    notes:{headline:'Preview card','layout-note':'Layout',caption:'Caption',independent:'Test guide'},
    cases:{
      credits: ['Unrelated edit · only credits changed','All guide notes are paused by the whole-file check. Checking known dependencies keeps the guide notes because their sections are unchanged.'],
      contrast: ['Linked edit · the card and layout sections are unchanged','The card cites layout and tone. Both depend on contrast, counted once. A direct check misses that edit; the declared check withholds the card and layout.'],
      missing: ['Author list changed · the guide itself is unchanged','The author list no longer defines contrast. Direct and whole-file checks do not test that list. The declared check withholds notes that need the missing entry.'],
    },
    absent:'No entry recorded',
    flat:(whole,anchored)=>'Separate round 41 fixture, also credits only: whole file kept '+whole+'; declared sections kept '+anchored+'.',
    'source-detail-label':'Inspect the captured evidence','source-origin':'Recorded results',
    'source-origin-note':'The hashes cover the full original CLI reports. The excerpt above is from the captured fixture, not from a live file.',
    'source-reproduce':'Reproduce in the source checkout','source-reproduce-note':'Node.js 22+. These commands inspect disposable synthetic files. The HTML only replays the recorded rows.',
    run42:'Round 42 · dependency comparison',run41:'Round 41 · separate flat sections',
    boundary:'Frozen synthetic replay of real temporary-file changes. Notes are never executed or approved.',
  },
  zh: {
    'source-tab-name':'来源','source-kicker':'来源实验 · 三次实际记录',
    'source-title':'这段依据','source-accent':'还有效吗？',
    'source-lead':'同样四条记忆，用三种方法复核。先看哪段改了，再看哪些记忆能进入上下文。',
    'source-case-label':'选择一组已记录的改动',
    'case-credits':'1. 只改致谢','case-contrast':'2. 改动依赖段','case-missing':'3. 缺少声明',
    'source-delta-label':'这次改了什么','source-before-label':'改动前','source-after-label':'改动后',
    'source-outcomes-label':'哪些记忆进入上下文',
    whole:'核对全文件',direct:'只查直接锚点',closed:'沿声明核对依赖',
    notes:{headline:'预览卡片','layout-note':'布局',caption:'说明文字',independent:'测试指南'},
    cases:{
      credits:['无关改动 · 只改了致谢','全文件核对暂停所有指南记忆。按已声明依赖核对时，相关段落未变，指南记忆仍可保留。'],
      contrast:['依赖段改动 · 卡片与布局段本身没变','卡片引用布局和色调，两者共同依赖对比度，只需核对一次。只查直接锚点会漏掉；沿声明核对会暂停卡片和布局。'],
      missing:['作者清单改动 · 指南全文没变','作者清单不再定义对比度。只查直接锚点或全文件都没核对该清单；沿声明核对会暂缓需要这一项的记忆。'],
    },
    absent:'清单中已没有这项',
    flat:(whole,anchored)=>'第 41 轮是另一个只改致谢的样本：全文件保留 '+whole+' 条，预声明段落保留 '+anchored+' 条。',
    'source-detail-label':'查看实际记录','source-origin':'记录来源',
    'source-origin-note':'摘要对应完整原始 CLI 报告。上方摘录出自已捕获的夹具，不是本机实时文件。',
    'source-reproduce':'在源码目录复现','source-reproduce-note':'需要 Node.js 22+。命令只读写临时合成文件；HTML 仅选择已记录的行。',
    run42:'第 42 轮 · 依赖对照',run41:'第 41 轮 · 独立的直接段落对照',
    boundary:'真实临时文件改动的固定合成回放。记忆不会在这里被执行或授权。',
  },
};
function paintSourceLab() {
  const c = sourceCopy[lang];
  put('source-tab-name',c['source-tab-name']);
  const isSource = selected('chapter') === 'sources';
  sourceChapter.hidden = !isSource;
  if (!isSource) return;
  recovery.hidden = true;
  get('conflicts').hidden = true;
  document.title = 'Kairos · ' + c['source-tab-name'];
  document.querySelector('footer code').textContent = 'Kairos / sources';
  for (const [key,value] of Object.entries(c)) {
    if (typeof value === 'string' && get(key)) put(key,value);
  }
  const key = selected('source-case');
  const chosen = sourceReplay.cases.find(r=>r.key===key);
  const flat = key === 'credits' ? sourceReplay.flat : null;
  const [delta, answer] = c.cases[key];
  sourceChapter.dataset.case = key;
  put('source-file', chosen.file);
  put('source-before', chosen.before[lang]);
  put('source-after', chosen.after ? chosen.after[lang] : c.absent);
  get('source-after').dataset.absent = String(!chosen.after);
  put('source-delta-note',delta);
  put('source-answer',answer);
  get('source-flat').hidden = !flat;
  put('source-flat', flat ? c.flat(flat.row.strict.length,flat.row.anchored.length) : '');
  const counts = [];
  get('source-methods').replaceChildren(...['whole','direct','closed'].map(method=>{
    const result = chosen.row[method];
    const item = node('article');
    item.dataset.kind = method;
    const label=node('div','','source-method-title');
    label.append(node('h3',c[method]),node('span',result.length+'/'+sourceReplay.candidateIds.length,'source-count'));
    const list=node('ul');
    for (const id of result) {
      const li=node('li',c.notes[id]);
      li.dataset.id=id;
      list.append(li);
    }
    item.append(label,list);
    counts.push(c[method]+': '+result.length+'/'+sourceReplay.candidateIds.length+'.');
    return item;
  }));
  const origins = flat ? ['chain','flat'] : ['chain'];
  get('source-digests').replaceChildren(...origins.map(origin=>{
    const holder=node('div');
    const p=sourceReplay.provenance[origin];
    holder.append(node('strong',origin==='chain'?c.run42:c.run41),node('code','SHA-256  '+p.sha256));
    return holder;
  }));
  put('source-commands',origins.map(key=>sourceReplay.provenance[key].command).join('\n'));
  put('source-trace',JSON.stringify({ origin:sourceReplay.provenance.chain, capture:chosen,
    ...(flat ? { separateFlatOrigin:sourceReplay.provenance.flat, separateFlatCapture:flat } : {}) },null,2));
  put('source-update',[delta,...counts,answer].join(' '));
}
get('language').addEventListener('click',paintSourceLab);
for (const input of document.querySelectorAll('#chapters input, #source-cases input')) {
  input.addEventListener('change',paintSourceLab);
}
paintSourceLab();

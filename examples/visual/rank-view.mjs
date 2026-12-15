import { budgets, choices, placements, rankFrame, relevanceFrame } from './rank.mjs';

export const rankCopy = {
  en: {
    label: 'Search depth',
    lead: 'Check 3 or 6 notes. Keep up to 3.',
    scope: 'Synthetic rankings, checked locally. Cost counts candidate positions, not latency.',
    ranking: 'Candidate order', budget: 'Check up to', candidates: 'Ranked notes',
    first: n => n ? `${n} retired nodes first` : 'Current notes only',
    empty: 'No candidates', supplied: n => `${n} supplied`,
    ref: 'Ref', server: id => 'Test on node ' + id, tests: 'Run Vitest', coverage: 'Check coverage', report: 'Save report',
    unchecked: 'Not checked', blocked: 'Retired', included: 'Kept',
    none: 'The retriever returned no IDs for the Python formatter question.',
    emptyContext: 'No candidates to check.', noMatch: 'No eligible note in this window.',
    cost: (checked, blocked) => `${checked} checked · ${blocked} withheld`,
    upstream_empty: ['The search returned nothing.', 'No candidates reached Kairos. A larger budget alone cannot add notes.'],
    no_eligible_in_window: ['Every checked note was outdated.', 'The remaining notes have not been checked yet.'],
    partial: ['One test instruction made it through.', 'The first five sources changed. The sixth note is current. The last two were not checked.'],
    filled: ['All three test instructions are in.', 'The order stayed fixed. Only current notes reached the agent.'],
    widen: 'Check up to 6', next: n => n === 'empty' ? 'Try no candidates' : n ? `Put ${n} retired nodes first` : 'Try current notes only',
    trace: 'The full synthetic order is visible for comparison. Only checked positions have source records below. The result comes from recallRanked.',
  },
  zh: {
    label: '候选窗口',
    lead: '分别核验 3 条和 6 条，最多保留 3 条。',
    scope: '本地合成排序。成本按核验的候选位置数计算，不代表耗时。',
    ranking: '候选顺序', budget: '最多核验', candidates: '候选记忆',
    first: n => n ? `前 ${n} 条指向停用节点` : '只有有效说明',
    empty: '没有候选', supplied: n => `共 ${n} 条`,
    ref: '引用', server: id => '在节点 ' + id + ' 测试', tests: '运行 Vitest', coverage: '检查覆盖率', report: '保存测试报告',
    unchecked: '未核验', blocked: '已停用', included: '已纳入',
    none: '询问 Python 格式化工具时，检索器没有返回任何候选 ID。',
    emptyContext: '没有候选可核验。', noMatch: '窗口内没有有效记忆。',
    cost: (checked, blocked) => `核验 ${checked} 条 · 拦截 ${blocked} 条`,
    upstream_empty: ['检索器没有返回候选。', '没有 ID 进入 Kairos。只提高核验上限，也不会多出记忆。'],
    no_eligible_in_window: ['核验过的说明都已过期。', '窗口外的说明还没核验，可能仍有用。'],
    partial: ['找到了一条有效说明。', '前五条的来源都已变更，第六条仍然有效。最后两条尚未核验。'],
    filled: ['三条测试说明都进入了上下文。', '顺序没变，只有来源仍有效的说明才会进入上下文。'],
    widen: '改为最多核验 6 条', next: n => n === 'empty' ? '试试没有候选' : n ? `让前 ${n} 条指向停用节点` : '试试只有有效说明',
    trace: '为了便于比较，页面展示完整的合成排序。只有核验过的位置才会列出来源记录，结果来自 recallRanked。',
  },
};

export const relevanceCopy = {
  en: {
    label: 'Relevance', lead: 'Which test instructions apply? Human labels do not filter the result.',
    scope: 'Synthetic rankings · H4/R1. Labels are supplied by the example, not predicted by Kairos.',
    front: 'Clustered early', spread: 'Spread out', order: 'Retired notes',
    room: 'Design meeting in room 4', relevant: 'Relevant', unrelated: 'Off topic',
    summary: n => 'Human labels · ' + (n === null ? 'Nothing to label' : n + ' relevant'),
    empty: ['Nothing cleared the source check.', 'The first three notes cite retired test nodes. Try the same ten notes in a different order.'],
    unrelatedOnly: ['Current, but off topic.', 'Room 4 has a current source. It says nothing about testing, but the agent still receives it.'],
    useful: ['One test instruction made it through.', 'The report at rank four is relevant. The room note stays in the agent context too.'],
    toFront: 'Cluster retired notes early', toSpread: 'Spread retired notes', narrow: 'Check up to 3',
    trace: 'H4/R1 from paired-budget.mjs. The result is the unmodified adapter output. The manual field separately labels the four current notes for this question.',
  },
  zh: {
    label: '相关性', lead: '哪些测试说明还适用？人工标签不参与筛选。',
    scope: '合成排序 · H4/R1。相关性来自示例的固定人工标注，不由 Kairos 预测。',
    front: '过期项集中靠前', spread: '过期项分散', order: '候选顺序',
    room: '设计组在 4 号会议室开会', relevant: '相关', unrelated: '无关',
    summary: n => '人工标注 · ' + (n === null ? '无内容可标注' : '相关 ' + n + ' 条'),
    empty: ['没有记忆通过来源核验。', '前三条都指向已停用的测试节点。试试只改变这十条记忆的排序。'],
    unrelatedOnly: ['来源有效，却答非所问。', '会议室信息仍然有效，但没有提供任何测试说明。它依然进入了智能体上下文。'],
    useful: ['一条测试说明进入了上下文。', '第四条“保存测试报告”与问题相关。会议室信息也留在上下文里。'],
    toFront: '让过期项集中靠前', toSpread: '分散过期项', narrow: '改为最多核验 3 条',
    trace: '来自 paired-budget.mjs 的 H4/R1 对照。result 是未经二次筛选的返回值。manual 单独记录四条有效记忆对本问题的人工标签。',
  },
};

// Each action changes either order or budget, never both.
const pairedNext = {
  front: { 3: ['spread', 3, 'toSpread'], 6: ['front', 3, 'narrow'] },
  spread: { 3: ['spread', 6, 'widen'], 6: ['front', 6, 'toFront'] },
};

// A short guided path also works without touching either control.
const nextCase = new Map([[3, 5], [5, 6], [6, 'empty'], ['empty', 0], [0, 3]]);
export function createRankView({ get, put, append, render }) {
  const defaults = mode => ({ leading: mode === 'rank' ? 3 : 'front', budget: 3 });
  const states = { rank: defaults('rank'), relevance: defaults('relevance') };
  function restore({ scenario, leading, budget }) {
    for (const key of ['rank', 'relevance']) {
      states[key] = key === scenario ? { leading, budget } : defaults(key);
    }
  }
  let mode;
  const select = get('ranking');
  select.addEventListener('change', () => {
    states[mode].leading = (mode === 'rank' ? choices : placements)[select.selectedIndex];
    render();
  });
  for (const amount of budgets) {
    const button = append(get('budgets'), 'button', amount);
    button.type = 'button';
    button.value = amount;
    button.addEventListener('click', () => { states[mode].budget = amount; render(); });
  }

  function next() {
    const { leading, budget } = states[mode];
    if (mode === 'relevance') {
      const [order, depth, key] = pairedNext[leading][budget];
      return { leading: order, budget: depth, labelKey: key };
    }
    if (leading > 0 && budget === 3) return { leading, budget: 6, labelKey: 'widen' };
    const order = nextCase.get(leading);
    return { leading: order, budget: order === 0 || order === 3 ? 3 : budget, labelKey: 'next' };
  }
  function advance() {
    const { leading, budget } = next();
    states[mode] = { leading, budget };
    render();
  }
  function restart() {
    states[mode] = defaults(mode);
    render();
  }

  function paint(locale, scenario) {
    const paired = scenario === 'relevance';
    if (mode !== scenario) {
      mode = scenario;
      select.replaceChildren();
      for (const value of paired ? placements : choices) append(select, 'option', '').value = value;
    }
    const { leading, budget } = states[mode];
    const c = paired ? { ...rankCopy[locale], ...relevanceCopy[locale] } : rankCopy[locale];
    const frame = paired ? relevanceFrame(leading, budget) : rankFrame(leading, budget);
    const { rankedIds, checks, result, manual } = frame;
    const { items, limit, examined, outcome } = result;
    const annotations = get('manual-tags');
    annotations.replaceChildren();
    get('manual').hidden = !manual;
    let [headline, explanation] = c[outcome];
    let summary = '';
    if (manual) {
      const count = manual.returned.filter(row => row.label === 'relevant').length;
      summary = c.summary(items.length ? count : null);
      put('manual-title', summary);
      for (const { id, label } of manual.returned) {
        append(annotations, 'span', id + ' · ' + c[label], label);
      }
      [headline, explanation] = !items.length ? c.empty : count ? c.useful : c.unrelatedOnly;
    }
    const cost = c.cost(examined, examined - items.length);
    const following = next();
    const fields = {
      'ranking-label': paired ? c.order : c.ranking, 'budget-label': c.budget, 'rank-title': c.candidates,
      supplied: c.supplied(rankedIds.length), count: `${items.length} / ${limit}`,
      'empty-pool': c.none, 'empty-result': examined ? c.noMatch : c.emptyContext,
      headline, explanation, verdict: cost, trace: JSON.stringify(frame, null, 2), explainer: c.trace,
      'advance-label': following.labelKey === 'next' ? c.next(following.leading) : c[following.labelKey],
    };
    for (const [id, text] of Object.entries(fields)) put(id, text);
    get('advance-icon').setAttribute('href', '#arrow-icon');
    for (const option of select.options) {
      option.textContent = paired ? c[option.value] : option.value === 'empty' ? c.empty : c.first(Number(option.value));
    }
    select.value = leading;
    for (const button of get('budgets').children) {
      button.setAttribute('aria-pressed', String(Number(button.value) === budget));
    }

    get('rank-list').replaceChildren();
    get('empty-pool').hidden = rankedIds.length > 0;
    rankedIds.forEach((id, i) => {
      const check = checks[i];
      const state = !check ? 'unchecked' : check.included ? 'included' : 'blocked';
      const row = append(get('rank-list'), 'li', '', state);
      append(row, 'span', String(i + 1).padStart(2, '0'), 'number');
      append(row, 'code', id);
      append(row, 'span', c[id] ?? c.server(id.slice(-1).toUpperCase()), 'meaning');
      const version = check ? `${c.ref} ${check.ref.sourceVersion} → ${check.current.sourceVersion}` : '';
      append(row, 'code', version, 'rank-ref');
      append(row, 'span', c[state], 'rank-state');
    });
    get('context').replaceChildren();
    for (const item of items) append(get('context'), 'li', item.statement);
    get('context').hidden = !items.length;
    get('empty-result').hidden = items.length > 0;
    put('announcement', `${c.label}. ${cost}. ${summary} ${headline} ${explanation} ${items.map(i => i.statement).join(' ')}`);
  }
  return { paint, restart, advance, restore, position: key => ({ ...states[key] }) };
}

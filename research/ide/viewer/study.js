'use strict';
(function kairosReader() {
  const el = id => document.getElementById(id);
  const study = JSON.parse(el('study').content.textContent);
  const names = {
    current: '仅签名直写', symbol: '整段函数复核', binding: '按绑定复核',
    mapped: '仅签名映射', mapped_plus: '映射加旧例'
  };
  const categories = { migration: '旧调用失效', body: '实现变化', transfer: '需求变化' };
  const models = { 'qwen2.5-coder:7b': 'Qwen2.5-Coder 7B', 'qwen3:4b-instruct-2507-q8_0': 'Qwen3 4B' };
  const outcomes = { win: '只有候选通过', loss: '只有参照通过', miss: '都失败', both: '都通过' };
  const reasons = {
    ok: '通过', INVALID_CALL: '无效调用，未写入',
    binding_rejected: '无法绑定参数', binding_mismatch: '参数去向不符'
  };
  const guide = {
    mapped_plus_vs_mapped: '两组都做参数映射，仅改变是否附上可用旧例。',
    binding_vs_current: '两组直接写调用，候选组可拿到旧例，部分任务只给旧例。',
    binding_vs_symbol: '两组都能在失效时补充签名，旧例的复核范围不同。',
    mapped_plus_vs_binding: '同时改变输出方式和签名供给，无法单独归因于记忆。'
  };
  const views = {
    quality: {
      headings: ['成功率与通过数', '已写入', '总 token', 'token / 成功'],
      note: '已写入包括写入后未通过检查的调用。总用量包含所有尝试的模型输入和输出。每次成功用量以总 token 除以通过次数，分母为零时显示「—」。'
    },
    host: {
      headings: ['旧例交付率与次数', '签名交付', '拦截后补签名', '补签名后通过'],
      note: '签名交付包括只给签名和同时给出旧例。后两列只看旧例被拦下的尝试，分母依次为拦截数和补签名数。整段函数变化也可能拦下仍可用的旧例。'
    },
    time: {
      headings: ['任务中位耗时', '交付中位数', '推理中位数', '任务 P95'],
      note: '单位为毫秒，含失败尝试。任务从打开文档到完成保存或放弃，含交付、模型、写前复核等步骤。条长按当前五组的中位数最大值缩放。P95 取最近秩次。'
    }
  };
  let view = 'quality', filtered = [], groups = [], selected = [], cand, ref;
  let intervalSet = null;
  const fields = ['model', 'category', 'seed'];
  const num = (n, digits = 0) => n == null ? '—' :
    n.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
  const signed = (n, digits = 0) => n == null ? '—' : (n > 0 ? '+' : n < 0 ? '−' : '') + num(Math.abs(n), digits);
  const percent = v => v == null ? '—' : num(v * 100, 1) + '%';
  const tone = v => v > 0 ? 'positive' : v < 0 ? 'negative' : '';
  const sum = (rows, k) => rows.reduce((n, r) => n + Number(r[k]), 0);
  const feature = (r, k) => String(r[k]);
  const modelLabel = r => `${models[r.model]} · ${r.seed}`;
  const describe = r => `${r.repo}　/　${modelLabel(r)}`;
  const node = (tag, value, cls) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (value != null) n.textContent = value;
    return n;
  };
  const text = (id, value) => { el(id).textContent = value; };
  const slice = arm => filtered.filter(r => r.arm === arm);
  const outcome = (candidate, reference) => candidate.passed ?
    (reference.passed ? 'both' : 'win') : (reference.passed ? 'loss' : 'miss');
  const bucket = rows => {
    const pairs = new Map();
    for (const r of rows) {
      const k = [r.id, r.model, r.seed].join('|');
      if (!pairs.has(k)) pairs.set(k, {});
      pairs.get(k)[r.arm] = r;
    }
    return [...pairs.values()];
  };

  function openingFigure() {
    const pairs = bucket(study.rows);
    const cmp = (a, b) => a.localeCompare(b, 'en');
    pairs.sort(({ mapped: a }, { mapped: b }) =>
      cmp(a.model, b.model) || a.seed - b.seed || cmp(a.repo, b.repo));
    for (const pair of pairs) {
      const type = outcome(pair.mapped_plus, pair.mapped);
      const box = node('span', null, type);
      box.title = `${describe(pair.mapped)} · ${outcomes[type]}`;
      el('matrix').append(box);
    }
    const [first, gap, second] = study.durations.map(n => num(n / 1000, 2));
    text('durations', `VS Code 1.150.0 桌面版，共 20 组重启、40 个应用进程。第一会话时长中位数 ${first} 秒，进程间隔中位数 ${gap} 秒，第二会话时长中位数 ${second} 秒。每个会话包含 24 题，整次启动耗时与上方逐题计时分开。`);
    for (const [key, value] of Object.entries(study.hashes)) {
      el('hashes').append(node('dt', key), node('dd', value, 'digest'));
    }
  }

  function stats(rows) {
    const n = rows.length;
    const passed = sum(rows, 'passed'), tokens = sum(rows, 'tokens');
    const ordered = k => rows.map(r => r[k]).sort((a, b) => a - b);
    const median = k => {
      const all = ordered(k);
      return (all[Math.floor(n / 2)] + all[Math.floor((n - 1) / 2)]) / 2;
    };
    const blocked = rows.filter(r => r.status === 'changed');
    const delivered = sum(rows, 'delivered');
    return {
      n, passed, tokens, applied: sum(rows, 'applied'), perSuccess: passed ? tokens / passed : null,
      delivered, evidence: sum(rows, 'evidence'), blocked: blocked.length,
      recovered: sum(blocked, 'evidence'), recoveredPass: blocked.filter(r => r.evidence && r.passed).length,
      elapsed: median('elapsedMs'), model: median('modelMs'), delivery: median('deliveryMs'),
      p95: ordered('elapsedMs')[Math.ceil(n * .95) - 1]
    };
  }

  function drawTable() {
    const data = Object.entries(names).map(([key, name]) => [key, name, stats(slice(key))]);
    const maxTime = Math.max(...data.map(([, , s]) => s.elapsed));
    const header = node('div', null, 'arm head');
    const labels = views[view].headings;
    for (const label of ['策略', ...labels]) header.append(node('div', label));
    el('arms').replaceChildren(header);
    for (const [key, name, s] of data) {
      const active = key === cand ? ' active' : key === ref ? ' reference' : '';
      const row = node('div', null, 'arm' + active);
      const title = node('div');
      title.append(node('h3', name), node('code', key));
      const metrics = node('div');
      const description = node('div', null, 'bar-label');
      let label, value, width, other;
      if (view === 'quality') {
        width = s.passed / s.n;
        label = percent(width);
        value = `${s.passed} / ${s.n}`;
        other = [`${s.applied} / ${s.n}`, num(s.tokens), num(s.perSuccess, 1)];
      } else if (view === 'host') {
        width = s.delivered / s.n;
        label = percent(width);
        value = `${s.delivered} / ${s.n}`;
        other = [`${s.evidence} / ${s.n}`, s.blocked ? `${s.recovered} / ${s.blocked}` : '—',
          s.recovered ? `${s.recoveredPass} / ${s.recovered}` : '—'];
      } else {
        width = maxTime ? s.elapsed / maxTime : 0;
        label = num(s.elapsed, 1) + ' ms';
        value = `${s.n} 次`;
        other = [s.delivery, s.model, s.p95].map(t => num(t, 1));
      }
      description.append(node('b', label), node('span', value));
      const track = node('div', null, 'track');
      const fill = node('i');
      fill.style.width = (100 * width) + '%';
      track.append(fill);
      metrics.append(node('span', labels[0], 'metric-label'), description, track);
      row.append(title, metrics);
      other.forEach((v, i) => {
        const metric = node('div', null, 'value');
        metric.setAttribute('aria-label', labels[i + 1] + ' ' + v);
        metric.append(node('span', labels[i + 1], 'metric-label'), node('span', v));
        row.append(metric);
      });
      el('arms').append(row);
    }
    let note = views[view].note;
    if (view === 'host') {
      const migrations = filtered.filter(r => r.category === 'migration');
      const dormant = migrations.filter(r => r.status === 'changed');
      const offered = slice('binding').filter(r => r.delivered);
      note += ` 当前筛选下 ${filtered.length} 次尝试均观察到 CodeLens 和主动交付事件。`;
      if (offered.length) {
        const explicit = offered.filter(r => r.exampleUsed === true).length;
        note += ` 按绑定复核送出 ${offered.length} 次旧例，明确选择复用 ${explicit} 次，其余 ${offered.length - explicit} 次是否依赖旧例未知。映射任务没有原样复用选项。`;
      }
      if (migrations.length) note += ` 当前范围有 ${dormant.length} 次迁移拦截，交付旧例 ${sum(dormant, 'delivered')} 次。在 ${migrations.length} 次迁移尝试中，错误沿用旧语法 ${migrations.filter(r => r.usedOldSyntax && !r.passed).length} 次。`;
    }
    text('table-note', note);
  }

  function drawPair() {
    const a = stats(slice(cand)), b = stats(slice(ref));
    const count = type => groups.filter(g => outcome(g[cand], g[ref]) === type).length;
    const wins = count('win'), losses = count('loss');
    const delta = (wins - losses) / groups.length;
    const saving = a.perSuccess !== null && b.perSuccess ? 1 - a.perSuccess / b.perSuccess : null;
    const ci = intervalSet?.[el('contrast').value];
    text('contrast-guide', guide[el('contrast').value]);
    text('paired-size', `${groups.length} 对结果　·　${names[cand]} 对 ${names[ref]}`);
    el('effects').replaceChildren();
    function effect(label, v, interval, suffix) {
      const block = node('div', label, 'effect');
      const point = node('b', v == null ? '—' : signed(v * 100, 1), tone(v));
      if (v != null) point.append(node('span', suffix));
      block.append(point);
      const range = interval ? `95% 区间 [${interval.map(n => signed(n * 100, 2)).join(', ')}]` : '未提供区间';
      block.append(node('small', range));
      el('effects').append(block);
    }
    effect('通过率变化', delta, ci?.passDelta, '个百分点');
    effect('每次成功的 token 节省率', saving, ci?.tokenSaving, '%');
    el('paired-bar').replaceChildren();
    el('paired-label').replaceChildren();
    for (const [key, name] of [['win', '新增通过'], ['both', '共同通过'], ['miss', '共同失败'], ['loss', '退化']]) {
      const amount = count(key);
      const strip = node('i');
      strip.style.width = 100 * amount / groups.length + '%';
      el('paired-bar').append(strip);
      const item = node('span', name);
      item.append(node('b', amount, key === 'win' ? 'positive' : key === 'loss' ? 'negative' : ''));
      el('paired-label').append(item);
    }
    el('strata').replaceChildren();
    for (const [key, name] of Object.entries(categories)) {
      const matching = groups.filter(g => g[cand].category === key);
      if (!matching.length) continue;
      const x = matching.filter(g => g[cand].passed).length;
      const y = matching.filter(g => g[ref].passed).length;
      const row = node('div', null, 'stratum');
      row.append(node('span', name), node('span', `${y} → ${x} / ${matching.length}`),
        node('b', signed(x - y) + ' 次', tone(x - y)));
      el('strata').append(row);
    }
    const changed = new Set(groups.filter(g => g[cand].passed !== g[ref].passed).map(g => g[cand].repo));
    const rest = changed.size === 1 ? `，来自 ${[...changed][0]}` : `，涉及 ${changed.size} 个仓库`;
    text('paired-change', `有 ${wins + losses} 对结果发生变化${rest}。候选组总用量变化 ${signed(a.tokens - b.tokens)} 个 token。`);
    const explanation = ci ? '区间按仓库整组重采样 10,000 次，未做多重比较校正，仅作描述。'
      : '多维组合筛选只展示点估计，原分析未计算该组合的区间。';
    text('interval-note', `${explanation} 通过率以候选减参照，单位为百分点。节省比例为 1 减去两组每次成功用量之比，负数表示增加。`);
  }

  function snippet(r, prefix = '') {
    const box = node('article', null, 'snippet');
    const top = node('div', null, 'row');
    top.append(node('h3', prefix + names[r.arm]),
      node('span', reasons[r.reason] || r.reason, r.passed ? 'badge' : 'badge bad'));
    const code = node('pre');
    code.append(node('code', r.adapter));
    let evidence = r.status === 'changed' ? '拦下旧例，补签名' :
      r.delivered ? '已给旧例' + (r.evidence ? '与签名' : '') : '只给签名';
    if (r.exampleUsed === true) evidence += '，明确复用';
    const detail = `第 ${r.pair} 组 · ${evidence} · ${r.applied ? '已写入' : '未写入'}`;
    const cost = `输入 ${r.inputTokens} + 输出 ${r.outputTokens} token · 交付 ${num(r.deliveryMs, 1)} ms · 全程 ${num(r.elapsedMs, 1)} ms`;
    box.append(top, code, node('p', detail, 'meta'), node('p', cost, 'meta'),
      node('p', 'SHA-256　' + r.fileDigest, 'digest'));
    return box;
  }

  function showCase() {
    const i = el('case').selectedIndex;
    const current = selected[i];
    el('prev').disabled = !current || i === 0;
    el('next').disabled = !current || i === selected.length - 1;
    el('other').hidden = !current;
    text('position', current ? `${i + 1} / ${selected.length}` : '0 / 0');
    el('files').replaceChildren();
    el('extra-files').replaceChildren();
    if (!current) {
      text('case-head', '当前条件下没有这种结果。可切换配对结果或重置筛选。');
      return;
    }
    const r = current[cand];
    el('case-head').replaceChildren(node('h3', describe(r)),
      node('p', `${categories[r.category]} · ${r.id} · ${outcomes[outcome(r, current[ref])]}`, 'sub'));
    el('files').append(snippet(current[ref], '参照 · '), snippet(r, '候选 · '));
    for (const key of Object.keys(names)) {
      if (key !== ref && key !== cand) el('extra-files').append(snippet(current[key]));
    }
  }

  function listCases() {
    const mode = el('outcome').value;
    const classify = g => outcome(g[cand], g[ref]);
    const order = Object.keys(outcomes);
    selected = groups.filter(g => mode === 'all' || classify(g) === mode);
    selected.sort((a, b) => order.indexOf(classify(a)) - order.indexOf(classify(b)) ||
      describe(a[cand]).localeCompare(describe(b[cand]), 'en'));
    const list = el('case');
    list.replaceChildren();
    list.disabled = selected.length === 0;
    if (list.disabled) list.append(node('option', '当前无匹配结果'));
    for (const group of selected) {
      const r = group[cand];
      const item = node('option', `${describe(r)} · ${outcomes[classify(group)]}`);
      item.value = [r.id, r.model, r.seed].join('|');
      list.append(item);
    }
    list.selectedIndex = 0;
    showCase();
  }

  function update() {
    const filters = fields.filter(key => el(key).value);
    intervalSet = filters.length < 2 ? study.intervals[filters.length ? el(filters[0]).value : 'all'] : null;
    filtered = study.rows.filter(r => filters.every(key => feature(r, key) === el(key).value));
    groups = bucket(filtered);
    [cand, ref] = el('contrast').value.split('_vs_');
    const count = new Set(filtered.map(r => r.repo)).size;
    text('scope', `${count} 个仓库　/　每组 ${groups.length} 次　/　共 ${filtered.length} 次尝试`);
    drawTable();
    drawPair();
    listCases();
  }

  for (const field of [...fields, 'contrast']) el(field).addEventListener('change', update);
  el('outcome').addEventListener('change', listCases);
  el('case').addEventListener('change', showCase);
  for (const button of document.querySelectorAll('[data-view]')) {
    button.addEventListener('click', () => {
      view = button.dataset.view;
      for (const b of document.querySelectorAll('[data-view]')) b.setAttribute('aria-pressed', String(b === button));
      drawTable();
    });
  }
  el('reset').addEventListener('click', () => {
    for (const field of fields) el(field).selectedIndex = 0;
    el('outcome').selectedIndex = 0;
    update();
  });
  for (const [id, amount] of [['prev', -1], ['next', 1]]) {
    el(id).addEventListener('click', () => {
      if (el(id).disabled) return;
      el('case').selectedIndex += amount;
      showCase();
    });
  }
  openingFigure();
  update();
  el('viewer').hidden = false;
})();

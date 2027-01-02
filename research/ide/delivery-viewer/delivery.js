'use strict';
(function deliveryReader() {
  const el = id => document.getElementById(id);
  const study = JSON.parse(el('study').content.textContent);
  const names = { no_context: '仅阻断', discretionary: '自由取证', forced: '固定取证', push: '自动交付' };
  const categories = { migration: '旧调用失效', body: '实现变化', transfer: '需求变化' };
  const models = { 'qwen2.5-coder:7b': 'Qwen2.5-Coder 7B', 'qwen3:4b-instruct-2507-q8_0': 'Qwen3 4B' };
  const outcomes = { win: '仅自动交付通过', loss: '仅参照通过', miss: '都失败', both: '都通过' };
  const reasons = {
    UNBINDABLE_CALL: '无法绑定，未写入', INVALID_PROPOSAL: '无有效提议',
    binding_rejected: '绑定失败', binding_mismatch: '参数去向不符'
  };
  const views = {
    quality: {
      headings: ['通过率与次数', '总 token', 'token / 成功', '耗时中位数'],
      note: '每次成功的用量为全部输入和输出 token 除以通过次数，计入失败及额外取证轮次。无成功时显示「—」。表中耗时单位为毫秒。'
    },
    host: {
      headings: ['获得当前签名', '获得旧例', '显式读取', '模型调用'],
      note: '这里记录模型实际收到的内容。显式读取只算写回答前向宿主取证，排除写入前的复核。自由取证每读一次会增加一轮模型调用，固定取证由集成程序先读。'
    },
    save: {
      headings: ['已写入比例与次数', '未写入', '写后失败', '旧提议 / 旧写入'],
      note: '未写入也计为失败。最后一列仅统计迁移题，依次为提议和保存内容与旧调用语法重合的次数。相同语法不能证明模型看过旧例。'
    }
  };
  const node = (tag, value, cls) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (value != null) n.textContent = value;
    return n;
  };
  const text = (id, value) => { el(id).textContent = value; };
  const num = (n, digits = 0) => n == null ? '—' :
    n.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
  const signed = (n, digits = 0) => n == null ? '—' :
    (n > 0 ? '+' : n < 0 ? '−' : '') + num(Math.abs(n), digits);
  const tone = v => v > 0 ? 'positive' : v < 0 ? 'negative' : '';
  const sum = (rows, k) => rows.reduce((n, r) => n + Number(r[k]), 0);
  const average = xs => xs.reduce((n, v) => n + v, 0) / xs.length;
  const median = xs => {
    const sorted = [...xs].sort((a, b) => a - b);
    return (sorted[Math.floor(xs.length / 2)] + sorted[Math.floor((xs.length - 1) / 2)]) / 2;
  };
  const distinct = (rows, k) => new Set(rows.map(r => r[k])).size;
  const describe = r => {
    const symbol = study.symbols[r.id];
    return `${r.repo}${symbol ? ' · ' + symbol : ''}　/　${models[r.model]} · ${r.seed}`;
  };
  const compare = (a, b) => a.localeCompare(b, 'en');
  const outcome = (candidate, reference) => candidate.passed ?
    (reference.passed ? 'both' : 'win') : (reference.passed ? 'loss' : 'miss');
  function match(rows) {
    const paired = new Map();
    for (const r of rows) {
      const k = JSON.stringify([r.id, r.model, r.seed]);
      if (!paired.has(k)) paired.set(k, {});
      paired.get(k)[r.arm] = r;
    }
    return [...paired.values()];
  }
  let view = 'quality', rows = [], groups = [], selected = [], stats = {};
  let ref, category, intervals;
  const slice = arm => rows.filter(r => r.arm === arm);
  const classify = group => outcome(group.push, group[ref]);
  const sameInput = group => group.push.lastHash === group[ref].lastHash;
  const differentSave = group => group.push.fileDigest !== group[ref].fileDigest;

  function opening() {
    const tasks = match(study.rows.filter(r => r.category === 'migration'));
    tasks.sort(({push: a}, {push: b}) =>
      compare(a.model, b.model) || a.seed - b.seed || compare(a.repo, b.repo) || compare(a.id, b.id));
    const counts = { both: 0, win: 0, loss: 0, miss: 0 };
    for (const item of tasks) {
      const type = outcome(item.push, item.no_context);
      counts[type]++;
      const box = node('span', null, type);
      box.title = `${describe(item.push)} · ${item.push.id} · ${outcomes[type]}`;
      el('matrix').append(box);
    }
    for (const [key, label] of [['both', '共同通过'], ['win', '新增'], ['loss', '退化'], ['miss', '共同失败']]) {
      const chip = node('span');
      chip.append(node('i', null, key), node('span', `${label} ${counts[key]}`));
      el('legend').append(chip);
    }
    const [first, gap, second] = study.seconds.map(t => num(t, 2));
    text('sessions', `VS Code ${study.versions.join('、')} 桌面版，20 组相互隔离的跨会话任务，共启动 40 个应用进程。第一会话时长中位数 ${first} 秒，重启间隔中位数 ${gap} 秒，第二会话时长中位数 ${second} 秒。`);
    for (const [key, value] of Object.entries(study.hashes)) {
      el('hashes').append(node('dt', key), node('dd', value, 'digest'));
    }
  }

  function summarize(items) {
    const n = items.length;
    const passed = sum(items, 'passed'), applied = sum(items, 'applied'), tokens = sum(items, 'tokens');
    const migration = items.filter(r => r.category === 'migration');
    return {
      n, passed, applied, tokens, perSuccess: passed ? tokens / passed : null,
      delivered: sum(items, 'delivered'), evidence: sum(items, 'evidence'),
      inspected: sum(items, 'inspected'), calls: sum(items, 'calls'),
      proposals: sum(migration, 'proposalOld'), savedOld: sum(migration, 'usedOldSyntax'),
      migrations: migration.length, oldLeaks: sum(migration, 'delivered'),
      median: median(items.map(r => r.elapsedMs)),
      mean: average(items.map(r => r.elapsedMs))
    };
  }

  function drawTable() {
    const header = node('div', null, 'arm head');
    const labels = views[view].headings;
    for (const label of ['证据获取方式', ...labels]) header.append(node('div', label));
    el('arms').replaceChildren(header);
    for (const [key, name] of Object.entries(names)) {
      const s = stats[key];
      const row = node('div', null, 'arm' + (key === 'push' ? ' active' : key === ref ? ' reference' : ''));
      const title = node('div');
      title.append(node('h3', name), node('code', key));
      const metric = node('div');
      const description = node('div', null, 'bar-label');
      let count, values;
      if (view === 'quality') {
        count = s.passed;
        values = [num(s.tokens), num(s.perSuccess, 1), num(s.median, 1)];
      } else if (view === 'host') {
        count = s.evidence;
        values = [`${s.delivered} / ${s.n}`, `${s.inspected} / ${s.n}`, `${s.calls} 次`];
      } else {
        count = s.applied;
        values = [num(s.n - s.applied), num(s.applied - s.passed),
          s.migrations ? `${s.proposals} / ${s.savedOld}` : '—'];
      }
      description.append(node('b', num(100 * count / s.n, 1) + '%'), node('span', `${count} / ${s.n}`));
      const track = node('div', null, 'track');
      const fill = node('i');
      fill.style.width = (100 * count / s.n) + '%';
      track.append(fill);
      metric.append(node('span', labels[0], 'metric-label'), description, track);
      row.append(title, metric);
      values.forEach((value, i) => {
        const detail = node('div', null, 'value');
        detail.setAttribute('aria-label', labels[i + 1] + ' ' + value);
        detail.append(node('span', labels[i + 1], 'metric-label'), node('span', value));
        row.append(detail);
      });
      el('arms').append(row);
    }
    let note = views[view].note;
    const s = stats.push, d = stats.discretionary, p = stats.product;
    if (view === 'host') {
      const changed = slice('push').filter(r => r.category === 'migration');
      if (changed.length) {
        note += ` 自动交付的 ${changed.length} 次迁移尝试中，补上当前签名 ${sum(changed, 'evidence')} 次，送出旧例 ${s.oldLeaks} 次。`;
      }
    } else if (view === 'quality') {
      note += ` 自由取证组有 ${d.inspected} / ${d.n} 次选择读取。`;
    } else if (s.migrations) {
      note += ` 当前每组含 ${s.migrations} 次迁移尝试。`;
    }
    text('table-note', note);
    text('product', `通过 ${p.passed} / ${p.n} 次，总用量 ${num(p.tokens)} 个 token，耗时中位数 ${num(p.median, 1)} 毫秒。`);
  }

  function drawPair() {
    const a = stats.push, b = stats[ref];
    const counts = {win: 0, loss: 0, miss: 0, both: 0};
    const byRepo = new Map();
    for (const g of groups) {
      counts[classify(g)]++;
      const name = g.push.repo;
      if (!byRepo.has(name)) byRepo.set(name, []);
      byRepo.get(name).push(Number(g.push.passed) - Number(g[ref].passed));
    }
    const delta = (counts.win - counts.loss) / a.n;
    const equal = average([...byRepo.values()].map(average));
    const affected = new Set(groups.filter(g => g.push.passed !== g[ref].passed).map(g => g.push.repo));
    const ratio = a.perSuccess != null && b.perSuccess ? a.perSuccess / b.perSuccess : null;
    const ci = intervals?.[ref];
    const guide = {
      no_context: category === 'migration' ?
        '同样拦下旧例，只改变是否让模型看到当前签名。' :
        '参照组不向模型交付证据。旧例可用时，自动交付组也会给出旧例。',
      discretionary: '参照组可以先取证再写调用，或直接写。选择取证时的两轮用量都已计入。',
      forced: '两组都能拿到证据。参照组由程序每次读取，自动交付组等待编辑器事件。'
    };
    text('contrast-guide', guide[ref]);
    text('paired-size', `${a.n} 对结果　·　自动交付 对 ${names[ref]}`);
    el('effects').replaceChildren();
    function effect(label, v, interval) {
      const block = node('div', label, 'effect');
      const point = node('b', signed(v * 100, 1), tone(v));
      point.append(node('span', '个百分点'));
      const range = interval ? `95% 区间 [${interval.map(n => signed(n * 100, 2)).join(', ')}]` : '未提供区间';
      block.append(point, node('small', range));
      el('effects').append(block);
    }
    effect('通过率差 · 尝试等权', delta, ci?.rawPassDelta);
    effect('通过率差 · 仓库等权', equal, ci?.passDelta);
    el('paired-bar').replaceChildren();
    el('paired-label').replaceChildren();
    for (const [key, name] of [['win', '新增通过'], ['both', '共同通过'], ['miss', '共同失败'], ['loss', '退化']]) {
      const amount = counts[key];
      const strip = node('i');
      strip.style.width = 100 * amount / groups.length + '%';
      el('paired-bar').append(strip);
      const item = node('span', name);
      item.append(node('b', amount, key === 'win' ? 'positive' : key === 'loss' ? 'negative' : ''));
      el('paired-label').append(item);
    }
    text('cluster-note', `${byRepo.size} 个仓库中，${affected.size} 个出现通过与失败的转换。每个仓库可能对应多个结果。`);
    el('costs').replaceChildren();
    function metric(label, value, key, fmt) {
      const line = node('div', null, 'stratum');
      const bounds = ci?.[key];
      const range = bounds ? `[${bounds.map(fmt).join(', ')}]` : '—';
      line.append(node('div', label), node('b', fmt(value)), node('span', range));
      el('costs').append(line);
    }
    metric('总 token 差', a.tokens - b.tokens, 'totalTokenDelta', n => signed(n));
    metric('成功成本比', ratio, 'costRatio', n => num(n, 3));
    metric('均值差 (ms)', a.mean - b.mean, 'elapsedDeltaMs', n => signed(n, 1));
    const costExplanation = ratio == null ? '至少一组的每次成功用量无法比较，因此不显示比值。' :
      `每次成功的 token 用量从 ${num(b.perSuccess, 1)} 到 ${num(a.perSuccess, 1)}，比值低于 1 表示自动交付用量更少。`;
    text('cost-note', costExplanation + `平均耗时从 ${num(b.mean, 1)} 到 ${num(a.mean, 1)} 毫秒。`);
    const matched = groups.filter(sameInput);
    const different = matched.filter(differentSave);
    const changed = matched.filter(g => g.push.passed !== g[ref].passed).length;
    text('match-note', matched.length ?
      `最终请求哈希一致的有 ${matched.length} / ${a.n} 对，其中 ${different.length} 对保存内容不同，${changed} 对通过结果不同。同一模型、种子和输入下，生成仍可能波动。` :
      `这 ${a.n} 对任务没有最终请求哈希相同的记录。可选择固定取证，核查相同输入下的波动。`);
    const explanation = ci ?
      '按仓库配对重采样 10,000 次，区间只作描述。任一重采样分母为零时不显示该比值的区间。' :
      '原分析仅为全部任务、迁移题和旧例仍可用的合并组提供区间，当前细分只显示点估计。';
    text('interval-note', `差值为自动交付减参照，成功成本比为自动交付除以参照。${explanation}`);
  }

  function snippet(r, prefix = '') {
    const box = node('article', null, 'snippet');
    const top = node('div', null, 'row');
    const status = r.passed ? '通过' : reasons[r.reason] || (r.applied ? '写后失败' : '未写入');
    top.append(node('h3', prefix + (names[r.arm] || '产品流程 · 仅描述')),
      node('span', status, r.passed ? 'badge' : 'badge bad'));
    const code = node('pre');
    code.append(node('code', r.adapter));
    const evidence = r.delivered ? '收到旧例' + (r.evidence ? '和签名' : '') : r.evidence ?
      '收到当前签名' : r.arm === 'no_context' && r.category === 'migration' ? '只获知阻断' : '未获得证据';
    const detail = `第 ${r.pair} 组 · ${evidence} · ${r.calls} 轮 · ${r.applied ? '已写入' : '未写入'}`;
    const cost = `输入 ${r.inputTokens} + 输出 ${r.outputTokens} token · 全程 ${num(r.elapsedMs, 1)} ms`;
    const hashes = node('details');
    hashes.append(node('summary', '核对请求与磁盘 SHA-256'),
      node('p', '最终请求　' + r.lastHash, 'digest'), node('p', '保存文件　' + r.fileDigest, 'digest'));
    box.append(top, code, node('p', detail, 'meta'), node('p', cost, 'meta'));
    if (r.category === 'migration' && (r.proposalOld || r.usedOldSyntax)) {
      box.append(node('p', r.usedOldSyntax ? '保存内容与旧语法重合' : '提议与旧语法重合，未写入旧语法', 'meta negative'));
    }
    box.append(hashes);
    return box;
  }

  function showCase() {
    const i = el('case').selectedIndex;
    const current = selected[i];
    el('prev').disabled = !current || i === 0;
    el('next').disabled = !current || i === selected.length - 1;
    el('other').hidden = !current;
    text('position', current ? `${i + 1} / ${selected.length}` : '0 / 0');
    for (const target of ['files', 'extra-files', 'product-file']) el(target).replaceChildren();
    if (!current) {
      text('case-head', '当前条件下没有这种结果。切换配对结果或重置筛选即可查看其他记录。');
      return;
    }
    const r = current.push;
    const matchLabel = sameInput(current) ? '最终请求相同' : '最终请求不同';
    const diskLabel = differentSave(current) ? '保存内容不同' : '保存内容相同';
    el('case-head').replaceChildren(node('h3', describe(r)),
      node('p', `${categories[r.category]} · ${r.id} · ${outcomes[classify(current)]} · ${matchLabel} · ${diskLabel}`, 'sub'));
    el('files').append(snippet(current[ref], '参照 · '), snippet(r));
    for (const key of Object.keys(names)) {
      if (key !== ref && key !== 'push') el('extra-files').append(snippet(current[key]));
    }
    el('product-file').append(snippet(current.product));
  }

  function listCases() {
    const mode = el('outcome').value;
    const order = Object.keys(outcomes);
    selected = groups.filter(g => mode === 'all' || classify(g) === mode ||
      (mode === 'varied' && sameInput(g) && differentSave(g)));
    selected.sort((a, b) => order.indexOf(classify(a)) - order.indexOf(classify(b)) ||
      compare(describe(a.push), describe(b.push)) || compare(a.push.id, b.push.id));
    const list = el('case');
    list.replaceChildren();
    list.disabled = selected.length === 0;
    if (list.disabled) list.append(node('option', '当前无匹配结果'));
    for (const group of selected) {
      const r = group.push;
      const item = node('option', `${describe(r)} · ${r.id} · ${outcomes[classify(group)]}`);
      item.value = [r.id, r.model, r.seed].join('|');
      list.append(item);
    }
    list.selectedIndex = 0;
    showCase();
  }

  function update() {
    const model = el('model').value, seed = el('seed').value;
    ref = el('contrast').value;
    category = el('category').value;
    const byTask = r => category === 'all' ||
      (category === 'reusable' ? r.category !== 'migration' : r.category === category);
    intervals = model || seed ? null : study.intervals[category];
    rows = study.rows.filter(r => byTask(r) && (!model || r.model === model) && (!seed || String(r.seed) === seed));
    groups = match(rows);
    names.no_context = category === 'migration' ? '仅阻断' : '不给证据';
    text('withheld', names.no_context);
    for (const name of [...Object.keys(names), 'product']) stats[name] = summarize(slice(name));
    text('scope', `${distinct(rows, 'repo')} 个仓库　/　${distinct(rows, 'id')} 道题　/　每组 ${groups.length} 次`);
    text('case-note', '参照组为' + names[ref] + '，可在上方切换');
    drawTable();
    drawPair();
    listCases();
  }

  for (const field of ['model', 'category', 'seed', 'contrast']) el(field).addEventListener('change', update);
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
    for (const field of ['model', 'category', 'seed', 'contrast', 'outcome']) el(field).selectedIndex = 0;
    update();
  });
  for (const [id, amount] of [['prev', -1], ['next', 1]]) {
    el(id).addEventListener('click', () => {
      if (el(id).disabled) return;
      el('case').selectedIndex += amount;
      showCase();
    });
  }
  opening();
  update();
  el('viewer').hidden = false;
})();

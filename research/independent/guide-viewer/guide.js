"use strict";
(() => {
  const el = id => document.getElementById(id);
  const data = JSON.parse(el("data").content.textContent);
  el("data").remove();
  const names = {
    file:"整文件", symbol:"单符号", builtin:"内置建议", compiler:"全量编译器建议",
    reference:"离线预知 H", directed:"给定 H 的定向向导"
  };
  const layers = {
    shape:{main:"主分析 · 直接调用", caller:"调用方自身", neighbor:"独立邻项"},
    facts:{main:"主分析 · 保留调用边", unchangedCaller:"调用方原文不变", byEdge:"按调用边去重",
      includingDeletion:"纳入删除和断边", neighbor:"独立邻项", member:"成员访问", call:"裸名称调用",
      guard:"比较与分支", return:"直接返回常量", behavior:"同边纯表达式行为"}
  };
  const questions = {
    shape:"调用方是否仍然直接调用 H，且 H 的声明形状保持不变？",
    facts:"同一条调用仍存在时，H 里某个成员访问等代码片段的出现次数变了吗？",
    caller:"单独复核旧调用方自身的声明形状，不要求绑定被调函数。",
    neighbor:"只看独立邻项，检查扩大绑定范围是否增加无关复核。",
    unchangedCaller:"限于调用方文本完全相同的旧断言。失效可能来自给定的被调函数。",
    byEdge:"同一调用边只计一次。该边上任一断言翻转，即计为已翻转。",
    includingDeletion:"将路径、调用方、被调函数或调用关系消失纳入复合断言翻转。",
    member:"指定成员访问在被调函数自有代码块中的出现次数是否保持？",
    call:"被调函数中指定的裸名称调用出现次数是否保持？",
    guard:"被调函数中指定的字面量比较或分支出现次数是否保持？",
    return:"被调函数中直接返回指定字面值的次数是否保持？",
    behavior:"没有保留同一条调用边且新旧均可复算的输入输出。行为效果不可估计。"
  };
  const definitions = {
    file:"整文件变化就复核。这里的监控单位是整份文件。",
    symbol:"只绑定调用方。未监控到被调函数的变化时，依赖它的旧断言仍可能被放行。",
    builtin:"在调用方之外接受全部产品内置建议。弃权时只保留调用方。",
    compiler:"在调用方之外接受编译器的全部建议，可能加入目标以外的来源。",
    reference:"题目预先提供目标函数 H，直接附加该来源。没有真人参与选源。",
    directed:"题目先给出 H。向导只验证该直接依赖，确认后才附加。这里没有测量系统自己找对目标的概率。"
  };
  const NA = "N/A";
  const number = (v, places = 0) => Number.isFinite(v) ?
    v.toLocaleString("zh-CN",{minimumFractionDigits:places,maximumFractionDigits:places}) : NA;
  const pct = value => value == null ? NA : number(100 * value, 2) + "%";
  const pp = value => value == null ? NA : number(value, 2) + " 个百分点";
  const ratio = (x,n) => n ? number(x) + " / " + number(n) : NA;
  const interval = (ci, fmt) => ci?.range ? "[" + ci.range.map(fmt).join(", ") + "]" : NA;
  const put = (id, value) => {el(id).textContent = value;};
  function tag(type, text, cls) {
    const n = document.createElement(type);
    if (text != null) n.textContent = text;
    if (cls) n.className = cls;
    return n;
  }
  function options(id, entries, selected) {
    const choices = Object.entries(entries).map(([k,v]) => new Option(v, k));
    el(id).replaceChildren(...choices);
    el(id).value = selected;
  }
  function bar(m, arm, key) {
    const cell = tag("div");
    const x = m.arms[arm].errors;
    const label = tag("div", null, "progress-label");
    label.append(tag("b", ratio(x,m.n)), tag("small", m.n ? pct(x / m.n) : NA));
    cell.append(tag("span", key === "stale" ? "误放 / 已翻转" : "复核 / 仍真", "mini"), label);
    if (m.n) {
      const rail = tag("div", null, "track " + key);
      const bar = tag("i");
      bar.style.width = 100 * x / m.n + "%";
      rail.append(bar);
      cell.append(rail);
    }
    return cell;
  }
  function scores(group, selected) {
    const h = tag("div", null, "arm head");
    for (const title of ["策略 · 可选择","过时放行 / 已翻转","额外复核 / 仍真","相对整文件减少复核"]) {
      h.append(tag("div", title));
    }
    el("scores").replaceChildren(h);
    for (const [arm, extra] of Object.entries(group.extra.arms)) {
      const row = tag("div", null, arm === selected ? "arm active" : "arm");
      const button = tag("button", names[arm]);
      button.append(tag("small", arm));
      button.type = "button";
      button.setAttribute("aria-pressed", String(arm === selected));
      button.setAttribute("aria-label", "查看" + names[arm]);
      button.onclick = () => {
        el("arm").value = arm;
        refresh();
        el("scores").querySelector('[aria-pressed="true"]').focus({preventScroll:true});
      };
      const label = tag("div", null, "lastCell");
      label.append(tag("span", "相对整文件减少复核", "mini"),
        tag("span", group.n && arm === "file" ? "基准" : pct(extra.relative)));
      if (extra.relCI?.range && arm !== "file") label.append(tag("small", interval(extra.relCI, pct)));
      row.append(button, bar(group.stale, arm, "stale"), bar(group.extra, arm, "extra"), label);
      el("scores").append(row);
    }
  }
  function estimate(parent, title, val, ci, fmt) {
    const row = tag("div", null, "pair");
    const value = tag("b", fmt(val));
    value.append(tag("small", interval(ci,fmt)));
    row.append(tag("span", title), value);
    parent.append(row);
  }
  function change(delta, kind) {
    if (!delta) return kind + "次数相同";
    return (delta > 0 ? "少" : "多") + kind + " " + number(Math.abs(delta)) + " 次";
  }
  function contrast(arm, m, stale) {
    const metric = tag("div", null, "metric");
    const ref = stale ? "symbol" : "file";
    const noun = stale ? "误放" : "复核";
    const baseline = m.arms[ref].errors;
    const r = m.arms[arm], delta = baseline - r.errors;
    const head = tag("h3", stale ? "过时放行" : "额外复核");
    head.append(tag("small", "参照 · " + names[ref]));
    const label = !m.n ? NA : arm === ref ? "当前为参照组" : change(delta, noun);
    metric.append(head, tag("div", label, "net " + (delta > 0 ? "good" : delta < 0 ? "bad" : "")),
      tag("p", "参照 " + ratio(baseline,m.n) + "　所选策略 " + ratio(r.errors,m.n), "small"));
    estimate(metric, "绝对下降", r.absolute, r.absCI, pp);
    estimate(metric, "相对降幅", r.relative, r.relCI, pct);
    const note = !m.n ? "没有可比较的错误机会。" : !baseline ? "参照组错误为零，相对降幅的分母为零。" :
      r.relCI ? "相对降幅区间采用 " + number(r.relCI.valid) + " / 10,000 次有效抽样。" :
      "该对照未单列区间，仅用汇总计数计算差值。";
    metric.append(tag("p", note, "small"));
    return metric;
  }
  function tradeoff(group, arm, layer) {
    if (!group.n) return "旧版可解释的样本中，没有一条能够按相同调用边比较新旧输出。";
    if (arm === "symbol") return "本层以单符号为误放参照。额外复核的参照始终为整文件。";
    const caught = group.stale.arms.symbol.errors - group.stale.arms[arm].errors;
    const extra = group.extra.arms[arm].errors - group.extra.arms.symbol.errors;
    let text = "与单符号相比，" + change(caught, "误放") + "，" + change(-extra, "复核") + "。";
    if (caught > 0 && extra > 0) {
      text += "按本层计数，每少误放 1 条，平均多复核 " + number(extra/caught,1) + " 条。";
    }
    if (arm === "directed" && layer === "main") {
      text += "与全量编译器建议相比，定向向导少复核 71 条。";
    }
    return text;
  }
  function support(study, arm) {
    const first = study === "shape";
    const n = data[study].neighbor;
    const owners = first ? " 个仓库" : " 个所有者";
    put("batchNote", (first ? "第一批" : "第二批") + " · 主分析与邻项分开计数");
    el("coverage").replaceChildren(tag("span",first ? "623 / 736" : "1,374 / 2,071"),
      tag("small","　主分析 / 冻结断言"));
    put("excluded", first ?
      "旧版覆盖 37 个仓库，主分析保留 28 个。112 条找不到同路径新版文件，真假未知。另 1 条因旧锚范围有误排除。两类均未计为正确阻断。" :
      "68 个所有者中有 55 个进入主分析。纳入明确删除与断边后可配对 1,989 条。余下 82 条中，76 条真假未知（内容筛查 43 条、行长限制 2 条、许可问题 31 条），另 6 条因同名来源改变类型无法配对。");
    put("selection",first ?
      "旧版 736 条目标边中，内置建议覆盖 5 条，编译器建议覆盖 728 条。覆盖范围与配对后的错误机会分母不同。" :
      "在 744 条已配对的目标边中，内置建议覆盖 1 条。编译器与定向向导均覆盖 729 条，分别提出 1,857 和 729 项来源。未附加目标的定向任务有 15 条。");
    put("neighborTitle", "独立邻项 · " + names[arm]);
    el("neighbor").replaceChildren(tag("span",ratio(n.extra.arms[arm].errors,n.extra.n)),
      tag("small","　额外复核 / 仍真"));
    const delta = n.extra.arms.symbol.errors - n.extra.arms[arm].errors;
    put("neighborNote","从 " + (first ? "283" : "406") + " 条中配对 " + n.n + " 条，覆盖 " +
      n.owners + owners + "。所选策略过时放行 " + ratio(n.stale.arms[arm].errors,n.stale.n) +
      "。与单符号相比，" + change(delta,"复核") + "。");
    put("neighborMeaning", first ?
      "邻项不要求跟踪原主问题的被调方。全量编译器建议比单符号多触发 1 次复核。" :
      "邻项没有指定目标，定向向导回退单符号。全量编译器建议比单符号多触发 2 次复核。这个对照无法证明真人总会选对目标。");
    el("shapeDiagnostic").hidden = !first;
    el("factsDiagnostic").hidden = first;
  }
  let study = "facts";
  function refresh() {
    const layer = el("layer").value, arm = el("arm").value;
    const group = data[study][layer];
    const first = study === "shape", owners = first ? " 个仓库" : " 个所有者";
    const units = layer === "byEdge" ? " 条调用边" : layer === "behavior" ? " 条可比行为记录" : " 条配对断言";
    put("scope", number(group.owners) + owners + "　" + number(group.n) + units);
    put("question", questions[layer === "main" ? study : layer]);
    scores(group,arm);
    put("counts", group.n ? "已翻转 " + number(group.stale.n) + " 条，涉及 " + group.stale.owners + owners +
      "。仍真 " + number(group.extra.n) + " 条，涉及 " + group.extra.owners + owners +
      "。两类" + (first ? "仓库" : "所有者") + "可以重合。括号内为 95% 区间。" :
      "可比分母为零。N/A 表示没有可估计的结果。");
    put("definition", layer === "neighbor" ? "邻项没有指定目标 H，预知来源和定向策略均退回单符号。" :
      layer === "caller" ? "本层仅核对调用方自身。离线已知来源组只绑定调用方。" : definitions[arm]);
    put("focus", names[arm] + "的两类错误");
    put("statUnit", (first ? "按仓库" : "按所有者") + "整组抽样 · 95% 配对区间");
    el("metrics").replaceChildren(contrast(arm, group.stale, true), contrast(arm, group.extra, false));
    put("tradeoff", tradeoff(group, arm, layer));
    put("ciNote","差值按参照减所选策略计算。相对降幅以参照组的错误条数为分母。负值表示错误增加，N/A 表示无法估计或原摘要未提供相应区间。");
    support(study,arm);
  }
  function switchStudy(id) {
    study = id;
    for (const b of document.querySelectorAll("[data-study]")) {
      b.setAttribute("aria-pressed",String(b.dataset.study === study));
    }
    const entries = Object.fromEntries(Object.keys(data[study].main.extra.arms).map(k => [k, names[k]]));
    options("layer", layers[study],"main");
    options("arm", entries,study === "shape" ? "builtin" : "directed");
    refresh();
  }
  const s = data.scenario;
  el("threshold").append(document.createTextNode("在已记录的共同失败情景下，若 " + s.omitted + " 条未配对项中有 " +
      s.limit + " 条翻转，同时被单符号与定向向导误放，相对降幅就会降到 "),
    tag("b", ratio(s.caught,s.total) + " ≈ " + pct(s.caught/s.total)),
    document.createTextNode("，低于 30% 目标。这是事后敏感性分析，没有证据表明这个情景实际发生。"));
  put("leaveOne","逐次移除一个所有者后，定向组相对整文件减少复核的幅度为 " +
    s.loo.directed.map(pct).join(" 至 ") + "，全量编译器为 " + s.loo.compiler.map(pct).join(" 至 ") +
    "。这是后验诊断范围，不能当作置信区间。");
  for (const [k,v] of Object.entries(data.hashes)) el("hashes").append(tag("dt",k),tag("dd",v));
  for (const b of document.querySelectorAll("[data-study]")) b.onclick = () => switchStudy(b.dataset.study);
  el("layer").onchange = refresh;
  el("arm").onchange = refresh;
  switchStudy(study);
})();

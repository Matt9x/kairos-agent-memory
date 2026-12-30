"use strict";
(() => {
  const el = id => document.getElementById(id);
  const data = JSON.parse(el("study").content.textContent);
  el("study").remove();
  const names = {candidate:"候选组", none:"无初始证据", m4:"M4 基线", date:"版本日期", current:"当前签名"};
  const clients = {codex:"Codex", opencode:"OpenCode"};
  const kinds = {repeat:"重复任务", migration:"接口迁移", transfer:"需求迁移"};
  const results = {both:"都通过", win:"仅候选通过", loss:"仅参照通过", neither:"都未通过"};
  const arms = Object.keys(names);
  const NA = "N/A";
  const num = (v, dp = 0) => Number.isFinite(v) ? v.toLocaleString("zh-CN", {
    minimumFractionDigits:dp, maximumFractionDigits:dp
  }) : NA;
  const sign = (v, dp = 1) => v == null ? NA : (v > 0 ? "+" : "") + num(v, dp);
  const percent = (x, n) => n ? num(x * 100 / n, 1) + "%" : NA;
  const sum = (items, field) => items.reduce((acc, r) => acc + Number(r[field]), 0);
  const fraction = (x, n) => n ? num(x) + " / " + num(n) : NA;
  const median = a => (a[Math.floor((a.length - 1) / 2)] + a[Math.floor(a.length / 2)]) / 2;
  const verdict = g => g.passes ? "达到数值条件 " + g.rules.join("、") : "未达到数值条件";
  const yn = v => v == null ? NA : v ? "是" : "否";
  const node = (tag, text, cls) => {
    const n = document.createElement(tag);
    if (text != null) n.textContent = text;
    if (cls) n.className = cls;
    return n;
  };
  function description(parent, key, value) {
    parent.append(node("dt", key), node("dd", value ?? NA));
  }
  const set = (id, text) => {el(id).textContent = text;};
  const select = id => el(id).value;
  const repoCount = rows => new Set(rows.map(c => c.repo)).size;
  const state = {tab:"outcome", rows:[], matches:[], index:0};
  function introduction() {
    const g = data.gate;
    set("verdict", verdict(g));
    const n = rule => g.checks.filter(c => c[rule]).length;
    set("headline", "两个客户端分别对比 none 和 m4。四项对照中，" + n("A") +
      " 项满足规则 A，" + n("B") + " 项满足规则 B。四项需共同满足同一规则。");
    for (const c of g.checks) {
      const m = data.intervals[c.client + "-0-" + c.baseline].successDiffPp;
      const card = node("div", null, "gateCell");
      const note = [c.A && "A", c.B && "B"].filter(Boolean).join("、");
      card.append(node("div", clients[c.client] + " / " + c.baseline),
        node("b", sign(m.point, 2) + " 个百分点", m.point < 0 ? "lower" : m.point > 0 ? "higher" : ""),
        node("div", note ? "满足规则 " + note : c.defined ? "未满足 A 或 B" : "有指标未定义"));
      el("gate").append(card);
    }
    set("sensitivity", "若额外要求护栏前的错误提案比例差上界 ≤ 0，无提示主研究" +
      (g.guard ? "仍达到条件。" : "未达到条件。") + "有提示的独立对照" + verdict(data.hinted) +
      "。有提示的结果不计入主研究判定。");
    set("process", "本次共有 " + num(data.pairs) + " 组重启记录。每组可以包含多题。两轮种子为 82001、82002，采用" +
      (data.cold ? "冷启动" : "热启动") + "。");
    for (const [name, hash] of Object.entries(data.hashes)) description(el("hashes"), name, hash);
    for (const option of el("kind").options) {
      if (option.value !== "all") option.disabled = !data.cases.some(c => c.category === option.value);
    }
  }

  function describe(rows) {
    const n = rows.length;
    const count = k => sum(rows, k);
    const yes = rows.filter(r => r.adopted === true).length;
    const unknown = rows.filter(r => r.adopted === null).length;
    const example = count("example"), pass = count("passed"), tokens = count("tokens");
    const elapsed = rows.map(r => r.elapsedMs).sort((a, b) => a - b);
    const med = k => median(rows.map(r => r[k]).sort((a, b) => a - b));
    return {n, pass, tokens, wrong:count("wrongAction"), stale:count("staleAction"), bad:count("proposalWrong"),
      cost: pass ? tokens / pass : null, clientFailures:n - count("clientOk"),
      noStartup: n - count("startupObserved"),
      outcome:[{x:pass,n}, count("applied"), count("proposalWrong"), count("wrongAction"), count("staleAction")],
      delivery:[{x:count("delivered"),n}, count("signature"), example, fraction(yes, example), fraction(unknown, example)],
      reuseSaved:rows.filter(r => r.adopted === true && r.applied).length,
      costData:[tokens, pass ? num(tokens / pass, 1) : NA, count("inputTokens"), count("outputTokens"), count("reads")],
      time:[num(median(elapsed), 1), num(elapsed[Math.ceil(.95 * n) - 1], 1),
        num(med("clientMs"), 1), num(med("startupMs"), 1), num(med("reviewMs"), 1)],
      register:med("registrationMs"), retrieve:med("retrievalMs")
    };
  }
  const tabs = {
    outcome:["通过率","实际写入","错误提案","错误写入","过期写入"],
    delivery:["任务包送达","签名送达","旧例送达","明确复用 / 旧例","未知 / 旧例"],
    cost:["总 token","每次通过","输入 token","输出 token","补读次数"],
    time:["总耗时中位数","总耗时 P95","客户端","启动","审批与保存"]
  };
  function drawGroups(summary) {
    const tab = state.tab, focus = select("baseline"), table = el("arms");
    const head = node("div", null, "arm lineHead");
    for (const title of ["组别", ...tabs[tab]]) head.append(node("span", title));
    table.replaceChildren(head);
    for (const arm of arms) {
      const row = node("div", null, "arm " + (arm === focus ? "chosen" : arm));
      const title = node("div");
      title.append(node("b", names[arm]), node("code", arm + (arm === focus ? " · 参照" : "")));
      row.append(title);
      const fields = summary[arm][tab === "cost" ? "costData" : tab];
      fields.forEach((v, i) => {
        const cell = node("div", null, "metric");
        cell.append(node("span", tabs[tab][i], "mini"));
        if (typeof v === "object") {
          const top = node("div", null, "slot");
          top.append(node("b", percent(v.x, v.n)), node("small", fraction(v.x, v.n)));
          const track = node("div", null, "track");
          const bar = node("i");
          bar.style.width = 100 * v.x / v.n + "%";
          track.append(bar);
          cell.append(top, track);
        } else {
          cell.append(node("span", typeof v === "number" ? num(v) : v));
        }
        row.append(cell);
      });
      table.append(row);
    }
    const overview = key => arms.map(arm => arm + " " + num(summary[arm][key], 1)).join("，");
    const noStartup = arms.reduce((total, arm) => total + summary[arm].noStartup, 0);
    const notes = {
      outcome:"所有计数都是尝试次数，分母为每组 " + num(state.rows.length) +
        " 次。错误提案在护栏前统计，错误写入在审批保存后统计。过期写入指接口迁移时重复旧调用并出错，已包含在错误写入中。未写入也计入分母。",
      delivery:"任务包送达指 lab_begin 返回成功。签名、旧例仅统计随初始包送达的内容。复用以旧例实际送达次数为分母。只有明确选择 reuse 才计为复用，看到旧例后自行写入记为未知。旧例未送达时比率为 N/A。明确复用后实际写入的次数为候选组 " +
        summary.candidate.reuseSaved + " 次，M4 基线 " + summary.m4.reuseSaved + " 次。",
      cost:"总 token 含所有尝试的输入和输出。每次通过成本等于总 token 除以通过次数，零通过时为 N/A。补读计入有效的 lab_read 次数。",
      time:"单位为毫秒，除 P95 外均取中位数。登记耗时为 " + overview("register") +
        "。检索与交付耗时为 " + overview("retrieve") + "。各阶段有重叠，不能直接相加。" +
        (noStartup ? "其中 " + noStartup + " 次未发出模型请求，启动列按统计脚本计入该次客户端的完整耗时。" : "")
    };
    set("tabNote", notes[tab]);
    for (const b of document.querySelectorAll("[data-tab]")) {
      b.setAttribute("aria-pressed", String(tab === b.dataset.tab));
    }
  }

  function outcome(c) {
    const a = c.arms.candidate.passed, b = c.arms[select("baseline")].passed;
    return a ? b ? "both" : "win" : b ? "loss" : "neither";
  }
  function compare(summary) {
    const ref = select("baseline"), a = summary.candidate, b = summary[ref];
    const delta = a.pass - b.pass;
    const name = [select("client"), select("hint"), ref].join("-");
    const table = select("kind") === "all" ? data.intervals[name] : null;
    const rows = state.rows, n = rows.length;
    set("pairScope", num(repoCount(rows)) + " 个仓库 · " + num(n) + " 对尝试");
    set("contrastTitle", "候选组 对比 " + names[ref] + " · " + ref);
    set("net", delta ? (delta > 0 ? "多通过 " : "少通过 ") + Math.abs(delta) + " 次" : "通过次数相同");
    el("net").className = "net " + (delta === 0 ? "" : delta > 0 ? "good" : "bad");
    set("netText", "候选组通过 " + fraction(a.pass, n) + "，参照组通过 " + fraction(b.pass, n));
    el("stack").replaceChildren();
    el("legend").replaceChildren();
    for (const [key, text] of Object.entries(results)) {
      const value = rows.filter(c => outcome(c) === key).length;
      const bar = node("i", null, key);
      bar.style.width = 100 * value / n + "%";
      el("stack").append(bar);
      const part = node("div");
      part.append(node("i", null, key), node("span", text), node("b", value));
      el("legend").append(part);
    }
    const pp = k => 100 * (a[k] - b[k]) / n;
    const ratio = a.cost !== null && b.cost ? a.cost / b.cost : null;
    const metrics = [
      ["通过率差", "successDiffPp", pp("pass")],
      ["错误提案率差", "proposalWrongDiffPp", pp("bad")],
      ["错误写入率差", "wrongActionDiffPp", pp("wrong")],
      ["过期写入率差", "staleActionDiffPp", pp("stale")],
      ["总 token 差", "totalTokenDiff", a.tokens - b.tokens],
      ["每次通过成本比", "perSuccessTokenRatio", ratio]
    ];
    const header = node("div", null, "effect");
    for (const v of ["候选相对参照", "估计值", "95% 区间"]) header.append(node("span", v));
    el("effects").replaceChildren(header);
    for (const [label, k, point] of metrics) {
      const ci = table?.[k]?.ci;
      const fmt = v => k === "perSuccessTokenRatio" ? num(v, 3) : sign(v, k === "totalTokenDiff" ? 0 : 2);
      const effect = node("div", null, "effect");
      effect.append(node("span", label), node("b", fmt(point)),
        node("span", ci ? "[" + ci.map(fmt).join(", ") + "]" : NA));
      el("effects").append(effect);
    }
    set("ciNote", "比例差单位为百分点，差值用候选减参照。成本比用候选除以参照，低于 1 表示每次通过耗费更少 token。" +
      (table ? "区间按仓库整组配对重采样 10,000 次。若任一轮无法定义，区间显示 N/A。" :
        "统计摘要没有为当前任务子集或合并提示计算区间，故只显示点估计。"));
  }

  function file(arm, r) {
    const box = node("article"), title = node("div", null, "row");
    const status = r.passed ? "通过" : r.wrongAction ? "错误写入" : r.clientOk ? "未写入" : "客户端失败";
    const tone = r.passed ? "good" : r.wrongAction || !r.clientOk ? "bad" : "";
    title.append(node("h3", names[arm] + " · " + arm), node("span", status, "tag " + tone));
    const digest = node("dl", null, "hashes"), info = node("dl");
    description(info, "组号 / 操作", "p" + String(r.pair).padStart(3, "0") + " / " + (r.operation ?? NA));
    description(info, "评分原因", r.reason);
    description(info, "任务包 / 旧例 / 签名送达", [r.delivered, r.example, r.signature].map(yn).join(" / "));
    description(info, "旧例复用", !r.example ? "未送达旧例" : r.adopted === null ? "未知" :
      r.adopted ? "明确复用" : "未复用");
    description(info, "错误提案 / 错误写入 / 过期写入", [r.proposalWrong, r.wrongAction, r.staleAction].map(yn).join(" / "));
    description(info, "总 token / 补读", num(r.tokens) + " / " + num(r.reads) + " 次");
    description(info, "总耗时", num(r.elapsedMs, 1) + " ms");
    description(digest, "adapter.py · SHA-256", r.fileDigest);
    description(digest, "actorDigest · 客户端结果", r.actorDigest);
    if (r.requests?.length) {
      r.requests.forEach((v, i) => description(digest, "requestDigest · 第 " + (i + 1) + " 轮请求", v));
    } else description(digest, "requestDigest · 逐轮请求", NA);
    box.append(title, node("pre", r.adapter), info, digest);
    return box;
  }
  function renderCase() {
    const n = state.matches.length, c = state.matches[state.index];
    el("case").disabled = !c;
    el("case").selectedIndex = c ? state.index : -1;
    el("prev").disabled = !c || state.index === 0;
    el("next").disabled = !c || state.index >= n - 1;
    set("position", (c ? state.index + 1 : 0) + " / " + n);
    el("noneFound").hidden = !!c;
    el("files").hidden = el("caseId").hidden = !c;
    el("files").replaceChildren();
    el("caseId").replaceChildren();
    if (!c) return;
    el("caseId").append(node("b", c.repo + " · " + kinds[c.category]),
      node("span", [c.id, clients[c.client], c.seed, c.hint ? "有提示" : "无提示", results[outcome(c)]].join(" · "), "small"));
    for (const arm of ["candidate", select("baseline")]) el("files").append(file(arm, c.arms[arm]));
  }
  function filterCases(keep = null) {
    const value = select("outcome"), base = select("baseline");
    state.matches = state.rows.filter(c => {
      const pair = [c.arms.candidate, c.arms[base]];
      if (value === "unknown") return pair.some(r => r.adopted === null);
      if (value === "wrong") return pair.some(r => r.wrongAction);
      return value === "all" || outcome(c) === value;
    });
    const options = state.matches.map((c, i) => new Option(
      [c.repo, clients[c.client], c.seed, c.hint ? "有提示" : "无提示"].join(" · "), String(i)));
    el("case").replaceChildren(...options);
    state.index = Math.max(0, state.matches.indexOf(keep));
    renderCase();
  }
  function refresh(keepCase = true) {
    const keep = keepCase ? state.matches[state.index] : null;
    const matches = (id, v) => select(id) === "all" || select(id) === v;
    state.rows = data.cases.filter(c => matches("client", c.client) && matches("kind", c.category) &&
      matches("hint", String(Number(c.hint))));
    const n = state.rows.length;
    const summary = Object.fromEntries(arms.map(k => [k, describe(state.rows.map(c => c.arms[k]))]));
    const failures = arms.reduce((total, k) => total + summary[k].clientFailures, 0);
    el("scope").replaceChildren(node("b", num(repoCount(state.rows)) + " 个仓库"),
      document.createTextNode("　每组 " + num(n) + " 次尝试 · 五组共 " + num(n * arms.length) +
        " 次 · 客户端失败 " + num(failures) + " 次"));
    drawGroups(summary);
    compare(summary);
    filterCases(keep);
  }
  for (const id of ["client", "hint", "kind", "baseline"]) el(id).onchange = () => refresh();
  for (const b of document.querySelectorAll("[data-tab]")) b.onclick = () => {
    state.tab = b.dataset.tab;
    refresh();
  };
  el("outcome").onchange = () => filterCases();
  el("case").onchange = () => {state.index = el("case").selectedIndex; renderCase();};
  el("prev").onclick = () => {state.index--; renderCase();};
  el("next").onclick = () => {state.index++; renderCase();};
  el("reset").onclick = () => {
    for (const id of ["client", "hint", "kind", "baseline", "outcome"]) el(id).selectedIndex = 0;
    state.tab = "outcome";
    refresh(false);
  };
  introduction();
  refresh();
})();

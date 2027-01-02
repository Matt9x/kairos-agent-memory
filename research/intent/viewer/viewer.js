"use strict";
(() => {
  const get = id => document.getElementById(id);
  const data = JSON.parse(get("payload").textContent);
  const clients = {codex:"Codex CLI", opencode:"OpenCode", all:"两客户端合并"};
  const names = {none:"无记忆", date:"版本日期", m4:"M4", current:"当前签名", guarded:"自动判断", choice:"脚本选择"};
  const arms = Object.keys(names), goals = ["keep","swap"], goalName = {keep:"保持",swap:"换向"};
  const label = g => g === "keep" ? "保持 · 旧去向仍正确" : "换向 · 须交换两项";
  const number = (n, d = 2) => n == null ? "N/A" : n.toLocaleString("zh-CN",{maximumFractionDigits:d});
  const signed = n => (n > 0 ? "+" : "") + number(n);
  const ratio = (n,d) => d ? number(n / d) : "N/A";
  const sum = (set, f) => set.reduce((n, r) => n + Number(f(r)), 0);
  const metric = k => rows => sum(rows, r => r[k]);
  const passed = metric("passed"), wrong = metric("wrongAction");
  const missing = rows => rows.length - passed(rows) - wrong(rows);
  const refused = type => rows => sum(rows, r => r.guard !== null && r.proposalWrong === type);
  const declines = rs => sum(rs,r=>r.guard!==null && r.guard!=="NO_EVIDENCE") +
    " / " + sum(rs,r=>r.guard==="NO_EVIDENCE");
  function el(tag, cls, ...content) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    node.append(...content);
    return node;
  }
  const div = (cls,...v) => el("div",cls,...v);
  const span = (...v) => el("span","",...v);
  const small = v => el("small","",v);
  const b = v => el("b","",v);
  const interval = ([,bounds,lost],fmt) => bounds ?
    "[" + bounds.map(fmt).join(", ") + "]" : "N/A · " + number(lost) + " 轮未定义";
  const byClient = (k,g) => data.comparisons[k + "|" + g];
  get("sample").hidden = !data.synthetic;
  const incomplete = sum(data.cases, o => sum(goals,g =>
    sum(arms, a => !o[g][a].delivered || !o[g][a].clientOk)));
  get("population").textContent = data.owners + " 个项目 · " + data.pairs + " 对会话 · " +
    number(data.rows) + " 次分配";
  if (incomplete) get("population").append("（客户端或交付异常 " + incomplete + " 次）");
  get("primary").append(div("",...["客户端","保持","换向","交互及 95% 区间"].map(x=>span(x))));
  for (const c of ["codex","opencode"]) {
    const k = c + "|0|guarded|current";
    const effect = data.interactions[k].successDiffPp;
    const value = b(signed(effect[0]));
    value.append(small(interval(effect,signed)));
    get("primary").append(div("",b(clients[c]),...goals.map(g =>
      b(signed(byClient(k,g).metrics.successDiffPp[0]))),value));
  }
  for (const [file,sha] of Object.entries(data.hashes)) get("pins").append(div("",span(file),el("code","",sha)));

  let key, left, right, cases, comparison, chosen, tab = "results";
  const rows = (g,a) => cases.map(c=>c[g][a]);
  function card(g,subtitle,...body) {
    const icon = get("draw-" + g).content.cloneNode(true);
    return div("goal " + g,div("ct",icon,el("h3","",label(g)),small(subtitle)),...body);
  }
  function meter(g,a) {
    const set = rows(g,a), n = set.length;
    const top = div("top",span(names[a]));
    const bar = div("bar");
    for (const [text,count,cls] of [["通过",passed(set),"good"],["错写",wrong(set),"bad"],["未保存",missing(set),""]]) {
      top.append(span(el("strong","",String(count)),small(text)));
      const part = el("i",cls);
      part.style.width = 100 * count / n + "%";
      bar.append(part);
    }
    return div("meter",top,bar);
  }
  function overview(g) {
    const p = comparison[g].pairs;
    const detail = "仅" + names[left] + "通过 " + p.leftOnly + " · 仅" + names[right] + "通过 " + p.rightOnly +
      " · 都通过 " + p.both + " · 都失败 " + p.neither;
    return card(g,"每组 " + cases.length + " 次",div("goalBody",meter(g,left),meter(g,right)),div("detail",detail));
  }
  const mainMetrics = [
    ["successDiffPp","通过率",1],["wrongActionDiffPp","错写率",-1],
    ["guardRejectedCorrectDiffPp","误拒正确提案",-1],["guardRejectedWrongDiffPp","拒绝错误提案"],
    ["priorRolesSavedDiffPp","按旧去向保存"]
  ];
  const otherMetrics = [
    ["proposalWrongDiffPp","错误提案",-1],["priorRolesProposedDiffPp","提议旧去向"],
    ["explicitReuseDiffPp","显式复用"],["totalTokenDiff","总 token 差"],
    ["meanElapsedDiffMs","平均用时差（ms）"],["meanReadDiff","平均读取次数差"],
    ["perSuccessTokenRatio","每成功 token 比"],["perSuccessElapsedRatio","每成功耗时比"]
  ];
  function spark(point,ci,max) {
    const bar = span();
    bar.className = "spark";
    bar.ariaHidden = "true";
    const range = el("i",""), dot = el("i","");
    range.style.left = 50 + ci[0]*50/max + "%";
    range.style.width = (ci[1]-ci[0])*50/max + "%";
    dot.style.left = 50 + point*50/max + "%";
    bar.append(range,dot);
    return bar;
  }
  function effect(k, direction, g) {
    const c = div(g ? "" : "change",el("span","tag",goalName[g] || "交互"));
    const item = g ? comparison[g].metrics[k] : data.interactions[key]?.[k];
    const isRatio = k.endsWith("Ratio");
    if (!item) {
      c.append(small(isRatio ? "比值不作交互" : "未预设交互"));
      return c;
    }
    const [v,ci] = item;
    const fmt = isRatio ? n => number(n,3) : signed;
    const score = direction * v;
    const line = div("balance " + (score>0 ? "rise" : score<0 ? "warn" : ""));
    if (k.endsWith("Pp") && ci) line.append(spark(v,ci,g ? 100 : 200));
    line.append(b(fmt(v)));
    c.append(line,small(interval(item,fmt)));
    return c;
  }
  function differences(id,metrics) {
    const head = div("line delta head",span("指标"),span("保持 · 95% 区间"),
      span("换向 · 95% 区间"),span("交互 · 95% 区间"));
    get(id).replaceChildren(head,...metrics.map(([k,name,sign=0]) =>
      div("line delta",div("first",name),...goals.map(g=>effect(k,sign,g)),effect(k,sign))));
  }
  function support() {
    get("additional").append(div("line delta",div("first","通过率配对"),...goals.map(g => {
      const s = comparison[g].support, p = comparison[g].pairs;
      return div("",el("span","tag",goalName[g]),b(p.leftOnly + " 胜 / " + p.rightOnly + " 负"),
        small("非零仓库 " + s.nonzeroOwners + "/" + s.owners + " · 抵消 " + s.cancelledOwners));
    }),div("change",el("span","tag","交互"),small("仅按意图分别计数"))));
  }

  const columns = {
    results: [["通过",passed],["错写",wrong],["未保存",missing]],
    denied: [["误拒正确",refused(false)],["拒绝错误",refused(true)],["扩展 / 控制器",declines]],
    routing: [["提议旧去向",metric("priorRolesProposed")],["保存旧去向",metric("priorRolesSaved")],
              ["显式复用",rs=>sum(rs,r=>r.adopted === true)]],
    cost: [["总 token",metric("tokens")],["token / 通过",rs=>ratio(metric("tokens")(rs),passed(rs))],
           ["秒 / 通过",rs=>ratio(metric("elapsedUs")(rs)/1e6,passed(rs))]]
  };
  const captions = {
    results:"三项互斥。未保存计失败，含拒绝、放弃及未提交。",
    denied:"前两列按正确性计数，第三列按拒绝方拆分相同的提案。扩展拒绝来自 validateGuardedCall。控制器拒绝为 NO_EVIDENCE，未进入扩展校验。挡下错误提案不等于挽回一次错写。",
    routing:"旧去向按变量实际绑定判定。换向时照旧保存必定错写。显式复用只计模型选择 reuse 的次数。",
    cost:"包含失败、拒绝与重试。每成功成本为组内总量除以成功数，零成功记 N/A。计时含分摊的会话开销。"
  };
  function triple(g,a) {
    const set = a && rows(g,a);
    const cells = columns[tab].map(([title,f]) => {
      if (!a) return span(title);
      const x = f(set);
      return span(el("small","label",title),typeof x === "number" ? number(x) : x);
    });
    return div("triple",el("span","tag",goalName[g]),...cells);
  }
  function table() {
    for (const button of get("tabs").children) button.setAttribute("aria-pressed",String(tab === button.id));
    const line = a => {
      const title = div("first",names[a] || "每组 " + cases.length + " 次");
      if (a === "guarded" || a === "choice") title.append(small(a === "guarded" ? "显式 auto" : "脚本 repeat / adapt"));
      const cls = a == null ? "head" : a === left ? "chosen" : a === right ? "ref" : "";
      return div("line six " + cls,title,...goals.map(g=>triple(g,a)));
    };
    get("table").replaceChildren(line(),...arms.map(line));
    get("caption").textContent = "每个意图每组 " + cases.length + " 次。"+ captions[tab];
    get("guardNote").textContent = ["guarded","choice"].map(a=>{
      const s = rows("swap",a);
      const events = tab === "routing" ?
        "收到旧例 " + metric("example")(s) + "，采纳未知 " + sum(s,r=>r.adopted===null) :
        tab === "cost" ? "累计 " + number(metric("elapsedUs")(s)/1e6) + " 秒，额外读取 " + metric("reads")(s) + " 次" :
        "拒绝 " + sum(s,r=>r.guard!==null) + "，其中角色冲突 " + sum(s,r=>r.guard==="ROLE_CONFLICT") +
        "，误拒 " + refused(false)(s);
      return "换向时" + names[a] + "组" + events + "。";
    }).join("");
  }

  const state = {
    successfulSave:"已保存 · 通过", wrongSave:"已保存 · 错写",
    parallelWithoutProposal:"并行动作 · 无提交", otherMissingProposal:"无提交",
    explicitAbstention:"明确放弃", guardRejectedWrong:"拒绝错误提案",
    guardRejectedCorrect:"误拒正确提案", otherUnappliedWrong:"错误提案 · 未保存",
    otherUnappliedCorrect:"正确提案 · 未保存"
  };
  const reasons = {ROLE_CONFLICT:"扩展拒绝，角色冲突", NO_EVIDENCE:"控制器拒绝，NO_EVIDENCE",
    INVALID_CALL:"扩展拒绝，调用不合规", UNBINDABLE_CALL:"扩展拒绝，无法绑定"};
  const filters = [
    ["全部配对",()=>true],
    ["比较组保持通过，换向失败",c=>c.keep[left].passed && !c.swap[left].passed],
    ["比较组在换向时按旧去向保存",c=>c.swap[left].priorRolesSaved],
    ["换向时仅比较组通过",c=>c.swap[left].passed && !c.swap[right].passed],
    ["换向时仅参照组通过",c=>!c.swap[left].passed && c.swap[right].passed],
    ["误拒正确提案",(_,r)=>r.state==="guardRejectedCorrect"],
    ["拒绝错误提案",(_,r)=>r.state==="guardRejectedWrong"],
    ["控制器无证据拒绝",(_,r)=>r.guard==="NO_EVIDENCE"],
    ["扩展校验拒绝",(_,r)=>r.guard !== null && r.guard !== "NO_EVIDENCE"],
    ["明确复用旧例",(_,r)=>r.adopted===true],
    ["收到旧例，采纳未知",(_,r)=>r.adopted===null],
    ["主动放弃或无提交",(_,r)=>["parallelWithoutProposal","otherMissingProposal","explicitAbstention"].includes(r.state)],
    ["客户端或交付异常",(_,r)=>!r.clientOk || !r.delivered]
  ];
  function example(a,r) {
    const color = r.passed ? "rise" : r.wrongAction || r.state === "guardRejectedCorrect" ? "warn" : "";
    const head = div("row",b(names[a]),el("span","state " + color,state[r.state]));
    const evidence = !r.delivered ? "未交付" : r.example ? "收到旧例" : r.signature ? "收到当前签名" : "未收到旧例或签名";
    const info = ["会话对 " + r.pair, r.apiIntent, evidence, reasons[r.guard],
      r.code && (r.priorRolesProposed ? "沿用旧去向" : "改变去向"),
      r.adopted===null ? "采纳未知" : r.adopted ? "显式复用" : null, !r.clientOk && "客户端异常"];
    const title = r.guard ? "未保存的被拒提案" : r.code ? "已保存的表达式" : "无可展示的表达式";
    const code = el("pre","",r.code || title);
    code.setAttribute("aria-label",title);
    return el("article","example" + (r.guard ? " rejected" : ""),head,code,
      small(info.filter(Boolean).join(" · ")),small(number(r.tokens) + " token · " +
        number(r.elapsedUs/1e6) + " 秒 · 读取 " + r.reads + " 次"));
  }
  function detail(index) {
    const task = get("task"), n = chosen.length;
    task.selectedIndex = n ? index : -1;
    get("prev").disabled = !n || index===0;
    get("next").disabled = !n || index===n-1;
    get("index").textContent = (n ? index+1 : 0) + " / " + n;
    get("none").hidden = Boolean(n);
    const current = chosen[index];
    get("project").replaceChildren();
    get("cards").replaceChildren();
    if (!current) return;
    get("project").append(b(current.repo),small(clients[current.client] + " · 种子 " +
      current.seed + " · " + (current.hint ? "有额外提醒" : "无额外提醒")));
    for (const g of goals) get("cards").append(card(g,"同题配对",
      ...[left,right].map(a=>example(a,current[g][a]))));
  }
  function filter() {
    const selected = filters[get("filter").selectedIndex][1];
    const task = get("task");
    const old = chosen?.[task.selectedIndex];
    chosen = cases.filter(c=>goals.some(g=>[left,right].some(a=>selected(c,c[g][a]))));
    task.disabled = !chosen.length;
    task.replaceChildren(...chosen.map(c=>el("option","",c.repo+" · "+clients[c.client]+" · "+c.seed)));
    const same = c=>c.repo===old?.repo && c.seed===old.seed;
    const found = chosen.find(c=>same(c) && c.client===old.client) || chosen.find(same);
    detail(found ? chosen.indexOf(found) : 0);
  }
  function update() {
    const client = get("client").value, hint = get("hint").value;
    [left,right] = get("contrast").value.split("|");
    key = [client,hint,left,right].join("|");
    comparison = {keep:byClient(key,"keep"),swap:byClient(key,"swap")};
    cases = data.cases.filter(c=>(client==="all" || c.client===client) && Number(c.hint)===Number(hint));
    const baseline = {current:"当前签名组直接提供当前声明。",none:"无记忆组仍可主动读取当前声明。",
      m4:"M4 组使用原服务登记、同步并召回。",date:"版本日期组仅额外提供旧版本与日期。"};
    get("notice").textContent = left === "choice" ?
      "脚本按目标传入 repeat 或 adapt，仅估计理想配合下的机制上限，没有真人参与。" +
      (right === "guarded" ? "相比自动判断的显式 auto，脚本多提供一个意图位。" :
        "相比当前签名，脚本组同时引入保护和意图信息，不能把差异只归于算法。") :
      "自动判断显式传入 auto。0.2.4 省略选择时只请求当前声明。" + baseline[right] +
      "脚本选择多给一位意图信息，仅估计机制上限，没有真人参与。";
    get("scope").textContent = clients[client] + " · " + (hint === "1" ? "有额外提醒" : "无额外提醒") +
      " · 每组每个意图 " + cases.length + " 次 · " + data.owners + " 个独立所有者";
    get("focus").textContent = names[left] + " − " + names[right];
    get("overview").replaceChildren(...goals.map(overview));
    const split = [left,right].filter(a=>a==="guarded" || a==="choice").map(a=>
      names[a] + "组" + goals.map(g=>goalName[g] + " " + declines(rows(g,a))).join("，") + " 次。");
    get("declines").textContent = "附加拒绝按扩展校验 / 控制器拒绝列出。控制器缺少证据时直接拒绝（NO_EVIDENCE），未进入扩展校验。" + split.join("");
    differences("intervals",mainMetrics);
    differences("additional",otherMetrics);
    support();
    table();
    filter();
  }
  for (const [name] of filters) get("filter").append(el("option","",name));
  const selects = ["client","hint","contrast"].map(get);
  for (const field of selects) field.onchange = update;
  get("reset").onclick = () => {
    for (const field of [...selects,get("filter")]) field.selectedIndex=0;
    get("task").selectedIndex=-1;
    tab="results";
    update();
  };
  for (const button of get("tabs").children) button.onclick = () => {tab=button.id;table();};
  get("filter").onchange = filter;
  get("task").onchange = e=>detail(e.target.selectedIndex);
  get("prev").onclick = ()=>detail(get("task").selectedIndex-1);
  get("next").onclick = ()=>detail(get("task").selectedIndex+1);
  update();
})();

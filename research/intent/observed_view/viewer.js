"use strict";
(() => {
  const get = id => document.getElementById(id);
  const data = JSON.parse(get("payload").textContent);
  const names = {none:"无记忆", date:"版本日期", m4:"M4", current:"当前签名", guarded:"自动判断", choice:"脚本选择"};
  const clients = {codex:"Codex CLI",opencode:"OpenCode"};
  const titles = {keep:"保持 · 沿用旧去向",swap:"换向 · 交换两项去向"};
  const labels = {ok:"已保存 · 通过",binding_mismatch:"已保存 · 错写",blockedWrong:"扩展拒绝错误提案",
    blockedCorrect:"扩展误拒正确提案",invalid_expression:"表达式未通过通用检查",missing_inputs:"缺少输入",
    unbound:"提案无法绑定",no_action:"并行动作 · 无提交",unknown_usage:"第二轮用量未知 · 无提交"};
  const arms = Object.keys(names), goals = ["keep","swap"];
  const el = (tag,cls,...contents) => {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    node.append(...contents);
    return node;
  };
  const div = (cls,...v)=>el("div",cls,...v);
  const b = v=>el("b","",v), small = v=>el("small","",v);
  const fmt = n=>n.toLocaleString("zh-CN");
  const pad = n=>"P"+String(n).padStart(3,"0");
  const task = c=>c.repo+" · 种子 "+c.seed;
  const prompt = c=>clients[c.client]+" · "+(c.hint?"有额外提醒":"无额外提醒");
  const count = (set,fn)=>set.filter(fn).length;
  const is = k=>r=>r.status===k;
  const pass = is("ok"), wrong = is("binding_mismatch");
  const unsaved = r=>!pass(r) && !wrong(r);
  const common = r=>["invalid_expression","missing_inputs","unbound"].includes(r.status);
  const gap = r=>!r.metered;
  const clientFail = r=>!r.clientOk;
  const items = [], gaps = [];
  for (const c of data.cases) for (const g of goals) for (const a of arms) {
    const r = c[g][a];
    items.push(r);
    if (gap(r)) gaps.push({c,g,a,r});
  }
  gaps.sort((a,b)=>a.r.pair-b.r.pair);
  const passed = count(items,pass), errors = count(items,wrong), missing = count(items,unsaved);
  const failed = count(items,clientFail);
  get("sample").hidden = !data.synthetic;
  get("population").textContent = "16 个项目 · 192 对会话 · "+fmt(items.length)+" 条分配";
  for (const [name,n] of [["保存通过",passed],["保存错写",errors],["未保存",missing]]) {
    get("outcomes").append(el("span","",b(fmt(n)),small(name)));
  }
  for (const n of [passed,errors]) {
    const part = el("i","");
    part.style.width = (100*n/items.length)+"%";
    get("bar").append(part);
  }
  get("distinction").textContent = "任务未通过 "+fmt(errors+missing)+" 条，包括错写和未保存。客户端正常结束 "+
    fmt(items.length-failed)+" 条，未正常结束 "+failed+" 条。后者已计入未保存。";
  for (const g of goals) {
    const group = data.cases.filter(c => !c.hint);
    const panel = div("highlight",el("h3","",titles[g]));
    const counts = [];
    for (const arm of ["guarded","current"]) {
      const set = group.map(c=>c[g][arm]);
      const ok = count(set,pass);
      const fill = el("i",arm==="current"?"control":"");
      fill.style.width = (100*ok/set.length)+"%";
      panel.append(div("hrow",el("span","",arm==="current"?"当前签名":"显式 auto"),
        div("track",fill),b(ok+" / "+set.length)));
      counts.push(count(set,wrong));
    }
    panel.append(small("错写次数 · 自动组 "+counts[0]+"，当前签名组 "+counts[1]));
    get("highlights").append(panel);
  }
  const first = gaps[0];
  get("gapIdentity").textContent = task(first.c)+" · "+prompt(first.c)+" · 换向";
  for (const x of gaps) {
    const [input,output] = x.r.turns[0];
    const button = el("button","jump",b(pad(x.r.pair)+" · "+names[x.a]+" · 查看记录 ↓"),
      small("第 1 轮输入 "+input+"、输出 "+output+" token · 第 2 轮未知"));
    button.onclick=()=>jump(x,true);
    get("jumps").append(button);
  }
  const digests = {...data.hashes,"配置 · 封存":data.lock,"配置 · 扩展包":data.extension};
  for (const [filename,digest] of Object.entries(digests))
    get("hashes").append(div("",el("span","",filename),el("code","",digest)));

  let selected, current, cases, visible, tab="result", arm;
  const counts = {
    result:[["通过",pass],["错写",wrong],["未保存",unsaved],["客户端失败",clientFail]],
    unapplied:[["通用拒绝",common],["拒绝错误",is("blockedWrong")],["误拒正确",is("blockedCorrect")],
      ["并行无提交",is("no_action")],["计量异常",gap]],
    evidence:[["收到旧例",r=>r.example],["收到签名",r=>r.signature],["主动读取",r=>r.reads===1],["照旧保存",r=>r.old]]
  };
  const notes = {
    result:"前三列互斥，共 32 条。客户端失败与任务失败分别计数，客户端失败已包含在未保存中。",
    unapplied:"五类互斥，相加得到未保存数。拒绝错误与误拒正确均指通过通用检查后被扩展挡下的提案。",
    evidence:"各列可重叠。前两列是收到任务时的证据。照旧保存按变量实际去向判定，换向时照旧保存必然错写。",
    usage:"完整与缺量均按分配计数。只有 32 条计量齐全才显示该组的输入、输出和总 token。横线表示未知，不代表 0。"
  };
  function usage(set) {
    const n = count(set,gap);
    if (n) return [set.length-n,n,null,null,null];
    let input=0, output=0;
    for (const r of set) for (const [i,o] of r.turns) {
      input += i;
      output += o;
    }
    return [set.length,0,input,output,input+output];
  }
  const panel = (g,caption,body) => div("panel "+g,
    div("title",el("h3","",titles[g]),small(caption)),body);
  function table(g) {
    const titles = tab==="usage" ? ["完整","缺量","输入","输出","总 token"] : counts[tab].map(([label])=>label);
    const head = el("tr","",...["组别",...titles].map(t=>el("th","",t)));
    const body = el("tbody","");
    for (const a of arms) {
      const rows = cases.map(c=>c[g][a]);
      const lost = count(rows,gap);
      const button = el("button","",names[a]);
      button.setAttribute("aria-pressed",String(arm===a));
      button.onclick=()=>{
        get("arm").value=a;
        update();
        get("review").scrollIntoView();
      };
      const title = el("th","",button);
      title.scope="row";
      if (lost) title.append(el("small","warn","缺量 "+lost));
      const line = el("tr",a===arm?"chosen":"",title);
      line.dataset.arm=a;
      const values = tab==="usage" ? usage(rows) : counts[tab].map(([,fn])=>count(rows,fn));
      for (const value of values) {
        const cell = el("td",value==null?"unknown":"",value==null?"—":String(value));
        if (value==null) cell.setAttribute("aria-label","用量未知");
        line.append(cell);
      }
      body.append(line);
    }
    return panel(g,"每组 "+cases.length+" 条",el("table",tab,el("thead","",head),body));
  }
  function tables() {
    for (const button of get("tabs").children) button.setAttribute("aria-pressed",String(button.id===tab));
    get("tables").classList.toggle("single",visible.length===1);
    get("tables").replaceChildren(...visible.map(table));
    get("metricHelp").textContent = notes[tab]+" 选择组名可查看逐条记录。";
    get("scope").textContent = prompt(cases[0])+" · 每个目标每组 16 个项目 × 2 个种子 · 正在查看"+names[arm]+"组";
  }

  const filters = [
    ["全部分配",()=>true],["缺计量",gap],["保存通过",pass],["保存错写",wrong],["未保存",unsaved],
    ["扩展误拒正确提案",is("blockedCorrect")],["扩展拒绝错误提案",is("blockedWrong")],
    ["通用检查未通过",common],["并行动作无提交",is("no_action")],["换向时照旧保存",(r,g)=>g==="swap" && r.old]
  ];
  function card(c,g) {
    const r = c[g][arm];
    const blocked = r.status.startsWith("blocked");
    const color = pass(r)?" good":wrong(r) || r.status==="blockedCorrect" || gap(r)?" warn":"";
    const header = div("row",el("b","state"+color,labels[r.status]),
      small(r.clientOk?"客户端正常结束":"客户端未正常结束"));
    const evidence = r.example ? "收到旧例，采纳未知" : r.signature ? "收到当前签名" : "初始未交付旧例或签名";
    const context = [names[arm],r.api,evidence,"主动读取 "+r.reads+" 次"].filter(Boolean).join(" · ");
    const info = div("entry",header,small(context));
    if (r.code) {
      const field = blocked?"被拒的提案，未保存":r.old?"已保存，沿用旧去向":"已保存，改变去向";
      info.append(small(field),el("pre",blocked?"blocked":"",r.code));
    } else info.append(div("omitted","未保存，没有可展示的表达式。"));
    if (gap(r)) {
      const [[input,output]] = r.turns;
      info.append(small("第 1 轮已记录输入 "+input+"、输出 "+output+" token。"),
        el("small","gap","第 2 轮用量未知，整条总量未知。"));
    } else {
      const total = r.turns.reduce(([a,b],[i,o])=>[a+i,b+o],[0,0]);
      info.append(small(r.turns.length+" 轮已计量 · 输入 "+fmt(total[0])+" · 输出 "+fmt(total[1])+
        " · 共 "+fmt(total[0]+total[1])+" token"));
    }
    info.append(small("文件 SHA-256 前 12 位 "+r.file));
    return panel(g,"会话对 "+pad(r.pair),info);
  }
  function detail(index) {
    const n = selected.length;
    current = selected[index];
    get("task").selectedIndex=n?index:-1;
    get("index").textContent=(n?index+1:0)+" / "+n;
    get("prev").disabled=!n || index===0;
    get("next").disabled=!n || index===n-1;
    get("empty").hidden=Boolean(n);
    get("identity").replaceChildren();
    get("cards").replaceChildren();
    if (!current) return;
    get("identity").append(b(task(current)),small(names[arm]+" · "+prompt(current)+" · "+current.id));
    get("cards").classList.toggle("single",visible.length===1);
    get("cards").replaceChildren(...visible.map(g=>card(current,g)));
  }
  function filter() {
    const fn = filters[get("filter").selectedIndex][1];
    selected = cases.filter(c=>visible.some(g=>fn(c[g][arm],g)));
    get("task").disabled = !selected.length;
    get("task").replaceChildren(...selected.map(c=>el("option","",task(c))));
    const i = selected.findIndex(c=>c.id===current?.id && c.seed===current.seed);
    detail(i<0?0:i);
  }
  function update() {
    arm = get("arm").value;
    visible = get("goal").value==="both" ? goals : [get("goal").value];
    cases = data.cases.filter(c=>c.client===get("client").value && Number(c.hint)===Number(get("hint").value));
    tables();
    filter();
  }
  function jump(x,scroll) {
    current=x.c;
    get("client").value=current.client;
    get("hint").value=String(Number(current.hint));
    get("arm").value=x.a;
    get("goal").value="both";
    get("filter").selectedIndex=0;
    tab=scroll?"usage":"result";
    update();
    if (scroll) get("review").scrollIntoView();
  }
  for (const a of arms) {
    const option=el("option","",names[a]);
    option.value=a;
    get("arm").append(option);
  }
  for (const [name] of filters) get("filter").append(el("option","",name));
  for (const id of ["arm","client","goal","hint"]) get(id).onchange=update;
  for (const button of get("tabs").children) button.onclick=()=>{tab=button.id;tables();};
  get("filter").onchange=filter;
  get("task").onchange=e=>detail(e.target.selectedIndex);
  get("prev").onclick=()=>detail(get("task").selectedIndex-1);
  get("next").onclick=()=>detail(get("task").selectedIndex+1);
  get("reset").onclick=()=>jump(first,true);
  const initial = data.cases.find(c=>c.client==="codex" && !c.hint && c.repo==="Toblerity/Fiona" && c.seed===97102)
    || data.cases.find(c=>c.client==="codex" && !c.hint);
  jump({c:initial,a:"guarded"},false);
})();

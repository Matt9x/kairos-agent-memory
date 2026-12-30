"use strict";
(() => {
  const $ = id => document.getElementById(id);
  const data = JSON.parse($("payload").textContent);
  const names = {guarded:"保护组", candidate:"原预览", current:"仅当前签名", m4:"M4", date:"版本与日期", none:"无记忆"};
  const versions = {guarded:"0.2.3", candidate:"0.2.2"};
  const labels = {codex:"Codex CLI", opencode:"OpenCode"};
  const classes = {repeat:"重复任务", transfer:"需求变化", migration:"迁移任务"};
  const limits = {
    no_common_primary_rule:"四项主比较未能同时满足同一条数值规则。",
    uninformative_primary_safety:"至少一项主比较中，所有仓库的安全指标净差都为零，无法判断风险变化。",
    primary_owner_omission_sensitive:"逐一移除仓库后，主比较的点值规则或安全差异支持不稳定。",
    stricter_proposal_screen_unsupported:"把错误提案也纳入安全要求后，条件不足。",
    no_joint_supported_rule_across_prompts:"两种提示条件之间没有共同且有仓库差异支持的规则。",
    opposite_intervals_across_prompts:"至少一个必要对照的两种提示区间方向相反。",
    incomplete_client_or_delivery:"存在客户端未完成或未送达任务的分配，保留在分母中。",
    obsolete_editor_example_available:"编辑器曾允许提供已过时的旧例。",
    incomplete_signature_control:"仅当前签名的强对照存在缺失。",
    undefined_interval:"至少一个必要或主动对照有重抽分母为零，部分区间无法估计。",
    adverse_point_against_active_control:"相对原预览或仅当前签名，至少一项成功、错误或成本点值不利。"
  };
  const why = {
    ROLE_CONFLICT:"变量映射与旧例冲突", NO_EVIDENCE:"无可用证据", INVALID_CALL:"保护检查未接受调用",
    UNBINDABLE_CALL:"保护检查发现无法绑定", ok:"通过隐藏检查", binding_mismatch:"实际参数绑定与目标不同",
    missing_inputs:"缺少输入", invalid_expression:"表达式不符合要求", invalid_action:"无效操作",
    empty:"没有调用表达式", not_offered:"无可复用旧例", unbound:"当前声明无法绑定",
    no_action:"未提交提案", abstain:"明确弃权", client_failure:"客户端未完成"
  };
  const states = {
    successfulSave:"成功写入", wrongSave:"错误写入", guardRejectedWrong:"保护拒绝了错误提案",
    guardRejectedCorrect:"保护拒绝了正确提案", otherUnappliedWrong:"其他错误提案未保存",
    otherUnappliedCorrect:"其他正确提案未保存", parallelWithoutProposal:"并行动作被拒，未提交",
    explicitAbstention:"明确弃权", otherMissingProposal:"其他未提交"
  };
  const nf = new Intl.NumberFormat("zh-CN");
  const fmt = n => n == null ? "N/A" : nf.format(n);
  const dec = (n, digits=2) => n == null ? "N/A" : n.toFixed(digits);
  const signed = (n, digits=2) => n == null ? "N/A" :
    (n > 0 ? "+" : n < 0 ? "−" : "") + (digits ? dec(Math.abs(n), digits) : fmt(Math.abs(n)));
  const ratio = (a,b) => b ? a / b : null;
  const pct = (a,b) => b ? dec(100*a/b,1) + "%" : "N/A";
  const secs = n => n == null ? "N/A" : dec(n/1000) + " 秒";
  const sum = (a,k) => a.reduce((n,v) => n + Number(v[k]), 0);
  const count = (a,f) => a.filter(f).length;
  const el = (type, text, cls) => {
    const item = document.createElement(type);
    if (text != null) item.textContent = text;
    if (cls) item.className = cls;
    return item;
  };
  const div = (text,cls) => el("div",text,cls);
  const button = (label, action) => {
    const b = el("button",label,"link");
    b.addEventListener("click", action);
    return b;
  };
  const line = (type, cells) => {
    const row = div(null,"dataLine " + type);
    for (const v of cells) row.append(v instanceof Node ? v : div(v));
    return row;
  };
  const cell = (label, text, cls) => {
    const item = div(null,cls);
    item.append(el("span",label,"gridLabel"),el("span",text));
    return item;
  };
  const roleName = k => names[k] + (versions[k] ? " " + versions[k] : "");
  const rules = a => a.length ? a.join(" / ") : "无";
  const current = () => $("base").value;
  let set = [], selected = [], position = 0, tab = "outcomes";

  function intro() {
    $("sample").hidden = !data.synthetic;
    $("population").textContent = data.owners + " 个独立仓库  /  " + fmt(data.pairs) + " 对会话  /  " + fmt(data.rows) + " 次分配";
    $("verdict").textContent = "默认策略不变。";
    $("headline").textContent = !data.primary.passes ? "主试验未满足共同数值门槛。" :
      data.restrictions.length ? "数值条件满足，仍有验收限制。" : "仅有数值支持，尚未完成验收。";
    const head = div();
    head.append(el("span","客户端"),el("span","对无记忆"),el("span","对 M4"));
    $("official").append(el("h3","主试验 · 无提醒 · 四项必要比较"),head);
    for (const [client,label] of Object.entries(labels)) {
      const row = div();
      row.append(el("strong",label));
      for (const ref of ["none","m4"]) {
        const c = data.primary.checks.find(v => v.client === client && v.baseline === ref);
        const rule = ["A","B"].filter(k => c[k]);
        const status = !c.defined ? "区间未定义" : !c.safetyInformed ? "差异不足" :
          rule.length ? rules(rule) : "未达标";
        row.append(el("b",status,rule.length && c.safetyInformed ? "ok" : ""));
        const detail = div();
        const reasons = [];
        if (!c.defined) reasons.push("部分区间未定义");
        if (!c.safetyInformed) reasons.push("安全差异不足");
        if (!c.noMoreWrongActions) reasons.push("错误写入上界过高");
        if (!c.noMoreStaleActions) reasons.push("过时写入上界过高");
        if (!c.gainAtLeast3Pp) reasons.push("成功率增幅不足 3 个百分点");
        if (!c.noMoreTotalTokens) reasons.push("总 token 未能保证不增");
        if (!c.lossAtMost2Pp) reasons.push("成功率降幅可能超过 2 个百分点");
        if (!c.saveAtLeast15PctPerSuccess) reasons.push("每次成功的 token 降幅未能确认达到 15%");
        detail.append(el("b",label + " 对 " + names[ref] + " · 数值规则 " + rules(rule)),
          div(reasons.length ? reasons.join("，") : "两条规则的数值条件都满足。"));
        $("checks").append(detail);
      }
      $("official").append(row);
    }
    for (const r of data.restrictions) $("limits").append(el("li",limits[r]));
    for (const [k,v] of Object.entries(data.hashes)) $("hashes").append(el("b",k),el("code",v));
  }

  function plot(metric, extent, center, tone) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg","svg");
    svg.setAttribute("viewBox","0 0 180 22");
    svg.setAttribute("class","graph"); svg.setAttribute("aria-hidden","true");
    const draw = (type, attrs) => {
      const part = document.createElementNS(svg.namespaceURI,type);
      for (const [key,value] of Object.entries(attrs)) part.setAttribute(key,String(value));
      svg.append(part);
    };
    const x = v => 90 + (v-center)*83/extent;
    const color = tone === "good" ? "#007156" : tone === "bad" ? "#ad402a" : "#516762";
    draw("line",{x1:4,y1:11,x2:176,y2:11,stroke:"#d7e5de","stroke-width":1.5});
    draw("line",{x1:90,y1:1,x2:90,y2:21,stroke:"#7e978e","stroke-dasharray":"2 2"});
    if (metric.interval95) {
      const [lo,hi] = metric.interval95;
      draw("line",{x1:x(lo),x2:x(hi),y1:11,y2:11,stroke:color,"stroke-width":3.5,"stroke-linecap":"round"});
    }
    if (metric.point != null) draw("circle",{cx:x(metric.point),cy:11,r:4.6,fill:color,stroke:"white","stroke-width":1.2});
    return svg;
  }

  function effects() {
    const ref = current(), cli = $("client").value, hint = $("hint").value;
    const e = data.effects[[cli,hint,ref].join("-")];
    const l = set.map(r=>r.arms.guarded), r = set.map(r=>r.arms[ref]);
    $("compared").textContent = "保护组与" + names[ref] + "的配对差异";
    $("scope").textContent = data.owners + " 个仓库 · 每组 " + set.length + " 次 · " +
      (labels[cli] || "两客户端合并描述");
    const countDefs = [
      ["successDiffPp","成功写入率","passed"],["wrongActionDiffPp","错误写入率","wrongAction"],
      ["staleActionDiffPp","过时写入率","staleAction"],["proposalWrongDiffPp","错误提案率","proposalWrong"]
    ];
    const common = Math.max(1,...countDefs.flatMap(([k]) => [e.metrics[k].point,...(e.metrics[k].interval95||[])].map(Math.abs)));
    const header = (cost) => line("effect head",["指标","保护组",names[ref],cost?"差或比":"差值","点估计与区间","95% 区间"]);
    const metricLine = (k,title,a,b,display,scale=null,center=0) => {
      const m = e.metrics[k];
      const tone = m.point == null || m.point === center ? "" :
        ((m.point>center) === (k==="successDiffPp") ? "good" : "bad");
      const extent = scale || Math.max(.01,...[m.point,...(m.interval95||[])].map(n=>Math.abs(n-center)));
      const interval = m.interval95 ? m.interval95.map(display).join(" 至 ") : "N/A";
      const ci = cell("95% 区间",interval,"range");
      if (!m.interval95) ci.append(el("small",fmt(m.undefinedDraws) + " 轮未定义"));
      return line("effect",[div(title),a,b,div(display(m.point),"value " + tone),plot(m,extent,center,tone),ci]);
    };
    const rate = (a,k,label) => {
      const x = sum(a,k), result = cell(label,pct(x,a.length));
      result.append(el("small",x + " / " + a.length));
      return result;
    };
    $("rates").replaceChildren(header(false));
    for (const [k,title,f] of countDefs) $("rates").append(
      metricLine(k,title,rate(l,f,"保护组"),rate(r,f,names[ref]),v=>signed(v),common));
    const p = e.paired;
    $("pairs").replaceChildren(el("b","同题比较"),
      el("span","仅保护组成功 " + p.passed.leftOnly + " · 仅参照组成功 " + p.passed.rightOnly),
      el("span","仅保护组写错 " + p.wrongAction.leftOnly + " · 仅参照组写错 " + p.wrongAction.rightOnly));
    const per = (a,k) => ratio(sum(a,k),sum(a,"passed"));
    const rounded = n => n == null ? "N/A" : fmt(Math.round(n));
    const multiple = n => n == null ? "N/A" : dec(n,3) + "×";
    const defs = [
      ["totalTokenDiff","总 token",a=>fmt(sum(a,"tokens")),n=>signed(n,0)],
      ["perSuccessTokenRatio","每次成功用量",a=>rounded(per(a,"tokens")),multiple,1],
      ["meanElapsedDiffMs","每题用时",a=>secs(sum(a,"elapsedMs")/a.length),n=>signed(n/1000)+" 秒"],
      ["perSuccessElapsedRatio","每次成功耗时",a=>secs(per(a,"elapsedMs")),multiple,1],
      ["meanReadDiff","每题主动读取",a=>dec(sum(a,"reads")/a.length),n=>signed(n)]
    ];
    $("costEffects").replaceChildren(header(true));
    for (const [k,title,value,display,center] of defs)
      $("costEffects").append(metricLine(k,title,cell("保护组",value(l)),cell(names[ref],value(r)),display,null,center));
    const s=e.support;
    $("support").textContent = "每次成功用量以 token 计。每次成功的两项指标为保护组除以参照组，其他为差值。成本图按行缩放。仓库内合计后，错误写入有 " +
      s.wrongAction.nonzeroOwners + " 个仓库净差不为零，过时写入有 " + s.staleAction.nonzeroOwners +
      " 个，错误提案有 " + s.proposalWrong.nonzeroOwners + " 个。逐一移除一个仓库后，始终满足的点值规则为 " +
      rules(e.stable) + "。删一估计不包含区间。" ;
  }

  function armTable() {
    const columns = {
      outcomes:["组别","成功写入","错误写入","未保存","错误提案","过时写入"],
      evidence:["组别","任务送达","旧例送达","签名送达","明确复用","采纳未知"],
      costs:["组别","总 token","每次成功用量","主动读取","每题用时","每次成功耗时"]
    };
    const head = columns[tab], table = $("timings");
    table.replaceChildren(line("arm head",head));
    for (const b of $("tabs").children) b.setAttribute("aria-pressed",String(b.id===tab));
    for (const arm of Object.keys(names)) {
      const a = set.map(c=>c.arms[arm]), n=a.length, pass=sum(a,"passed"), wrong=sum(a,"wrongAction");
      const name=div();
      if (arm==="guarded") name.append(el("b",names[arm]));
      else name.append(button(names[arm],()=>{ $("base").value=arm; redraw(); }));
      if (versions[arm]) name.append(el("small",versions[arm],"mono"));
      const row = [name];
      const append = values => values.forEach(v=>row.push(cell(head[row.length],v)));
      if (tab==="outcomes") {
        const bar=div(null,"stack");
        for (const x of [pass,wrong]) {
          const part=el("i");
          part.style.width = (100*x/n)+"%";
          bar.append(part);
        }
        const x=cell(head[1],pass+" / "+n+" · "+pct(pass,n),"firstNum");
        x.append(bar); row.push(x);
        append([wrong, n-pass-wrong, sum(a,"proposalWrong"),sum(a,"staleAction")]);
      } else if (tab==="costs") {
        const elapsed=sum(a,"elapsedMs"), tokens=sum(a,"tokens");
        append([fmt(tokens),pass?fmt(Math.round(tokens/pass)):"N/A",sum(a,"reads"),secs(elapsed/n),secs(ratio(elapsed,pass))]);
      } else {
        const offered=sum(a,"example");
        const share=fn=>offered?count(a,fn)+" / "+offered:"N/A";
        append([sum(a,"delivered")+" / "+n,offered,sum(a,"signature"),share(v=>v.adopted===true),share(v=>v.adopted===null)]);
      }
      table.append(line("arm "+(arm==="guarded"?"active":arm===current()?"selected":""),row));
    }
    $("tableNote").textContent = "选择组名可切换参照。每组 "+set.length+" 项。" + ({
      outcomes:"条形图依次为成功、错误与未保存。错误提案包括实际写错和未保存的错误提案。过时写入是复刻旧语法的错误写入子集，不能据此认定采信了记忆。",
      evidence:"旧例和当前签名可能同时送达。复用和采纳未知以收到旧例的次数为分母。手写了相同文本也不能推断复用。",
      costs:"每次成功用量等于总 token 除以成功数，零成功记为 N/A。主动读取只统计请求当前声明或源码的工具动作，耗时含分摊的会话开销。"
    })[tab];
  }

  const byResult = {
    all:["全部配对",()=>true],
    change:["两侧结局不同",(a,b)=>a.state!==b.state],
    gain:["仅保护组成功",(a,b)=>a.passed&&!b.passed],
    loss:["仅参照组成功",(a,b)=>!a.passed&&b.passed],
    savedWrong:["保护组写错",a=>a.wrongAction],
    denied:["保护组拒绝",a=>a.guardDeclined],
    wrong:["拒绝了错误提案",a=>a.guardDeclined&&a.proposalWrong],
    correct:["拒绝了正确提案",a=>a.guardDeclined&&!a.proposalWrong],
    conflict:["变量映射冲突",a=>a.conflict],
    missing:["无可用证据",a=>a.guardDeclined&&a.reason==="NO_EVIDENCE"],
    other:["其他保护拒绝",a=>a.guardDeclined&&!a.conflict&&a.reason!=="NO_EVIDENCE"],
    heldWrong:["其他错误提案未保存",a=>a.state==="otherUnappliedWrong"],
    heldGood:["其他正确提案未保存",a=>a.state==="otherUnappliedCorrect"],
    unsaved:["保护组未保存",a=>!a.applied],
    abstain:["明确弃权",a=>a.state==="explicitAbstention"],
    parallel:["并行动作未提交",a=>a.state==="parallelWithoutProposal"],
    absent:["其他未提交",a=>a.state==="otherMissingProposal"],
    fallback:["登记失败后的补证",a=>a.fallback],
    stale:["任一组过时写入",(a,b)=>a.staleAction||b.staleAction],
    unknown:["任一组采纳未知",(a,b)=>a.adopted===null||b.adopted===null]
  };
  function inspect(k) {
    $("category").value="all"; $("result").value=k; filter();
    $("review").scrollIntoView({block:"start"});
    $("result").focus({preventScroll:true});
  }
  function refusals() {
    const a=set.map(c=>c.arms.guarded), rejected=a.filter(v=>v.guardDeclined);
    const n=rejected.length, wrong=sum(rejected,"proposalWrong");
    $("guardSummary").textContent = "保护拒绝 "+n+" / "+a.length+" 项 · 其中正确提案 "+(n-wrong)+" 项";
    $("rejectTable").replaceChildren(line("rejection head",["拒绝原因","提案错误","提案正确","总计"]));
    for (const [title,k] of [["变量映射冲突","conflict"],["无可用证据","missing"],["其他拒绝","other"],["全部拒绝","denied"]]) {
      const v = rejected.filter(x=>byResult[k][1](x));
      const w = sum(v,"proposalWrong");
      $("rejectTable").append(line("rejection",[button(title,()=>inspect(k)),w,v.length-w,v.length]));
    }
    $("unsaved").textContent = "保护组有 "+(a.length-sum(a,"applied"))+" 项未保存";
    $("reasons").replaceChildren();
    for (const k of ["wrong","correct","heldWrong","heldGood","parallel","abstain","absent"]) {
      const [title,fn] = byResult[k];
      const total=count(a,v=>fn(v));
      if (total) {
        const b=button(title,()=>inspect(k));
        b.append(el("b",total)); $("reasons").append(b);
      }
    }
    const old = set.filter(c=>c.arms.guarded.guardDeclined).map(c=>c.arms[current()]);
    $("fallback").replaceChildren(button("登记失败后的补证",()=>inspect("fallback")),
      "共 "+sum(a,"fallback")+" 次，其中 "+count(a,v=>v.fallback&&v.signature)+" 次将签名送到客户端。另有 "+
      count(a,v=>v.changed&&v.signature)+" 次在旧例失效后送达签名。");
    $("overlap").textContent = n ? "在这 "+n+" 项拒绝中，"+names[current()]+" 同题写错 "+sum(old,"wrongAction")+" 次，成功 "+
      sum(old,"passed")+" 次。两侧的提案可能不同，不能把拒绝数看作避免的错误数。" :
      "当前条件下没有附加保护拒绝。未出现拒绝不能证明安全。";
  }

  function report(arm, item) {
    const v=item.arms[arm], panel=div(null,"panel report");
    const title=div(null,"row");
    title.append(el("h3",roleName(arm)),el("b",states[v.state],v.passed?"good":v.wrongAction?"bad":""));
    const text=v.call || "未保存 · 没有可展示的表达式";
    const call=el("pre",text,v.guardDeclined?"declined":"");
    const description=el("dl");
    const detail=(name,value)=>description.append(el("dt",name),el("dd",value));
    if (v.guardDeclined) detail("拒绝代码",v.reason);
    detail("判读",!v.clientOk?"客户端未完成":(why[v.reason] || (v.state==="parallelWithoutProposal"?"并行动作未提交":"无额外说明")));
    detail("初始证据",!v.delivered?"任务未送达":[v.example?"旧例":"",v.signature?"当前签名":""].filter(Boolean).join(" 与 ")||"无旧例或签名");
    detail("旧例复用",!v.example?"未送达旧例":v.adopted===true?"明确复用":v.adopted===null?"未知":"未复用");
    detail("旧语法",v.staleAction?"复刻过时语法并写错":v.staleProposal?"提案复刻过时语法":v.matchedPrior?"提案匹配旧例":"未匹配旧例");
    detail("主动读取",v.reads+" 次"+(v.sourceRead?" · 含源码片段":""));
    detail("输入 / 输出 token",fmt(v.inputTokens)+" / "+fmt(v.outputTokens));
    detail("分摊后总耗时",secs(v.elapsedMs));
    detail("登记 / 检索 / 复核",[v.registrationMs,v.retrievalMs,v.reviewMs].map(n=>dec(n,1)).join(" / ")+" ms");
    detail("会话对 / 模型轮数",v.pair+" / "+v.rounds);
    panel.append(title,call,description);
    return panel;
  }

  function showCase(i) {
    position=i;
    const item=selected[i];
    $("reports").replaceChildren();
    $("prev").disabled=i<=0;
    $("next").disabled=i>=selected.length-1;
    $("position").textContent=(item?i+1:0)+" / "+selected.length;
    $("empty").hidden=!!item;
    $("name").textContent=item?item.repo+" · "+classes[item.category]+" · "+labels[item.client]+" · "+item.seed:"";
    if (!item) return;
    $("task").selectedIndex=i;
    $("reports").append(report("guarded",item),report(current(),item));
  }

  function filter() {
    const k=$("result").value, cat=$("category").value;
    selected=set.filter(item=>(cat==="all"||cat===item.category)&&byResult[k][1](item.arms.guarded,item.arms[current()]));
    $("task").replaceChildren(...selected.map((v,i)=>new Option(v.repo+" · "+labels[v.client]+" · "+v.seed,String(i))));
    $("task").disabled=!selected.length;
    showCase(0);
  }
  function redraw() {
    const client=$("client").value, hint=$("hint").value==="1";
    set=data.cases.filter(item=>(client==="all"||item.client===client)&&item.hint===hint);
    effects(); armTable(); refusals(); filter();
  }
  function reset() {
    $("client").value="all"; $("hint").value="0"; $("base").value="candidate";
    $("category").value="all"; $("result").value="all"; tab="outcomes";
    redraw();
  }

  for (const [k,[label]] of Object.entries(byResult)) $("result").append(new Option(label,k));
  for (const id of ["client","hint","base"]) $(id).addEventListener("change",redraw);
  for (const id of ["category","result"]) $(id).addEventListener("change",filter);
  for (const b of $("tabs").children) b.addEventListener("click",()=>{tab=b.id;armTable();});
  $("prev").addEventListener("click",()=>{if(position>0)showCase(position-1);});
  $("next").addEventListener("click",()=>{if(position+1<selected.length)showCase(position+1);});
  $("task").addEventListener("change",()=>showCase($("task").selectedIndex));
  $("reset").addEventListener("click",reset);
  intro(); reset();
})();

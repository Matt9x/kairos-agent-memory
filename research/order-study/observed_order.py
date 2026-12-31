"""Post-run audit of an interrupted-cost order diagnostic. Never reconstruct a missing call."""
from __future__ import annotations
import argparse
from collections import Counter,defaultdict
import itertools
from pathlib import Path
import sys

HERE=Path(__file__).resolve().parent
sys.path.insert(0,str(HERE))
import order_verify as v
from order_verify import need, equal
GAPS={(13,49),(15,25),(19,4),(19,13),(20,101)}
PIN="14a4a3a95d9b538ec5198e2c14c41f8271a891f13c86132374379ca00a5d4f77"
ARM={"guarded":"保护组","current":"仅当前签名"}
CLIENT={"both":"合计","codex":"Codex CLI","opencode":"OpenCode"}


def load(folder):
    need(v.digest(v.raw(HERE/"observed-pins.json"))==PIN,"changed_post_run_reference")
    pins=v.read(HERE/"observed-pins.json")
    need(not (folder/"summary.json").exists() and not pins["officialSummary"] and
         pins["decision"]=="hold","unexpected_summary")
    data={}
    for name,expected in pins["inputs"].items():
        content=v.raw(folder/name)
        need(v.digest(content)==expected,"changed_evidence")
        data[Path(name).stem]=[v.parse(x) for x in content.splitlines()] if name.endswith(".jsonl") else v.parse(content)
    return data


def timeout(r,w,t):
    cli=w["client"]
    need(r["client"]=="codex" and r["nativeError"]=="TimeoutError" and r["reason"]=="unknown_usage" and
         not any(r[k] for k in ("delivered","signature","example","clientOk","startupObserved","metered",
                        "applied","read","sourceRead","proposalWrong","guardDeclined","passed","wrongAction")) and
         r["operation"]=="absent" and r["modelRequests"]==1 and r["rounds"]==0 and r["stop"] is None and
         r["cold"] and 1<=r["coldAttempts"]<=3 and r["abstain"],"unconfirmed_timeout")
    need(r["actorDigest"]==w["actorDigest"] and v.is_sha(r["actorDigest"]) and
         t["old"]==w["oldSource"] and t["contract"]["sourceSha256"]==w["currentSource"] and
         w["write"]["id"]==r["id"] and w["write"]["status"]==r["registration"] and
         w["write"]["elapsedMs"]==r["registrationMs"] and w["recall"]=={} and r["m4SyncMs"] is None,
         "failed_trace_identity")
    # No returned model step means an empty observed subtotal. The true charge remains unknown.
    need(w["turns"]==w["events"]==r["toolCalls"]==cli["calls"]==[] and
         cli["exit"]==1 and not cli["completed"] and cli["timeout"] is False and
         r["toolWarnings"]==cli["warnings"] and r["clientMs"]==r["startupMs"]==cli["ms"] and
         all(r[k]==0 for k in ("tokens","inputTokens","outputTokens","wireBytes","modelMs","modelLoadMs","mcpMs","reads")),
         "partial_ledger_mismatch")


def audit(folder):
    data=load(folder)
    plan,catalog,config=v.definition(HERE)
    try:
        v.ledger(data,plan,catalog,config)
    except v.Invalid as issue:
        need(str(issue)=="row_78_unmetered_or_bad_rounds","unexpected_full_ledger_failure")
    else:
        raise v.Invalid("missing_cost_stop")
    sessions=data["sessions"]["sessions"]
    order=[(b["pair"],k) for b in plan for k in b["ids"]]
    need(equal(data["sessions"]["config"],config) and
         equal(data["contracts"],{k:t["contract"] for k,t in catalog.items()}),"catalog")
    need(len(plan)==len(sessions)==64 and len(set(order))==len(order)==384 and
         all(equal([(r["pair"],r["id"]) for r in data[key]],order) for key in ("rows","submissions","wire")),
         "lost_assignment")
    quality=Counter()
    allrows=[];lost=set();receipts=set()
    for block,s in zip(plan,sessions,strict=True):
        need(all(equal(s[k],block[k]) for k in ("pair","arm","hint","seed","client")) and
             s["cases"]==6 and s["editor"]=="Visual Studio Code" and
             s["extension"]==("0.2.3" if block["arm"]=="guarded" else "0.2.2") and
             all(s[k] is True for k in ("distinctApps","distinctExtensionHosts","changedGitCommit",
                                        "exitsObserved","productionReceive")) and
             v.is_sha(s["receipt"]) and s["gapMs"]>0 and s["overheadMs"]>=0,"restart")
        receipts.add(s["receipt"])
        elapsed=registered=0
        for k in block["ids"]:
            i=len(allrows)
            r,w,sub=(data[name][i] for name in ("rows","wire","submissions"))
            r=dict(r)
            t=catalog[k]
            need(all(equal(r[f],block[f]) for f in ("pair","arm","hint","seed","client","clauses","listing","named"))
                 and all(equal(r[f],t[f]) for f in ("id","repo","category","roleChange")) and
                 r["model"]==config["model"] and r["elapsedMs"]>0 and
                 abs(r["elapsedMs"]-r["initialMs"]-r["taskMs"]-s["overheadMs"]/6)<.001,"row_or_clock")
            surface=v.surface(t,block,r)
            if (r["pair"],t["parent"]) in GAPS:
                timeout(r,w,t)
                lost.add((r["pair"],t["parent"]))
            else:
                need(r["metered"] and r["clientOk"] and r["delivered"],"other_loss")
                v.wire_check(r,w,surface,t,quality)
            v.saved_check(r,sub,w,t,quality)
            allrows.append(r)
            elapsed+=r["elapsedMs"]
            registered+=int(r["registration"]=="stored")
        need(abs(elapsed-s["wallMs"])<.01 and registered==s["registrations"],"restart_totals")
    need(len(receipts)==64 and lost==GAPS,"gap_or_restart_count")
    return allrows,quality,sessions


def signature_order(r):
    return "".join("A" if r[k]=="aligned" else "S" for k in ("clauses","listing"))


def tally(rows):
    def total(k):return sum(r[k] for r in rows)
    missing=len(rows)-total("metered")
    return dict(n=len(rows),good=total("passed"),wrong=total("wrongAction"),unsaved=total("abstain"),
                bad=total("proposalWrong"),reads=total("read"),lost=missing,keyword=total("allNamed"),
                positional=sum(r["submittedForm"]=="positional" for r in rows),
                observed=total("tokens"),total=None if missing else total("tokens"))


def paired(rows):
    sets=defaultdict(dict)
    for r in rows:
        ix=tuple(r[k] for k in ("client","arm","seed","id","clauses","listing"))
        need(r["named"] not in sets[ix],"duplicate_condition")
        sets[ix][r["named"]]=r
    def status(t):
        if t["passed"]:return "pass"
        if t["wrongAction"]:return "wrong"
        return "absent"
    need(all(set(s)=={False,True} for s in sets.values()),"missing_condition")
    return Counter((status(x[False]),status(x[True])) for x in sets.values())


def cell(t):
    return f"{t['good']} / {t['wrong']} / {t['unsaved']}"


def fmt(t):
    return "未知" if t["total"] is None else f"{t['total']:,}"


def line(*fields):
    return "| "+" | ".join(map(str,fields))+" |"


def markdown(rows,quality,sessions):
    overall=tally(rows)
    need((overall["good"],overall["wrong"],overall["unsaved"],overall["lost"])==(289,47,48,5),
         "different_census")
    out=["# 六个已见项目的次序与按名传参诊断","",
        "**不把按名传参建议设为默认。** 64 对 VS Code 会话、384 次分配。5 次请求没有计量回执，原统计停在 usage。本表是事后的实物计数，只描述已核实的尝试，不推断总体效果或全批费用。六个项目均已在早期试验中使用，其中两道题特意选择过往误写样本。不可加入新所有者的留出结果。",
        "","## 主要对照","",
        "在两个确有新增输入的项目上，0.2.3 保护组全部 64 次交付了变更后的声明，没有展示失效的旧例。相同项目、种子、客户端和两种次序下，对比不加建议和建议对全部输入按名传参。两种条件各 32 次，都没有缺计量。正确保存从 20 次变为 12 次，误写从 12 次变为 13 次，未保存从 0 次变为 7 次。","",
        "下表每格三数依次为**正确保存 / 误写 / 未保存**。各行分别核对两个客户端，合计行只提供直观分母。‘纯按名’是被识别为全部关键字形式的提案。没有保存的提案无法由文件独立还原。","",
        "| 组别 | 客户端 | 每条件次数 | 无建议 | 有建议 | 纯按名 前 → 后 | 缺计量 前 → 后 |",
        "|---|---|---:|---:|---:|---:|---:|"]
    def select(pool,arm=None,client="both"):
        return [r for r in rows if r["parent"] in pool and (not arm or r["arm"]==arm)
                and client in ("both",r["client"])]
    def two(group):return [tally([r for r in group if r["named"]==mark]) for mark in (False,True)]
    def change(a,b,k):return f"{a[k]} → {b[k]}"
    tasks=v.PANELS["added-input"]
    for arm,c in itertools.product(ARM,CLIENT):
        x,y=two(select(tasks,arm,c))
        out.append(line(ARM[arm],CLIENT[c],x["n"],cell(x),cell(y),change(x,y,"keyword"),change(x,y,"lost")))
    pair=paired(select(tasks,"guarded"))
    need(all(r["signature"] and not r["example"] and r["anchor"]=="changed" and r["metered"]
             for r in select(tasks,"guarded")),"migration_context")
    need(pair==Counter({("pass","pass"):12,("wrong","wrong"):12,
                        ("pass","absent"):7,("pass","wrong"):1}),"unconfirmed_transition")
    out+=["","保护组的配对中，12 对始终正确，12 对始终误写，7 对由正确变为未保存，1 对由正确变为误写。没有原误写转为正确的配对。8 次变化都在第 5 题的 OpenCode 条件。第 101 题加入建议后有 10 份全关键字提案，其中 4 份仍把首尾两个输入传给对方，均发生在句序与列表同时左移时。",
          "","## 按题检查","",
          "前后表示没有建议与有建议，实际执行次序由封存计划平衡。每题每组每条件 16 项，全部保留。0.2.2 直接给当前签名，0.2.3 提供可选保护。版本与交付方式一起变化，不能把差异归因于版本。","",
          "| 编号与仓库 | 组别 | 无建议 | 有建议 | 错提案 | 额外读 | 缺计量 |",
          "|---|---|---:|---:|---:|---:|---:|"]
    for n in (5,101,4,13,25,49):
        for arm in ARM:
            group=select({n},arm)
            x,y=two(group)
            out.append(line(f"{n} · {group[0]['repo']}",ARM[arm],cell(x),cell(y),change(x,y,"bad"),
                            change(x,y,"reads"),change(x,y,"lost")))
    repeat=[r for r in select(v.PANELS["unchanged-inputs"],"guarded") if r["named"] and not r["applied"]]
    need(len(repeat)==22 and all(r["reason"]=="unbound" and r["example"] and not r["read"] for r in repeat),
         "repeat_failure")
    out+=["","四道重复题的保护组中，无建议时有 62/64 次正确保存，另 2 次超时。有建议时只有 42/64 次正确保存。其余 22 次均收到旧例、未额外读取声明，提交被记录为无法绑定。这个共现现象支持先检查是否拿到当前形参，再决定如何提示。无法证明重读一定会纠正错误。",
          "","## 两种顺序独立变化","",
          "只看第 5、101 题，第一位是叙述句序，第二位是局部变量清单的顺序。A 与声明同序，S 循环左移一位。真实源码头部不变。各条件 8 项。未知表示该格至少缺少一次用量回执。","",
          "| 顺序 | 组别 | 无建议 | 有建议 | 纯按名 | 无建议 token | 有建议 token |",
          "|---|---|---:|---:|---:|---:|---:|"]
    for code,arm in itertools.product(("AA","AS","SA","SS"),ARM):
        x,y=two([r for r in select(tasks,arm) if signature_order(r)==code])
        out.append(line(code,ARM[arm],cell(x),cell(y),change(x,y,"keyword"),fmt(x),fmt(y)))
    out+=["","## 缺口与交付","",
          "两次进程运行使用同一封存。第 21 对后因排程暂停，恢复时完整保留前 126 项。五次超时均发生在暂停前，属于 Codex 首次本机模型请求，没有收到模型用量或 lab_begin 回执。客户端记录为非零退出，超时来自模型调用路径。不能从这一现象推定具体根因。","",
          "| 会话对 | 项目编号 | 组别 | 条件 | 顺序 | 种子 | 已保存 |",
          "|---:|---:|---|---|---|---:|---|"]
    for r in rows:
        if r["metered"]:continue
        out.append(line(r["pair"],r["parent"],ARM[r["arm"]],"有建议" if r["named"] else "无建议",
                        signature_order(r),r["seed"],"否"))
    need(overall["total"] is None,"misreported_total")
    out+=["",f"384 项中有 379 次任务送达，289 次正确保存、47 次误写、48 次未保存。"
          f"共尝试 {sum(r['modelRequests'] for r in rows):,} 次模型请求，"
          f"收到 {sum(r['rounds'] for r in rows):,} 轮完整计量，已知 {overall['observed']:,} token。"
          f"各对实际运行耗时合计 {sum(s['wallMs'] for s in sessions)/1000:,.2f} 秒，不含暂停。"
          f"脱敏后独立复核了 {quality['checkedCalls']} 个调用，保留 {quality['redactedProposals']} 条未保存提案的分类。"
          "通用拒绝或缺少提案均保留在分母内，没有额外角色保护拒绝。"]
    return ("\n".join(out)+"\n").encode("utf-8")


if __name__=="__main__":
    p=argparse.ArgumentParser()
    p.add_argument("folder",type=Path)
    p.add_argument("--report",type=Path)
    args=p.parse_args()
    need(__debug__ and sys.flags.isolated and sys.flags.no_site and sys.dont_write_bytecode,"isolated")
    result=audit(args.folder)
    rendered=markdown(*result)
    if args.report:
        need(not args.report.resolve().is_relative_to(args.folder.resolve()),"separate_report")
        with args.report.open("xb") as f:f.write(rendered)
    print("HOLD. All 384 assignments and five missing cost receipts retained. Counts only.")
    print(result[1])
    print("No missing cost was inferred.")

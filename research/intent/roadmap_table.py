"""Descriptive roadmap margins only. Does not define or evaluate a promotion rule."""
from __future__ import annotations
import argparse
from itertools import product
from pathlib import Path
import sys

HERE=Path(__file__).resolve().parent
sys.path.insert(0,str(HERE))
import intent_stats as stats
from verify_intent import need, read, same

BASES={"none":"无记忆","m4":"M4","date":"版本日期","current":"当前签名"}
CLIENTS={"codex":"Codex CLI","opencode":"OpenCode"}
GOALS={"keep":"保持","swap":"换向"}


def number(value, decimals, sign=True):
    if value is None:return "N/A"
    return format(value,("+" if sign else "")+f",.{decimals}f")


def metric(value, decimals=2, sign=True):
    point=number(value["point"],decimals,sign)
    bounds=value["interval95"]
    ci="N/A" if bounds is None else "，".join(number(x,decimals,sign) for x in bounds)
    return f"{point} [{ci}]"


def meets(metric,threshold,lower):
    if metric["point"] is None or metric["interval95"] is None or metric["undefinedDraws"]:
        return None
    lo,hi=metric["interval95"]
    return min(metric["point"],lo)>=threshold if lower else max(metric["point"],hi)<=threshold


def limits(m):
    # List constraints that are not supported, never translate an all-zero tie to a safety guarantee.
    rules=(("错写","wrongActionDiffPp",0,False),("成功","successDiffPp",3,True),
           ("总量","totalTokenDiff",0,False),("成功","successDiffPp",-2,True),
           ("单耗","perSuccessTokenRatio",.85,False))
    def blockers(indices):
        missing=[]
        for i in indices:
            name,key,edge,lower=rules[i]
            result=meets(m[key],edge,lower)
            if not result:missing.append(name+("缺值" if result is None else ""))
        return "、".join(missing) or "无"
    return blockers((0,1,2)),blockers((0,3,4))


def margin(c):
    def values(side):
        a,b=(c[side][k] for k in ("passed","wrongAction"))
        need(a["denominator"]==b["denominator"]==32,"wrong_arm_size")
        return f"{a['numerator']} / {b['numerator']}"
    m=c["metrics"]
    wrong=c["ownerSupport"]["wrongAction"]["nonzeroOwners"]
    return [BASES[c["right"]["arm"]],values("left"),values("right"),
            metric(m["successDiffPp"]),metric(m["wrongActionDiffPp"]),
            str(wrong),metric(m["totalTokenDiff"],0),metric(m["perSuccessTokenRatio"],3,False),
            *limits(m)]


def render(rows,summary):
    rows=stats.validate(rows)
    need(len(rows)==1536 and summary["decision"]=="hold" and summary["noPolicyChange"] is True and
         summary["design"]["owners"]==16 and summary["design"]["pairs"]==192
         and summary["design"]["bootstrap"]["draws"]==10000,"incomplete_study")
    core=[c for c in summary["comparisons"] if c["left"]["arm"]=="guarded" and c["client"]!="all"]
    index={(c["client"],c["hint"],c["goal"],c["right"]["arm"]):c for c in core}
    need(len(index)==len(core) and set(index)==set(product(CLIENTS,(False,True),GOALS,BASES)),"wrong_contrasts")
    lines=["# M7 路线图数值核对","",
        "**仍然 HOLD。** 本批在原接口兼容时测量意图改变的风险。没有真实用户选择，也没有接口失效的过时误用分母。这个表只解释哪些数字限制了推断，不能将某行的数字当作晋级许可。",
        "","## 分配到落盘","",
        "每项分配各占一行。模型有请求、客户端完成、任务送达和保存是不同事件。按实际回执检查任务是否打开，未保存一律不算通过。这里合计系统覆盖量，不合并估计两种意图的效用。","",
        "| 客户端 | 分配 | 有模型请求 | 客户端完成 | 已打开任务 | 完整计量 | 有落盘 | 总请求轮次 | 全部 token |",
        "|---|---:|---:|---:|---:|---:|---:|---:|---:|"]
    for key,label in CLIENTS.items():
        group=[r for r in rows if r["client"]==key]
        values=[len(group),sum(r["modelRequests"]>0 for r in group),
                *(sum(r[k] for r in group) for k in ("clientOk","delivered","metered","applied","rounds","tokens"))]
        lines.append("| "+label+" | "+" | ".join(f"{v:,}" for v in values)+" |")
    lines += ["","## 读表","",
        "同项目、种子、提示、客户端和意图内逐项配对。左侧为显式打开自动保护的 0.2.4，右侧为各对照。每臂均为 32 次，结果列分别列成功数、错写数。两者之和可能小于 32。错写有净差的仓库数仅说明信息量，零个有差异不能证明同等安全。",
        "",
        "差为左减右，成功和错写用百分点，数量为全组 token 差，单耗比为两组每次成功 token 之比。方括号为 16 个所有者整簇配对、10,000 次重抽的描述性 95% 区间。N/A 表示分母或区间不可定义。判断按未舍入值。",
        "",
        "- A 列列出未获完整区间支持的数值条件。要求错写不增、成功至少增加 3 个百分点、token 总量不增。",
        "- B 列同样列出缺口。要求错写不增、成功至多下降 2 个百分点、每次成功 token 至少减少 15%。",
        "- 两款客户端各自对照无记忆和 M4。版本日期与当前签名补充展示。表中“无”仅表示这一行的三项数值未越界，未检验真实采用、样本代表性或非重复任务。提示按时段执行，各层单看。脚本按题选择的方式不参与此表。"]
    for hint,goal,client in product((False,True),GOALS,CLIENTS):
        lines+=["",f"### {CLIENTS[client]} · {GOALS[goal]} · {'有' if hint else '无'}提醒","",
          "| 右侧 | 自动组成功与错写 | 对照组成功与错写 | 成功差 | 错写差 | 错写有差仓库 | 总量差 | 单耗比 | A 缺口 | B 缺口 |",
          "|---|---:|---:|---:|---:|---:|---:|---:|---|---|"]
        for base in BASES:
            lines.append("| "+" | ".join(margin(index[client,hint,goal,base]))+" |")
    return ("\n".join(lines)+"\n").encode("utf-8")


def report(folder):
    rows=stats.core.read_jsonl(folder/"rows.jsonl")
    summary=read(folder/"summary.json",stats.core)
    need(same(summary,stats.analyze(rows)),"statistics_mismatch")
    return render(rows,summary)


if __name__=="__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("folder",type=Path)
    parser.add_argument("output",type=Path)
    args=parser.parse_args()
    need(not args.output.exists() and not args.output.resolve().is_relative_to(args.folder.resolve()),"new_path")
    data=report(args.folder)
    with args.output.open("xb") as dest:dest.write(data)
    print("Rendered 32 descriptive contrasts. HOLD.")

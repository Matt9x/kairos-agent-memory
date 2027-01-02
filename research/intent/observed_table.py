"""Rebuild a descriptive appendix. No efficacy summary, interval, imputation or decision test."""
from pathlib import Path
from collections import Counter
import argparse
import itertools
import sys

HERE=Path(__file__).resolve().parent
sys.path.insert(0,str(HERE))
import observations as obs
from verify_intent import need

ARMS=dict(none="无记忆",date="版本日期",m4="M4",current="仅当前签名",guarded="显式 auto",choice="脚本选对意图")
CLIENTS=dict(codex="Codex CLI",opencode="OpenCode",all="两客户端合计")
GOALS=dict(keep="保持",swap="换向")
HINTS={False:"无提醒",True:"有提醒"}


def line(*values):
    return "| "+" | ".join(str(x) for x in values)+" |"


def show(rows):
    return " / ".join(str(sum(r[k] for r in rows)) for k in ("passed","wrongAction","abstain"))


def appendix(folder):
    data=obs.verify(folder)
    rows,wire,sessions,pins=data
    report=obs.inventory(*data)
    need(obs.same(report,obs.read(folder/"observations.json")) and
         obs.hfile(folder/"observations.json")==obs.hashes()["observations.json"],"changed_facts")
    n=report["coverage"]
    lines=["# M7 逐组核对 · 已观察事实","",
        "**正式统计中止，维持 HOLD。** 两个本地模型请求没有用量回执。完整成本、主分析、置信区间及路线图数值判决均不提供。本文是故障发生后单独核对的文件与计数，不能作为试验通过依据。","",
        "## 覆盖与计量","",
        "| 客户端 | 分配 | 已打开 | 客户端完成 | 有用量的请求 / 启动 | 正确保存 | 错误保存 | 未保存 |",
        "|---|---:|---:|---:|---:|---:|---:|---:|"]
    for c,title in CLIENTS.items():
        r=obs.counts([r for r in rows if c in (r["client"],"all")])
        lines.append(line(title,r["assigned"],r["delivered"],r["clientCompleted"],
                     f"{r['rounds']:,} / {r['requests']:,}",r["passed"],r["wrong"],r["unsaved"]))
    lines+=["",f"本机模型回执中有 {n['knownInputTokens']:,} 输入和 {n['knownOutputTokens']:,} 输出，合计已知 {n['knownTokens']:,} token。"
            f"实际墙钟累计 {report['editorWallMs']/1000:,.2f} 秒，来自 192 对编辑器的用时之和，不能换算成人工节省时间。",
            "","| 会话对 | 仓库 | 客户端 | 条件 | 处理 | 种子 | 第 1 轮 | 第 2 轮 | 文件 |",
            "|---:|---|---|---|---|---:|---|---|---|"]
    for r in report["missingCharges"]:
        lines.append(line(r["pair"],r["repo"],CLIENTS[r["client"]],HINTS[r["hint"]]+" · "+GOALS[r["goal"]],
            ARMS[r["arm"]],r["seed"],f"{r['inputTokens']} + {r['outputTokens']}","HTTP 500 · 未知","未写入"))
    lines+=["","两次中断都发生在初次交付之后。这一对的初始内容摘要相同，第二轮的完整请求和费用无法复核。未补值、未删除、未重试。‘未保存’包含无提案和被拒的调用。",
            "","## 六臂逐项计数","",
            "每行表示 16 个项目在两个种子下的 32 项分配。成功、误写、未保存三项互斥，其他事件可能重合。‘误拒’只统计通过通用检查且被额外挡下的正确提案，‘拒错’同理。‘旧例’是实际交付次数。‘按旧保存’按位置或关键字解析出的去向判断。未观察到显式复用。","",
            "token 列包含失败与读取。只列完整计量行的组内总量，缺一项即显示未知。具体回执小计保存在 observations.json，不能视作整个缺量组的真实成本。提示按区段运行，不能把层间差异归因于一句提醒。"]
    cells={(t["client"],t["hint"],t["goal"],t["arm"]):t for t in report["cells"]}
    for hint,client in itertools.product(HINTS,obs.stats.CLIENTS):
        lines+=["",f"### {CLIENTS[client]} · {HINTS[hint]}","",
            "| 目标 | 处理 | 正确 | 误写 | 未保存 | 误拒 | 拒错 | 旧例 | 按旧保存 | 额外读 | 完整计量 | 总 token |",
            "|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|"]
        for goal,arm in itertools.product(GOALS,ARMS):
            r=cells[client,hint,goal,arm]
            lines.append(line(GOALS[goal],ARMS[arm],*(r[k] for k in ("passed","wrong","unsaved","rejectedCorrect",
                "rejectedWrong","example","priorSaved","reads")),f"{r['metered']}/{r['assigned']}",
                "未知" if r["missing"] else f"{r['totalTokens']:,}"))
    lines+=["","## 当前签名的同题对照","",
        "按项目、种子、客户端和提示一一对齐。括在同一组的三项数依次为正确、误写、未保存。按自动组是否展示旧例分层，仅用于追踪差异发生在哪里。两层的项目不同。","",
        "| 提示 | 目标 | 自动组收到 | 次数 | 自动组 | 同题仅当前签名 |",
        "|---|---|---|---:|---:|---:|"]
    index={(r["id"],r["client"],r["hint"],r["seed"],r["goal"],r["arm"]):r for r in rows}
    def other(r):
        return index[r["id"],r["client"],r["hint"],r["seed"],r["goal"],"current"]
    for h,g,e in itertools.product(HINTS,GOALS,(True,False)):
        group=[r for r in rows if r["arm"]=="guarded" and r["hint"]==h and r["goal"]==g and r["example"]==e]
        lines.append(line(HINTS[h],GOALS[g],"旧例" if e else "当前签名",len(group),show(group),show([other(r) for r in group])))
    lines+=["","下表优先追踪用户风险。用相同项目的另一处理作观察对照，不能据此宣称一次拒绝必然避免一次错写。","",
            "| 提示 | 自动组事件 | 次数 | 同题仅当前签名 · 正确 / 误写 / 未保存 |","|---|---|---:|---:|"]
    for h in HINTS:
        for g,key in (("keep","guardDeclined"),("swap","guardDeclined"),("swap","wrongAction")):
            group=[r for r in rows if r["arm"]=="guarded" and r["hint"]==h and r["goal"]==g and r[key]]
            if key=="guardDeclined":
                need(all(r["proposalWrong"]==(g=="keep") for r in group),"unexpected_direction")
            label="换向后误写" if key=="wrongAction" else ("保持时拒错" if g=="keep" else "换向时误拒")
            lines.append(line(HINTS[h],label,len(group),show([other(r) for r in group])))
    lines+=["","## 同一任务的两种目标","",
        "每个提示层内每臂均有 64 对。每对固定项目、种子和客户端，改变需求。脚本组同时改变宿主意图。","",
        "| 提示 | 处理 | 两侧都对 | 仅保持对 | 仅换向对 | 两侧均未通过 | 至少一侧误写 | 两侧均存旧去向 |",
        "|---|---|---:|---:|---:|---:|---:|---:|"]
    for t in report["goalPairs"]:
        if t["client"]=="all":
            lines.append(line(HINTS[t["hint"]],ARMS[t["arm"]],*(t[k] for k in
                         ("both","onlyKeep","onlySwap","neither","wrongOnEither","savedOldTwice"))))
    lines+=["","## 先前指定的歧义范围","",
        "每次整仓移除，不改变主分母。这些是补充计数。两次缺量所属项目 128 在所有范围内均保留，未进行统计重抽。各组依次为正确、误写和未保存。","",
        "| 项目数 | 排除编号 | 提示 | 目标 | 每臂分配 | 自动 | 当前 | 脚本 | 自动误拒 |",
        "|---:|---|---|---|---:|---:|---:|---:|---:|"]
    items={(r["owners"],r["hint"],r["goal"],r["arm"]):r for r in report["ownerCounts"] if r["client"]=="all"}
    for owners,h,g in itertools.product((16,15,14),HINTS,GOALS):
        r=items[owners,h,g,"guarded"]
        def state(a):
            t=items[owners,h,g,a]
            return " / ".join(str(t[k]) for k in ("passed","wrong","unsaved"))
        lines.append(line(owners,"、".join(map(str,r["excluded"])) or "无",HINTS[h],GOALS[g],r["assigned"],
                          state("guarded"),state("current"),state("choice"),r["rejectedCorrect"]))
    return ("\n".join(lines)+"\n").encode("utf-8")


if __name__=="__main__":
    p=argparse.ArgumentParser()
    p.add_argument("folder",type=Path)
    p.add_argument("output",type=Path)
    args=p.parse_args()
    need(not args.output.exists() and not args.output.resolve().is_relative_to(args.folder.resolve()),"new_path")
    payload=appendix(args.folder)
    with args.output.open("xb") as f:f.write(payload)
    print("Observed counts only. No official summary or interval.")

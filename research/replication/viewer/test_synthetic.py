"""Synthetic-only checks. No survey inputs, working profiles, study folders or services."""
import argparse
from copy import deepcopy
import json
import os
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
from unittest.mock import patch

HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE), str(HERE.parent)]
import render
from test_statistics_rep import fixture

SENTINEL = "PRIVATE_SENTINEL</script><img src=x onerror=alert(1)>"
GOOD = "api(left, limit=right)"
WRONG = "api(right, limit=left)"


def synthetic():
    slots, rows = fixture(12)
    for i, s in enumerate(slots):
        s.update(id=f"k{i:010x}", repo=f"synthetic-only-{i:02d}/project")
    subs, wires = [], []
    for n, r in enumerate(rows):
        i = n % len(slots)
        r.update(slots[i], reason="ok", guardReason=None, ignored=SENTINEL)
        r["pair"] = (r["pair"]-1)*6 + i%6 + 1
        if r["arm"] == "guarded":
            if i in (0, 1, 2, 4, 6, 7, 8):
                r.update(passed=False, applied=False, abstain=True, proposalWrong=i in (1, 2, 6))
            if i < 3:
                r.update(guardDeclined=True, conflict=i==1,
                         guardReason=["NO_EVIDENCE", "ROLE_CONFLICT", "UNBINDABLE_CALL"][i])
            if i in (0, 1):
                r.update(signature=False, initialSignature=False)
            if i in (1, 10):
                r.update(example=True, initialExample=True, adopted=True if i==10 else None,
                         reuseSaved=i==10, operation="reuse" if i==10 else "write", matchedPrior=i==10)
            if i in (3, 9):
                r.update(wrongAction=True, proposalWrong=True, passed=False, reason="binding_mismatch",
                         staleAction=i==3, matchedPrior=i==3, staleProposal=i==3)
            if i == 4:
                r.update(operation="absent", stop="parallel_actions", rounds=2, modelRequests=2, reason="no_action")
            if i == 5:
                r.update(fallback=True, anchor="current")
            if i == 6:
                r.update(reason="unbound")
            if i == 7:
                r.update(operation="abstain", reason="abstain")
            if i == 8:
                r.update(clientOk=False, reason="client_failure")
        elif r["arm"] == "candidate" and i == 0:
            r.update(clientOk=False, startupObserved=False, rounds=0, modelRequests=0, operation="absent",
                     passed=False, applied=False, abstain=True, tokens=0, inputTokens=0, outputTokens=0,
                     delivered=False, signature=False, reason=SENTINEL)
        elif r["arm"] == "date" and r["hint"]:
            r.update(passed=False, wrongAction=True, proposalWrong=True)
        if r["wrongAction"]:
            r["reason"] = "binding_mismatch"
        extra = (1200 + 800*(r["pair"]%7)) * r["rounds"]
        r["inputTokens"] += extra
        r["tokens"] += extra
        call = WRONG if r["proposalWrong"] else GOOD
        adapter = f"# kairos: {r['id']}\ndef adapt(api, left, right):\n    return " + (call if r["applied"] else "...") + "\n"
        r.update(fileDigest=render.sha(adapter.encode()), actorDigest=render.sha(str(n).encode()))
        key = dict(id=r["id"], pair=r["pair"])
        subs.append(dict(**key, adapter=adapter, sha256=r["fileDigest"], ignored=SENTINEL))
        turns = [dict(inputTokens=r["inputTokens"]//r["rounds"], outputTokens=1, ignored=SENTINEL)
                 for _ in range(r["rounds"])]
        if turns:
            for amount in ("inputTokens", "outputTokens"):
                turns[-1][amount] += r[amount]-sum(t[amount] for t in turns)
        wires.append(dict(**key, actorDigest=r["actorDigest"], turns=turns, ignored=SENTINEL,
                          declinedCall=call if r["guardDeclined"] else None,
                          proposedDigest=render.sha(call.encode()) if r["guardDeclined"] or r["applied"] else None))
    with patch.object(render.stats, "roster", return_value=slots):
        report = render.stats.analyze(rows)
    return rows, subs, wires, report


def expect_failure(fn, reason):
    try:
        fn()
    except render.InvalidData as e:
        assert str(e) == reason, str(e)
    else:
        raise AssertionError("unexpected acceptance")


def prepare(root):
    rows, subs, wires, summary = synthetic()
    for name, values in (("rows", rows), ("submissions", subs[::-1]), ("wire", wires[::-1])):
        (root / (name + ".jsonl")).write_text("".join(json.dumps(r)+"\n" for r in values), encoding="utf-8")
    (root / "summary.json").write_text(json.dumps(summary), encoding="utf-8")
    return rows, subs, wires, summary


def check(root):
    rows, subs, wires, summary = prepare(root)
    target = root / "preview.html"
    cmd = [sys.executable, "-I", "-B", "-S", str(HERE / "render.py"), "--input", str(root), "--out", str(target)]
    run = subprocess.run(cmd, capture_output=True)
    assert run.returncode == 0, run.stderr
    page = target.read_text("utf-8")
    assert all(v not in page for v in ("PRIVATE_SENTINEL", "onerror=alert", "def adapt(", "# kairos:"))
    assert GOOD in page and WRONG in page and '"synthetic":true' in page
    assert "innerHTML" not in page and "script-src 'sha256-" in page and "default-src 'none'" in page
    attempt = subprocess.run(cmd, capture_output=True)
    assert attempt.returncode == 2 and b"expected_new_html" in attempt.stderr and page == target.read_text("utf-8")
    rows_path = root / "rows.jsonl"
    original = rows_path.read_bytes()
    rows_path.write_bytes(original + original.splitlines(keepends=True)[0])
    expect_failure(lambda: render.collect(root), "bad_or_duplicate_key")
    rows_path.write_bytes(b"".join(original.splitlines(keepends=True)[1:]))
    expect_failure(lambda: render.collect(root), "missing_or_extra_record")
    rows_path.write_bytes(original)
    i = next(i for i,r in enumerate(rows) if r["conflict"])
    row, sub, wire = rows[i], subs[i], wires[i]
    expect_failure(lambda: render.project(row, sub | {"adapter": "changed"}, wire), "save_mismatch")
    expect_failure(lambda: render.project(row, sub, wire | {"actorDigest": "0"*64}), "bad_wire")
    expect_failure(lambda: render.project(row, sub, wire | {"declinedCall": None}), "missing_or_unexpected_decline")
    expect_failure(lambda: render.project(row, sub, wire | {"proposedDigest": None}), "proposal_mismatch")
    expect_failure(lambda: render.project(row | {"metered": False}, sub, wire), "invalid_flag_or_unmetered")
    expect_failure(lambda: render.project(row | {"guardReason": SENTINEL}, sub, wire), "bad_gate")
    for code in ("api(left, right) # bad", "api(os.path, left)", "api(x())", "api(**x)", "api('\u003cimg\u003e')",
                 "api(a=left, a=right)", "api(left,left)", "api(left,other)", "api(left, for=right)"):
        malicious = wire | {"declinedCall": code, "proposedDigest": render.sha(code.encode())}
        try:
            render.project(row, sub, malicious)
        except render.InvalidData:
            continue
        raise AssertionError("unsafe call accepted")
    changed = deepcopy(summary)
    changed["comparisons"][0]["metrics"]["successDiffPp"]["interval95"][0] += 1
    (root / "summary.json").write_text(json.dumps(changed), encoding="utf-8")
    expect_failure(lambda: render.collect(root), "contrasts_mismatch")
    print("Synthetic checks passed for 576 assignments, joins, intervals, rejection reasons and call whitelist.")
    return target


def browser_check(path, preview=None):
    from playwright.sync_api import sync_playwright, expect
    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True, channel="msedge",
            args=["--disable-background-networking", "--disable-sync", "--no-first-run", "--disable-extensions"])
        ctx = browser.new_context(offline=True, service_workers="block", viewport={"width":1360, "height":900})
        page = ctx.new_page()
        errors, network = [], []
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
        page.on("request", lambda r: network.append(r.resource_type) if r.url != path.as_uri() else None)
        page.set_default_timeout(4000)
        page.goto(path.as_uri())
        button = lambda name: page.get_by_role("button", name=name, exact=True)
        choose = lambda name, value: page.get_by_role("combobox", name=name, exact=True).select_option(value)
        def layout():
            assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), page.viewport_size
            assert page.evaluate("Array.from(document.querySelectorAll('div,pre,span')).every(e=>e.scrollWidth<=e.clientWidth+1 || !e.clientWidth)"), page.viewport_size
        expect(page.get_by_text("合成数据演示", exact=False)).to_be_visible()
        expect(page.get_by_text("12 个仓库 · 每组 48 次 · 两客户端合并描述")).to_be_visible()
        expect(page.get_by_role("heading", name="保护组与原预览的配对差异", exact=False)).to_be_visible()
        page.get_by_text("查看主试验标准与限制", exact=True).click()
        page.get_by_text("查看成本区间、仓库支持与删一结果", exact=True).click()
        page.get_by_text("核对输入文件摘要与范围", exact=True).click()
        for width in (1360, 1024, 821, 768, 680, 560, 390, 320):
            page.set_viewport_size({"width":width, "height":900})
            for tab in ("成本","证据送达","结果"):
                button(tab).click()
                expect(button(tab)).to_have_attribute("aria-pressed", "true")
                layout()
            if preview and width in (1360,390):
                preview(page, width)
        choose("客户端","opencode")
        choose("提示条件","1")
        expect(page.get_by_text("12 个仓库 · 每组 24 次 · OpenCode")).to_be_visible()
        for ref in ("date","m4","none","current","candidate"):
            choose("配对参照", ref)
            layout()
        button("变量映射冲突").click()
        review = page.get_by_role("region", name="逐题复核")
        expect(review.get_by_text("ROLE_CONFLICT", exact=True)).to_be_visible()
        expect(page.get_by_text(WRONG, exact=True).first).to_be_visible()
        expect(button("上一项")).to_be_disabled()
        button("下一项").click()
        expect(button("上一项")).to_be_enabled()
        choose("任务类型","transfer")
        expect(page.get_by_text("当前条件下没有这类配对。")).to_be_visible()
        expect(button("下一项")).to_be_disabled()
        button("无可用证据").click()
        expect(review.get_by_text("NO_EVIDENCE", exact=True)).to_be_visible()
        choose("客户端","codex")
        choose("配对结果","parallel")
        expect(page.get_by_text("并行动作被拒，未提交", exact=True)).to_be_visible()
        button("恢复初始选择").click()
        expect(page.get_by_text("12 个仓库 · 每组 48 次 · 两客户端合并描述")).to_be_visible()
        assert not errors and not network, (errors, network)
        browser.close()
    print("Headless Edge checked 8 widths, 3 tabs, 5 references, empty filters and case navigation offline.")


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--browser", action="store_true")
    args = p.parse_args()
    if not __debug__:
        p.error("assertions are required")
    with TemporaryDirectory(dir=HERE) as temp:
        root = Path(temp)
        page = check(root)
        if args.browser:
            os.environ.update(TMP=temp, TEMP=temp, TMPDIR=temp)
            browser_check(page)


if __name__ == "__main__":
    main()

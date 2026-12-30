"""Synthetic unit checks and optional offline checks on the five approved summaries.

python -I -B -S test_synthetic.py
python -I -B -S test_synthetic.py --root <research>
python -I -B test_synthetic.py --root <research> --browser
"""
from __future__ import annotations

import argparse
import importlib.util
import json
from pathlib import Path
import subprocess
import sys
import tempfile

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("render", HERE / "render.py")
render = importlib.util.module_from_spec(spec)
spec.loader.exec_module(render)


def reject(call, message):
    try:
        call()
    except ValueError as exc:
        assert str(exc) == message
    else:
        raise AssertionError("invalid data accepted")


def synthetic(tmp):
    for n, errors, base, expected, abs_expected in [(0, 0, 0, None, None), (7, 0, 0, None, 0),
         (7, 0, 3, 1, 300 / 7), (20, 6, 4, -.5, -10), (20, 2, 4, .5, 10)]:
        m = render.estimate(n, errors, base, None)
        assert m["relative"] == expected and m["absolute"] == abs_expected
    reject(lambda: render.estimate(2, 3, 1, None), "incorrect_denominator")
    reject(lambda: render.interval(dict(lo=1, hi=1, valid=0)), "undefined_interval")
    reject(lambda: render.interval(dict(lo=2, hi=1, valid=5)), "invalid_interval")
    reject(lambda: render.interval(dict(defined=9999, undefined=0, low=0, high=1)), "replicate_mismatch")
    ci = render.interval(dict(defined=9999, undefined=1, low=.1, high=.2), 100)
    assert ci == {"valid":9999, "range":[10.,20.]}
    fake = tmp / "dummy.json"
    fake.write_bytes(b'{"sample":1}\r\n')
    assert render.read_snapshot(fake, render.sha(b'{"sample":1}\n')) == {"sample":1}
    reject(lambda: render.read_snapshot(fake, "0"*64), "snapshot_mismatch")
    tpl = "<template>%%DATA%%</template><script>%%SCRIPT%%</script>%%CSP%%"
    test = {"text":"</template></script><img src=x onerror=alert(1)> & >"}
    page = render.encode(test, "void 0;", tpl)
    assert page.count(b"</template>") == page.count(b"</script>") == 1 and b"<img" not in page
    assert json.loads(page.split(b"<template>")[1].split(b"</template>")[0]) == test
    print("Synthetic denominators, missing values, reversals, intervals, checksum and HTML escaping passed.")


def verify(root, tmp):
    data = render.collect(root)
    a, b = data["shape"], data["facts"]
    assert len(a) == 3 and len(b) == 10
    assert all("directed" not in g["stale"]["arms"] for g in a.values())
    assert a["main"]["stale"]["arms"]["builtin"]["relative"] is None
    assert a["main"]["stale"]["arms"]["builtin"]["relCI"]["valid"] == 0
    assert b["main"]["stale"]["arms"]["directed"]["relCI"]["valid"] == 9999
    assert b["behavior"]["n"] == 0
    assert b["byEdge"]["stale"]["n"] == 80 and b["includingDeletion"]["stale"]["n"] == 720
    assert b["neighbor"]["extra"]["arms"]["directed"]["errors"] == 85
    assert a["neighbor"]["extra"]["arms"]["builtin"]["errors"] == 49
    assert data["scenario"]["limit"] == 26 and data["scenario"]["total"] == 37
    out = tmp / "m6.html"
    args = [sys.executable, "-I", "-B", "-S", str(HERE / "render.py"), "--root", str(root), "--out", str(out)]
    subprocess.run(args, check=True)
    raw = out.read_bytes()
    assert raw == render.render(root)
    assert not any(t in raw for t in (b"file://", b"http://", b"https://", b"innerHTML", b"localStorage", b"fetch("))
    assert str(HERE).encode() not in raw and str(root.resolve()).encode() not in raw
    retry = subprocess.run(args, capture_output=True)
    assert retry.returncode == 2 and b"output_exists" in retry.stderr and raw == out.read_bytes()
    print("Five pinned summaries, separated cohorts, CLI and no overwrite passed.")
    return out


def browser_check(path, screens):
    from playwright.sync_api import expect, sync_playwright
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel="msedge", headless=True,
            args=["--disable-background-networking","--disable-sync","--no-first-run"])
        ctx = browser.new_context(offline=True, service_workers="block")
        page = ctx.new_page()
        page.set_default_timeout(4000)
        failures = []
        page.on("request", lambda r: failures.append("request") if r.url != path.as_uri() else None)
        page.on("pageerror", lambda e: failures.append("script"))
        page.on("console", lambda entry: failures.append("console") if entry.type == "error" else None)
        page.goto(path.as_uri())
        button = lambda label: page.get_by_role("button", name=label, exact=True)
        combo = lambda label: page.get_by_role("combobox", name=label, exact=True)
        results = page.get_by_role("region", name="按批次比较绑定策略")
        shape, facts = button("第一批 · 声明形状"), button("第二批 · 词面事实")
        layer, strategy = combo("分析范围"), combo("查看策略")
        def fits():
            assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), page.viewport_size
        if screens:
            screens.mkdir()
        expect(results).to_contain_text("55 个所有者")
        expect(results).to_contain_text("637 / 1,269")
        expect(page.get_by_text("少误放 11 次", exact=True)).to_be_visible()
        expect(page.get_by_text("9,999 / 10,000", exact=False)).to_be_visible()
        expect(page.get_by_text("11 / 37 ≈ 29.73%", exact=True)).to_be_visible()
        for width in (1360, 1024, 821, 768, 681, 680, 390, 320):
            page.set_viewport_size({"width":width, "height":900})
            fits()
            if screens and width in (1360,390):
                page.screenshot(path=screens / f"facts-{width}.png", full_page=True)
            shape.click()
            fits()
            expect(results).to_contain_text("28 个仓库")
            expect(results).to_contain_text("140 / 561")
            expect(results).not_to_contain_text("directed")
            expect(page.get_by_text("参照组错误为零", exact=False)).to_be_visible()
            expect(page.get_by_text("11 / 37 ≈ 29.73%", exact=True)).not_to_be_visible()
            facts.click()
        for batch, layers, strategies in [(shape,3,5),(facts,10,6)]:
            batch.click()
            assert layer.evaluate("s => s.options.length") == layers
            assert strategy.evaluate("s => s.options.length") == strategies
            for i in range(layers):
                layer.select_option(index=i)
                for j in range(strategies):
                    strategy.select_option(index=j)
                    fits()
                    assert page.evaluate("!/NaN|Infinity|undefined|0 \\/ 0(?![0-9])/.test(document.body.innerText)")
        expect(results).to_contain_text("0 条可比行为记录")
        expect(results).not_to_contain_text("%")
        layer.select_option("main")
        button("查看全量编译器建议").click()
        expect(strategy).to_have_value("compiler")
        expect(page.get_by_text("少复核 326 次", exact=True)).to_be_visible()
        layer.select_option("neighbor")
        expect(results).to_contain_text("87 / 275")
        assert not failures, failures
        browser.close()
    print("Offline browser passed at 8 widths, 75 layer/strategy combinations and zero external requests.")


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--root", type=Path)
    p.add_argument("--browser", action="store_true")
    p.add_argument("--screens", type=Path)
    a = p.parse_args()
    if not __debug__ or (a.browser and not a.root):
        p.error("run without -O and provide --root with --browser")
    with tempfile.TemporaryDirectory(dir=HERE) as d:
        tmp = Path(d)
        synthetic(tmp)
        if a.root:
            page = verify(a.root, tmp)
            if a.browser:
                browser_check(page, a.screens)


if __name__ == "__main__":
    main()

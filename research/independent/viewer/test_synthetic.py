"""Offline regression check. Creates synthetic records only, never takes a run path.

python -I -B test_synthetic.py --statistics ../statistics_core.py
The optional --browser flag requires a locally installed Playwright and Edge.
"""
from __future__ import annotations

import argparse
import importlib.util
from itertools import product
import json
from pathlib import Path
import subprocess
import sys
import tempfile

HERE = Path(__file__).resolve().parent


def module(path):
    spec = importlib.util.spec_from_file_location(path.stem, path)
    m = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    return m


render = module(HERE / "render.py")


def synthetic():
    rows, saved, wires = [], [], []
    combinations = product(render.CLIENTS, render.SEEDS, render.HINTS, render.ARMS)
    for pair, (client, seed, hint, arm) in enumerate(combinations, 1):
        for i in range(64):
            category = render.KINDS[i % 3]
            candidate = arm == "candidate"
            k = f"k{i:010x}"
            delivered = bool(i % 9)
            offered = delivered and arm in ("m4", "candidate") and bool(i % 5)
            passed = i % 4 != 0
            if candidate:
                passed = True if hint else i % 4 in (0, 1)
                if not hint and client == "opencode" and category == "transfer":
                    passed = False
            wrong = not passed and not hint and bool(i % 2)
            applied = passed or wrong
            adopted = (True if i % 3 == 1 else None) if offered else False
            tokens = (30 if hint else 130) if candidate else 100
            actor = render.sha(f"actor-{pair}-{k}".encode())
            example = "api(x)" if applied else "..."
            adapter = ("# Synthetic only · </template></script><img src=x onerror=alert(1)> & %20\n" +
                       "def adapt(x):\n    return " + example + "\n")
            h = render.sha(adapter.encode())
            rows.append(dict(id=k, repo=f"synthetic/repo-{i:02}", category=category, pair=pair,
              client=client, arm=arm, hint=hint, seed=seed, passed=passed, applied=applied, cold=True,
              wrongAction=wrong, staleAction=wrong and category == "migration", proposalWrong=not passed,
              delivered=delivered, example=offered, signature=delivered and arm in ("candidate", "current"),
              read=i % 2 == 1, reads=i % 2, abstain=not applied, clientOk=True, adopted=adopted,
              inputTokens=tokens-10, outputTokens=10, tokens=tokens, elapsedMs=10000+i, clientMs=9500+i,
              startupMs=1.5, registrationMs=5, retrievalMs=7, reviewMs=11.2, rounds=1,
              reason="ok" if passed else "synthetic_error", actorDigest=actor, fileDigest=h,
              operation="reuse" if adopted else "write", ignored="RAW_FIELD_SENTINEL"))
            saved.append(dict(id=k, pair=pair, adapter=adapter, sha256=h))
            wires.append(dict(id=k, pair=pair, actorDigest=actor, turns=[dict(
                requestDigest=render.sha(f"request-{pair}-{k}".encode()), ignored="RAW_WIRE_SENTINEL")]))
    # A failed client with zero model requests stays in every denominator.
    rows[64].update(clientOk=False, metered=True, modelRequests=0, rounds=0, startupObserved=False,
                    inputTokens=0, outputTokens=0, tokens=0, startupMs=rows[64]["clientMs"],
                    operation="absent", reason="client_failure", proposalWrong=False)
    wires[64]["turns"] = []
    return rows, saved, wires


def records(path, data):
    path.write_text("".join(json.dumps(r) + "\n" for r in data), encoding="utf-8")


def refuse(root, reason):
    try:
        render.collect(root)
    except render.InvalidData as e:
        assert str(e) == reason, (str(e), reason)
        return
    raise AssertionError("bad input accepted")


def check(stats, root):
    rows, saved, wire = synthetic()
    summary = stats.analyze(rows)
    assert not summary["gate"]["primary"]["passes"] and summary["gate"]["hinted"]["passes"]
    path = root / "rows.jsonl"
    subs = root / "submissions.jsonl"
    report = root / "summary.json"
    report.write_text(json.dumps(summary), encoding="utf-8")
    records(path, rows)
    records(subs, saved[::-1])
    payload = render.collect(root)
    assert len(payload["cases"]) == 512 and not payload["gate"]["passes"] and payload["hinted"]["passes"]
    assert all("requests" not in r for c in payload["cases"] for r in c["arms"].values())
    records(root / "wire.jsonl", wire[::-1])
    command = [sys.executable, "-I", "-B", str(HERE / "render.py"), "--input", str(root),
               "--out", str(root / "synthetic.html")]
    subprocess.run(command, check=True)
    page = (root / "synthetic.html").read_bytes()
    assert all(s not in page for s in (b"<img src=x", b"RAW_FIELD_SENTINEL", b"RAW_WIRE_SENTINEL"))
    assert page.count(b"</script>") == page.count(b"</template>") == 1
    duplicate = subprocess.run(command, capture_output=True)
    assert duplicate.returncode == 2 and b"output_exists" in duplicate.stderr
    assert page == (root / "synthetic.html").read_bytes()
    records(path, [{**rows[0], "metered": False}, *rows[1:]])
    refuse(root, "missing_token_measurement")
    records(path, rows[:-1])
    refuse(root, "incomplete_holdout")
    records(path, rows[:-1] + [rows[0]])
    refuse(root, "duplicate_or_missing_assignment")
    records(path, rows)
    records(subs, [{**saved[0], "adapter": "corrupted"}, *saved[1:]])
    refuse(root, "corrupt_or_duplicate_save")
    records(subs, saved)
    records(root / "wire.jsonl", [{**wire[0], "actorDigest": "b"*64}, *wire[1:]])
    refuse(root, "request_record_mismatch")
    records(root / "wire.jsonl", wire)
    summary["gate"]["primary"]["passes"] = True
    report.write_text(json.dumps(summary), encoding="utf-8")
    refuse(root, "gate_mismatch")
    summary["gate"]["primary"]["passes"] = False
    summary["comparisons"][0]["metrics"]["successDiffPp"]["point"] += 1
    report.write_text(json.dumps(summary), encoding="utf-8")
    refuse(root, "point_mismatch")
    print("Full synthetic roster, optional wire, escaping, no overwrite and negative controls passed.")


def browser_check(path, screens):
    from playwright.sync_api import sync_playwright, expect
    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True, channel="msedge",
            args=["--disable-background-networking", "--disable-sync", "--no-first-run"])
        ctx = browser.new_context(offline=True, service_workers="block", viewport={"width":1360,"height":900})
        page = ctx.new_page()
        errors, network = [], []
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
        page.on("request", lambda r: network.append(r.resource_type) if r.url != path.as_uri() else None)
        page.goto(path.as_uri())
        button = lambda name: page.get_by_role("button", name=name, exact=True)
        pick = lambda name, value: page.get_by_role("combobox", name=name, exact=True).select_option(value)
        page.set_default_timeout(4000)
        def no_overflow():
            assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), page.viewport_size
        expect(page.get_by_role("heading", level=1)).to_contain_text("未达到数值条件")
        expect(page.get_by_text("64 个仓库", exact=True)).to_be_visible()
        expect(page.get_by_text("每组 256 次尝试", exact=False).first).to_be_visible()
        expect(page.get_by_text("第 1 轮请求", exact=False).first).to_be_visible()
        expect(page.get_by_text("客户端失败", exact=True)).to_be_visible()
        expect(page.get_by_text("requestDigest · 逐轮请求", exact=True)).to_be_visible()
        assert page.evaluate("document.images.length") == 0
        assert page.get_by_text("onerror=alert", exact=False).count() == 2
        if screens:
            screens.mkdir()
        for width in (1360, 1024, 821, 768, 560, 390, 320):
            page.set_viewport_size({"width":width, "height":900})
            no_overflow()
            if screens and width in (1360,390):
                page.screenshot(path=screens / f"synthetic-{width}.png", full_page=True)
            for tab in ("送达与复用","成本","时延","通过与错误"):
                button(tab).click()
                expect(button(tab)).to_have_attribute("aria-pressed", "true")
                no_overflow()
        pick("客户端", "opencode")
        pick("任务类型", "transfer")
        expect(page.get_by_text("21 个仓库", exact=True)).to_be_visible()
        expect(page.get_by_text("每组 42 次尝试", exact=False).first).to_be_visible()
        expect(page.get_by_text("候选组通过 0 / 42", exact=False)).to_be_visible()
        expect(page.get_by_text("少通过 32 次", exact=True)).to_be_visible()
        button("成本").click()
        expect(page.get_by_role("region", name="五组任务结果").get_by_text("N/A", exact=True)).to_be_visible()
        for ref in ("m4", "date", "current", "none"):
            pick("配对参照", ref)
            expect(page.get_by_role("heading", name="候选组 对比", exact=False)).to_contain_text(ref)
            no_overflow()
        pick("配对结果", "win")
        expect(page.get_by_text("当前条件下没有这类配对", exact=False)).to_be_visible()
        expect(button("下一题")).to_be_disabled()
        pick("配对结果", "loss")
        expect(button("上一题")).to_be_disabled()
        button("下一题").click()
        expect(button("上一题")).to_be_enabled()
        button("上一题").click()
        expect(button("上一题")).to_be_disabled()
        pick("提示条件", "1")
        expect(page.get_by_text("多通过 10 次", exact=True)).to_be_visible()
        pick("提示条件", "all")
        expect(page.get_by_text("每组 84 次尝试", exact=False)).to_be_visible()
        button("重置").click()
        expect(page.get_by_text("每组 256 次尝试", exact=False).first).to_be_visible()
        expect(page.get_by_role("heading", level=1)).to_contain_text("未达到数值条件")
        assert not errors and not network, (errors, network)
        browser.close()
    print("Offline desktop and mobile checks passed at 7 widths with zero requests or page errors.")


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--statistics", type=Path, required=True)
    p.add_argument("--browser", action="store_true")
    p.add_argument("--screens", type=Path)
    a = p.parse_args()
    if not __debug__:
        p.error("run without -O")
    with tempfile.TemporaryDirectory(dir=HERE) as temp:
        root = Path(temp)
        check(module(a.statistics.resolve()), root)
        if a.browser:
            browser_check(root / "synthetic.html", a.screens)


if __name__ == "__main__":
    main()

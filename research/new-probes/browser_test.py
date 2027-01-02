"""Headless local checks. Never enter a verdict on any real unit."""
import importlib.metadata
import json
from pathlib import Path
import hashlib
from playwright.sync_api import sync_playwright, expect

HERE = Path(__file__).resolve().parent
WORK = HERE / "cache" / "browser"
WORK.mkdir(parents=True, exist_ok=True)


def read(path):
    return json.loads(path.read_bytes())


def button(page, label):
    return page.get_by_role("button", name=label, exact=True)


def dump_empty(page):
    with page.expect_download() as pending:
        button(page, "导出 JSON").click()
    return read(pending.value.path())


def payload(data):
    return {"name": "answers.json", "mimeType": "application/json", "buffer": json.dumps(data).encode()}


def run():
    with sync_playwright() as p:
        executable = Path(r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe")
        kwargs = {"executable_path": str(executable)} if executable.exists() else {}
        browser = p.chromium.launch(headless=True, args=["--disable-background-networking", "--disable-sync",
            "--no-first-run", "--disable-component-update", "--disable-default-apps", "--disable-extensions"], **kwargs)
        browser_version = browser.version
        context = browser.new_context(offline=True, locale="zh-CN", viewport={"width": 1440, "height": 900},
                                      accept_downloads=True, service_workers="block")
        requests, faults = [], []

        def page_for(file):
            page = context.new_page()
            page.on("request", lambda req: requests.append(req.url.split(":")[0]) if req.url.startswith(("http:", "https:")) else None)
            page.on("pageerror", lambda err: faults.append(type(err).__name__))
            page.on("console", lambda m: faults.append(m.type) if m.type == "error" else None)
            page.goto(file.as_uri(), wait_until="domcontentloaded")
            return page

        real = page_for(HERE / "offline-review.html")
        expect(real.get_by_role("heading", name="旧版盲审")).to_be_visible()
        expect(real.get_by_text("已记录 0 / 37", exact=True)).to_be_visible()
        expect(button(real, "记录并继续")).to_be_disabled()
        for w, h in [(1440, 900), (1000, 800), (768, 1000), (390, 844), (320, 750)]:
            real.set_viewport_size({"width": w, "height": h})
            assert real.evaluate("document.documentElement.scrollWidth <= innerWidth"), ("layout", w)
            if w in [1440, 390]:
                real.screenshot(path=WORK / f"empty-{w}.png", full_page=True)
        real.set_viewport_size({"width": 1440, "height": 900})
        assert dump_empty(real) == read(HERE / 'evidence/holdout/starter/answers.json')
        button(real, "全部题目 · 736").click()
        expect(real.get_by_text("已记录 0 / 736", exact=True)).to_be_visible()
        all_empty = dump_empty(real)
        assert len(all_empty["rows"]) == 736 and all(row["oldVerdict"] is None for row in all_empty["rows"])
        (WORK / "all-empty.json").write_bytes(json.dumps(all_empty, indent=2).encode() + b"\n")
        button(real, "每仓一题 · 37").click()
        wrong = {"name": "inert.txt", "mimeType": "text/plain", "buffer": b"<img src=x onerror='window.injected=1'>"}
        real.get_by_label("旧版源码文件").set_input_files(wrong)
        expect(real.get_by_text("新增 0 份，重复 0 份，忽略 1 份。 仍需选择本题对应的旧文件。")).to_be_visible()
        expect(button(real, "记录并继续")).to_be_disabled()
        index = read(HERE / "evidence/holdout/starter/questions.json")
        sources = [HERE / "cache" / "old" / str(q["slot"]) / q["path"] for q in index["units"]]
        real.get_by_label("旧版源码文件").set_input_files(sources)
        expect(real.get_by_text("哈希已核验", exact=True)).to_be_visible()
        for n, q in enumerate(index["units"]):
            real.get_by_label("定位题目").select_option(str(n))
            expect(real.get_by_text(q["sha256"], exact=True)).to_be_visible()
            expect(real.get_by_text("哈希已核验", exact=True)).to_be_visible()
            assert real.evaluate("document.documentElement.scrollWidth <= innerWidth")
            assert real.evaluate("document.querySelector('#code .focused .ln').textContent") == str(q["call"]["line"])
            expect(button(real, "记录并继续")).to_be_disabled()
        assert dump_empty(real) == read(HERE / "evidence/holdout/starter/answers.json")
        button(real, "全部题目 · 736").click()
        all_units = [q for q in read(HERE / "evidence/holdout/blind.json")["units"] if q["kind"] == "primary"]
        locations = {q["sha256"]: (index, q) for index, q in enumerate(all_units)}
        assert len(all_units) == 736 and len(locations) == 133
        full_sources = [HERE / "cache" / "old" / str(q["slot"]) / q["path"] for _, q in locations.values()]
        real.get_by_label("旧版源码文件").set_input_files(full_sources)
        expect(real.get_by_text("新增 96 份，重复 37 份，忽略 0 份。 当前文件已核验。")).to_be_visible()
        for n, q in locations.values():
            real.get_by_label("定位题目").select_option(str(n))
            expect(real.get_by_text(q["sha256"], exact=True)).to_be_visible()
            expect(real.get_by_text("哈希已核验", exact=True)).to_be_visible()
            assert real.evaluate("document.querySelector('#code .focused .ln').textContent") == str(q["call"]["line"])
            assert real.evaluate("document.querySelector('#code .focused mark').textContent.length > 0")
        assert dump_empty(real) == all_empty
        real.close()

        # Only the synthetic document can receive a nonempty answer.
        test = page_for(WORK / "synthetic-only.html")
        expect(test.get_by_text("已记录 0 / 2", exact=True)).to_be_visible()
        test.get_by_label("旧版源码文件").set_input_files(WORK / "synthetic-only.txt")
        expect(test.get_by_text("哈希已核验", exact=True)).to_be_visible()
        assert test.evaluate("window.injected === undefined && !document.querySelector('#code img')")
        test.get_by_text("成立", exact=True).click()
        test.get_by_text("函数声明", exact=True).click()
        test.get_by_label("声明起点").fill("88:1")
        expect(button(test, "记录并继续")).to_be_disabled()
        test.get_by_label("声明起点").fill("")
        button(test, "切换声明 1:1").click()
        button(test, "切换声明 2:1").click()
        expect(button(test, "记录并继续")).to_be_enabled()
        test.screenshot(path=WORK / "synthetic-source.png", full_page=True)
        button(test, "记录并继续").click()
        expect(test.get_by_text("已记录 1 / 2", exact=True)).to_be_visible()
        test.get_by_text("无法确定", exact=True).click()
        button(test, "记录并继续").click()
        starter = dump_empty(test)
        assert starter['rows'][0]['anchors'] == [[1, 1], [2, 1]] and starter['rows'][1]['oldVerdict'] == "unknown"
        test.reload(wait_until="domcontentloaded")
        bad = json.loads(json.dumps(starter))
        bad["rows"][1]["id"] = "bad-id"
        test.get_by_label("答卷 JSON 文件").set_input_files(payload(bad))
        expect(test.get_by_text("已记录 0 / 2", exact=True)).to_be_visible()
        expect(test.get_by_text("第 2 项无效。题号、顺序或字段不符。")).to_be_visible()
        test.get_by_label("答卷 JSON 文件").set_input_files(payload(starter))
        expect(test.get_by_text("已记录 2 / 2", exact=True)).to_be_visible()
        assert dump_empty(test) == starter
        button(test, "全部题目 · 3").click()
        expect(test.get_by_text("已记录 2 / 3", exact=True)).to_be_visible()
        bad["rows"][1]["id"] = starter["rows"][1]["id"]
        bad["rows"][0]["anchors"] = [[99, 80]]
        test.get_by_label("答卷 JSON 文件").set_input_files(payload(bad))
        expect(test.get_by_text("第 1 项无效。位置须对应本文件唯一的顶层函数声明起点。")).to_be_visible()
        expect(test.get_by_text("已记录 2 / 3", exact=True)).to_be_visible()
        test.close()
        context.close()
        browser.close()
        assert not requests and not faults, {"pageNetworkRequests": len(requests), "faults": faults}
        print(json.dumps({"browser": "Edge" if kwargs else "Chromium", "version": browser_version,
            "playwright": importlib.metadata.version("playwright"), "fileScheme": True,
            "viewports": [1440, 1000, 768, 390, 320], "starterFilesChecked": len(sources),
            "uniqueFilesChecked": len(locations), "realJudgments": 0,
            "syntheticRoundTrip": True, "pageNetworkRequests": len(requests), "faults": len(faults),
            "htmlSha256": hashlib.sha256((HERE / 'offline-review.html').read_bytes()).hexdigest()}))


if __name__ == "__main__":
    run()

"""Only the isolated synthetic page may receive a nonempty response."""
from pathlib import Path
import hashlib
import json
import importlib.metadata
from playwright.sync_api import sync_playwright, expect

HERE = Path(__file__).resolve().parent
REAL = HERE / "cache/old-review"
SYN = HERE / "cache/fixture"
WORK = HERE / "cache/qa"
WORK.mkdir(parents=True, exist_ok=True)


def read(path):
    return json.loads(path.read_bytes())


def button(page, title):
    return page.get_by_role("button", name=title, exact=True)


def export(page):
    with page.expect_download() as d:
        button(page, "导出 JSON").click()
    return d.value.path().read_bytes()


def response(data):
    return {"name": "demo.json", "mimeType": "application/json", "buffer": json.dumps(data).encode()}


with sync_playwright() as p:
    edge = Path(r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe")
    browser = p.chromium.launch(headless=True, args=["--disable-background-networking", "--disable-sync",
        "--disable-default-apps", "--disable-component-update", "--disable-extensions", "--no-first-run"],
        **({"executable_path": str(edge)} if edge.exists() else {}))
    engine = browser.version
    ctx = browser.new_context(offline=True, service_workers="block", locale="zh-CN",
                              accept_downloads=True, viewport={"width": 1440, "height": 900})
    errors = []
    network = []

    def open_local(folder):
        page = ctx.new_page()
        page.on("request", lambda req: network.append(1) if req.url.startswith(("http:", "https:")) else None)
        page.on("pageerror", lambda error: errors.append(type(error).__name__))
        page.on("console", lambda msg: errors.append(msg.type) if msg.type == "error" else None)
        page.goto((folder / "review.html").as_uri(), wait_until="domcontentloaded")
        return page

    # Only open, navigate, and verify blank exports here. No responses on real items.
    page = open_local(REAL)
    expect(page.get_by_text("已记录 0 / 68", exact=True)).to_be_visible()
    expect(button(page, "记录并继续")).to_be_disabled()
    for w, h in [(1440, 900), (1000, 760), (768, 1000), (390, 844), (320, 740)]:
        page.set_viewport_size({"width": w, "height": h})
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), ("width", w)
        if w in (1440,390):
            page.screenshot(path=WORK / f"empty-{w}.png", full_page=True)
    page.set_viewport_size({"width": 1440, "height": 900})
    data = read(REAL / "index.json")
    assert export(page) == (REAL / "starter.blank.json").read_bytes()
    page.get_by_label("本地旧题卡").set_input_files(SYN / "prompts.json")
    expect(page.get_by_text("题卡与本批次哈希不匹配。", exact=True)).to_be_visible()
    page.get_by_label("本地旧题卡").set_input_files(REAL / "prompts.json")
    expect(page.get_by_text("旧题卡已核验", exact=True)).to_be_visible()
    page.get_by_label("本地旧文件").set_input_files(SYN / "fixture.txt")
    expect(page.get_by_text("新增 0 份，重复 0 份，忽略 1 份。")).to_be_visible()
    files = list((REAL / 'sources').glob('*.txt'))
    assert len(files) == 248
    page.get_by_label("本地旧文件").set_input_files(files)
    expect(page.get_by_text("新增 248 份，重复 0 份，忽略 0 份。")).to_be_visible(timeout=30000)
    questions = {r["id"]:r for r in data["questions"]}
    for scope in ("starter","full"):
        if scope == "starter":
            sample = [(n,questions[qid]) for n,qid in enumerate(data["starter"])]
        else:
            button(page, "全部题目 · 2071").click()
            expect(page.get_by_text("已记录 0 / 2071", exact=True)).to_be_visible()
            sample = list({q['sha256']:(n,q) for n,q in enumerate(data["questions"])}.values())
        for n, question in sample:
            page.get_by_label("定位题目").select_option(str(n))
            expect(page.get_by_text(question["sha256"], exact=True)).to_be_visible()
            assert page.evaluate("document.querySelector('#code .focused .ln').textContent") == str(question["line"])
            assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
            expect(button(page,"记录并继续")).to_be_disabled()
        assert export(page) == (REAL / (scope + ".blank.json")).read_bytes()
    page.get_by_label("本地答卷").set_input_files(REAL / 'starter.blank.json')
    expect(page.get_by_text("已记录 0 / 68", exact=True)).to_be_visible()
    page.close()

    # Synthetic branch only.
    mock = open_local(SYN)
    expect(mock.get_by_text("合成测试专用页面。此处记录不能用于真人审阅。",exact=True)).to_be_visible()
    mock.get_by_label("本地旧题卡").set_input_files(SYN / "prompts.json")
    mock.get_by_label("本地旧文件").set_input_files(SYN / "fixture.txt")
    expect(mock.get_by_text("旧文件已核验",exact=True)).to_be_visible()
    assert mock.evaluate("window.injected===undefined && !document.querySelector('#code img')")
    mock.get_by_text("有调用", exact=True).click()
    mock.get_by_text("函数声明",exact=True).click()
    mock.get_by_label("被调方自身出现上述操作的次数").fill("0")
    mock.get_by_label("声明起点").fill("500:1")
    expect(button(mock, "记录并继续")).to_be_disabled()
    mock.get_by_label("声明起点").fill("")
    button(mock,"选择第 1 行").click()
    button(mock,"选择第 2 行").click()
    expect(button(mock,"记录并继续")).to_be_enabled()
    button(mock,"记录并继续").click()
    mock.get_by_text("无法确定",exact=True).click()
    expect(button(mock,"记录并继续")).to_be_enabled()
    button(mock,"记录并继续").click()
    saved = json.loads(export(mock))
    assert saved["rows"][0]["occurrences"] == 0 and saved["rows"][0]["anchors"] == [[1,1],[2,1]]
    assert saved["rows"][1]["direct"] == "unknown"
    mock.reload(wait_until="domcontentloaded")
    broken = json.loads(json.dumps(saved))
    broken["rows"][1]["id"] = "bad-id"
    mock.get_by_label("本地答卷").set_input_files(response(broken))
    expect(mock.get_by_text("第 2 项无效。题号、顺序或字段不匹配。",exact=True)).to_be_visible()
    expect(mock.get_by_text("已记录 0 / 2",exact=True)).to_be_visible()
    mock.get_by_label("本地答卷").set_input_files(response(saved))
    expect(mock.get_by_text("已记录 2 / 2",exact=True)).to_be_visible()
    assert json.loads(export(mock)) == saved
    button(mock,"全部题目 · 3").click()
    expect(mock.get_by_text("已记录 2 / 3",exact=True)).to_be_visible()
    mock.get_by_label("定位题目").select_option("2")
    mock.get_by_label("本地旧题卡").set_input_files(SYN / "prompts.json")
    mock.get_by_label("本地旧文件").set_input_files(SYN / "fixture.txt")
    expect(mock.get_by_text("旧文件已核验",exact=True)).to_be_visible()
    mock.get_by_text("无调用",exact=True).click()
    expect(button(mock,"记录并继续")).to_be_enabled()
    button(mock,"记录并继续").click()
    assert json.loads(export(mock))["rows"][2]["direct"] is False
    mock.close()
    ctx.close()
    browser.close()
    assert not errors and not network
    print(json.dumps({"browser":"Edge" if edge.exists() else "Chromium", "version":engine, "playwright":importlib.metadata.version("playwright"),
        "sourceFiles":len(files), "starterPositions":68, "fullPositions":len(sample), "realNonemptyAnswers":0,
        "blankExports":[68,2071], "syntheticRoundTrip":True, "externalPageRequests":len(network),
        "scriptErrors":len(errors), "fileSha256":hashlib.sha256((REAL/"review.html").read_bytes()).hexdigest()}))

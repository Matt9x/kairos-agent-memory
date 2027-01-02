"""A synthetic stopped run, tamper controls and optional offline Edge smoke test."""
import argparse
from itertools import product
import json
import os
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import render as view

HASH = view.sha(b"synthetic")
PRIVATE = 'FICTIONAL_UNRETAINED</script><img src=x>'


def fixture(folder):
    ids = [f"k{i:010x}" for i in range(16)]
    contracts = {g:{} for g in view.GOALS}
    for g, key in product(view.GOALS, ids):
        expected = dict(start="left",end="right") if g=="keep" else dict(start="right",end="left")
        contracts[g][key] = dict(prefix=f"# kairos: {key}\ndef adapt(api, left, right):\n    return ",
                                 suffix="\n", params=[["start","both",True],["end","kw",True]],
                                 sourceSha256=HASH, variables=["left","right"], expected=expected)
    rows, subs, wires, sessions = [], [], [], []
    blocks = product(view.CLIENTS,(False,True),view.SEEDS,view.GOALS,view.ARMS,(0,8))
    for pair,(client,hint,seed,g,arm,offset) in enumerate(blocks,1):
        api = "auto" if arm=="guarded" else ("repeat" if g=="keep" else "adapt") if arm=="choice" else None
        physical = "guarded" if api else arm
        block = dict(pair=pair,client=client,hint=hint,goal=g,arm=arm,physicalArm=physical,
                     requestedIntent=api,seed=seed)
        sessions.append(dict(block,ids=ids[offset:offset+8],cases=8,editor="Visual Studio Code",extension="0.2.4",
                             distinctApps=True,distinctExtensionHosts=True,exitsObserved=True,
                             changedGitCommit=True,productionReceive=True))
        for i in range(offset,offset+8):
            key = ids[i]
            gap = (client=="opencode" and hint and g=="swap" and seed==97101 and i==0 and arm in ("choice","current"))
            old = i%2==0
            prior = api in ("auto","repeat") and i>4
            signature = arm=="current" or bool(api and not prior)
            conflict = prior and not old
            wrong = old != (g=="keep")
            why = "unknown_usage" if gap else {
                1:"no_action",2:"invalid_expression",3:"missing_inputs",4:"unbound"
            }.get(i,"ROLE_CONFLICT" if conflict else "binding_mismatch" if wrong else "ok")
            saved = why in ("ok","binding_mismatch")
            write = why not in ("no_action","unknown_usage")
            code = ("api(left, end=right)" if old else "api(right, end=left)") if saved or conflict else None
            adapter = contracts[g][key]["prefix"] + (code if saved else "...") + "\n"
            digest = view.sha(adapter.encode())
            events = [dict(name="lab_begin",prior=prior,signature=signature)]
            if write:
                args = json.dumps(["lab_finish","write",code,None],separators=(",",":"))
                events.append(dict(name="lab_finish",argumentDigest=view.sha(args.encode())))
            turn_names = [e["name"] for e in events]+([] if gap else ["text"])
            turns = [dict(round=j,selected=name,inputTokens=200,outputTokens=10) for j,name in enumerate(turn_names,1)]
            n = len(turns)
            rows.append(dict(block,id=key,repo=f"synthetic-only-{i:02d}/fake",applied=saved,passed=why=="ok",
                             wrongAction=why=="binding_mismatch",proposalWrong=write and (wrong or not code),
                             clientOk=not gap,delivered=True,metered=not gap,guardDeclined=conflict,conflict=conflict,
                             guardReason="ROLE_CONFLICT" if conflict else None,adopted=None if prior else False,
                             anchor="eligible" if prior else "current" if signature else None,signature=signature,
                             example=prior,priorRolesProposed=bool(code and old),priorRolesSaved=saved and old,
                             reads=0,reason=why,stop="parallel_actions" if i==1 else None,
                             operation="write" if write else "absent",apiIntent=api,actorDigest=HASH,
                             checks=int(saved)*3,fileDigest=digest,rounds=n,modelRequests=n+int(gap),
                             inputTokens=n*200,outputTokens=n*10,tokens=n*210,ignored=PRIVATE))
            subs.append(dict(pair=pair,id=key,sha256=digest,adapter=adapter,ignored=PRIVATE))
            wires.append(dict(pair=pair,id=key,events=events,turns=turns,client=dict(completed=not gap),
                              goal=g,physicalArm=physical,apiIntent=api,actorDigest=HASH,currentSource=HASH,
                              declinedCall=code if conflict else None,proposedDigest=view.sha(code.encode()) if code else None,
                              finishCanonical=True if code else None,ignored=PRIVATE))
    issue = dict(decision="hold",reason="unknown_usage",unmetered=2,measuredTokens=sum(r["tokens"] for r in rows))
    host = dict(config=dict(version="0.2.4",extension=HASH,lock=HASH),sessions=sessions)
    items = {"rows.jsonl":rows,"submissions.jsonl":subs,"wire.jsonl":wires,
             "incomplete.json":[issue],"contracts.json":[contracts],"sessions.json":[host]}
    for filename, entries in items.items():
        (folder/filename).write_bytes("".join(json.dumps(r)+"\n" for r in entries).encode())


def reject(fn):
    try:
        fn()
    except (ValueError,SyntaxError,TypeError):
        return
    raise AssertionError("accepted malformed input")


def regression(folder):
    fixture(folder)
    page = view.render(folder)
    assert b"FICTIONAL_UNRETAINED" not in page and b"def adapt(" not in page and b"innerHTML" not in page
    assert b"https://" not in page and b"default-src 'none'" in page and b"script-src 'sha256-" in page
    assert b"measuredTokens" not in page and b'"synthetic":true' in page and b"api(left, end=right)" in page
    assert not (folder/"summary.json").exists()
    obj = view.collect(folder)
    assert len(obj["cases"])==128
    records = [c[g][a] for c in obj["cases"] for g in view.GOALS for a in view.ARMS]
    assert len(records)==1536 and sum(not r["metered"] for r in records)==2
    assert all(r["turns"]==[[200,10],None] and r["code"] is None and "tokens" not in r
               for r in records if not r["metered"])
    cmd = [sys.executable,"-I","-B","-S",str(HERE/"render.py"),"--input",str(folder),"--out",str(folder/"view.html")]
    assert subprocess.run(cmd,capture_output=True).returncode==0 and page==(folder/"view.html").read_bytes()
    assert subprocess.run(cmd,capture_output=True).returncode==2
    rows = folder/"rows.jsonl"
    original = rows.read_bytes()
    lines = original.splitlines(keepends=True)
    index = next(i for i,line in enumerate(lines) if not json.loads(line)["metered"])
    for changes in [dict(metered=True),dict(tokens=0),dict(modelRequests=1),dict(clientOk=True)]:
        affected = json.loads(lines[index]) | changes
        rows.write_bytes(b"".join(lines[:index])+json.dumps(affected).encode()+b"\n"+b"".join(lines[index+1:]))
        reject(lambda:view.render(folder))
    rows.write_bytes(b"".join(lines[1:]))
    reject(lambda:view.render(folder))
    rows.write_bytes(original)
    sig = view.signatures(json.loads((folder/"contracts.json").read_bytes()))["k0000000000"]
    for expr in [PRIVATE,"api(left, end=right) # comment","api(left, end=x())","api(left, end=left)",
                 "api(left, end=right.x)","api(start=left, start=right)","api(left, right)"]:
        reject(lambda:view.bind(expr,["left","right"],sig))
    reject(lambda:view.parse(b'{"x":1,"x":2}'))
    (folder/"incomplete.json").write_bytes(b'{"decision":"hold","reason":"unknown_usage","unmetered":0}')
    reject(lambda:view.render(folder))
    print("Synthetic stop receipt, 1,536 allocations, withheld totals, unsafe input and overwrite checks passed.")
    return folder/"view.html"


def browser_check(path, synthetic, source):
    from playwright.sync_api import sync_playwright
    rows=[json.loads(line) for line in (source/"rows.jsonl").read_bytes().splitlines()]
    gaps=[r for r in rows if not r["metered"]]
    with sync_playwright() as pw:
        browser=pw.chromium.launch(channel="msedge",headless=True,args=["--disable-background-networking",
            "--disable-sync","--disable-extensions","--no-first-run","--disable-component-update",
            "--host-resolver-rules=MAP * ~NOTFOUND"])
        ctx=browser.new_context(offline=True,service_workers="block",viewport=dict(width=1360,height=940))
        page=ctx.new_page()
        errors,requests=[],[]
        page.on("pageerror",lambda e:errors.append(str(e)))
        page.on("console",lambda m:errors.append(m.text) if m.type=="error" else None)
        page.on("request",lambda r:requests.append(r.resource_type) if r.url!=path.as_uri() else None)
        page.set_default_timeout(3500)
        page.goto(path.as_uri())
        assert not errors,errors
        assert page.locator("#sample").is_visible() is synthetic
        assert page.locator(".jump").count()==2 and "HOLD" in page.inner_text(".hero")
        assert "1,536" in page.inner_text("#population") and page.locator("#task option").count()==32
        ok=sum(r["passed"] for r in rows)
        assert f"{len(rows)-ok:,}" in page.inner_text("#distinction")
        assert page.locator("#outcomes b").all_text_contents()==list(map(str,[
            ok,sum(r["wrongAction"] for r in rows),sum(not r["applied"] for r in rows)]))
        def layout():
            assert page.evaluate("document.documentElement.scrollWidth<=innerWidth"),page.viewport_size
            wide=page.evaluate("""[...document.querySelectorAll('div,b,th,td,span,pre,button,code,small')]
               .filter(e=>e.clientWidth && e.scrollWidth>e.clientWidth+1)
               .map(e=>[e.tagName,e.className,e.clientWidth,e.scrollWidth])""")
            assert not wide,(page.viewport_size,wide[:6])
        page.locator("#sources summary").click()
        expected=[]
        for g,a in product(view.GOALS,("guarded","current")):
            group=[r for r in rows if r["goal"]==g and r["arm"]==a and not r["hint"]]
            expected.append(str(sum(r["passed"] for r in group))+" / "+str(len(group)))
        assert page.locator("#highlights .hrow b").all_text_contents()==expected
        assert page.locator("#client").input_value()=="codex" and page.locator("#hint").input_value()=="0"
        assert page.locator("#arm").input_value()=="guarded"
        for width in (1360,1024,921,851,768,610,510,390,320):
            page.set_viewport_size(dict(width=width,height=940))
            for tab in ("result","unapplied","evidence","usage"):
                page.click("#"+tab)
                layout()
        page.set_viewport_size(dict(width=1360,height=940))
        for j,r in enumerate(gaps):
            assert f"P{r['pair']:03d}" in page.locator(".jump").nth(j).inner_text()
            page.locator(".jump").nth(j).click()
            assert page.locator("#arm").input_value()==r["arm"]
            assert r["repo"] in page.inner_text("#identity") and str(r["seed"]) in page.inner_text("#identity")
            assert "第 2 轮用量未知" in page.inner_text("#cards .swap")
            assert page.locator("#tables .swap .unknown").count()==6
            assert page.locator("#tables .keep .unknown").count()==0
            assert page.locator("#tables .swap .chosen td").all_text_contents()==["31","1","—","—","—"]
            assert "共 " not in page.inner_text("#cards .swap")
        for client,hint in product(("codex","opencode"),("0","1")):
            page.select_option("#client",client)
            page.select_option("#hint",hint)
            page.select_option("#goal","both")
            n=6 if client=="opencode" and hint=="1" else 0
            assert page.locator("td.unknown").count()==n
            for goal,a in product(view.GOALS,view.ARMS):
                cell=[r for r in rows if r["client"]==client and int(r["hint"])==int(hint)
                      and r["goal"]==goal and r["arm"]==a]
                assert len(cell)==32
                values=page.locator("#tables ."+goal+" tr[data-arm='"+a+"'] td").all_text_contents()
                if all(r["metered"] for r in cell):
                    assert values==["32","0"]+[str(sum(r[k] for r in cell)) for k in ("inputTokens","outputTokens","tokens")]
                else:
                    assert values==["31","1","—","—","—"]
            for arm,goal in product(view.ARMS,("both","keep","swap")):
                page.select_option("#arm",arm)
                page.select_option("#goal",goal)
                assert page.locator("#cards .panel").count()==(2 if goal=="both" else 1)
                assert page.locator("#task option").count()==32
                assert page.locator("#tables .chosen").count()==(2 if goal=="both" else 1)
        page.click("#reset")
        page.select_option("#filter",label="缺计量")
        assert page.inner_text("#index")=="1 / 1" and page.locator("#next").is_disabled()
        page.select_option("#client","codex")
        assert page.locator("#empty").is_visible() and page.locator("#task").is_disabled()
        page.click("#reset")
        page.select_option("#task",index=0)
        page.click("#next")
        assert page.inner_text("#index")=="2 / 32"
        page.click("#prev")
        assert page.locator("#prev").is_disabled()
        page.locator("#tables .keep tr[data-arm='guarded'] button").click()
        assert page.locator("#arm").input_value()=="guarded"
        assert not requests and not errors,(requests,errors)
        browser.close()
    print("Offline Edge passed:", "synthetic" if synthetic else "observed", "9 widths, 72 selections, missing cells and both direct links.")


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--browser",action="store_true")
    parser.add_argument("--input",type=Path,help="Optionally test a separate approved stopped-run directory")
    args=parser.parse_args()
    if not __debug__ or args.input and not args.browser:
        parser.error("assertions required, --input is for --browser only")
    with TemporaryDirectory(dir=HERE) as tmp:
        root=Path(tmp)
        os.environ.update(TEMP=tmp,TMP=tmp,TMPDIR=tmp)
        path=regression(root)
        if args.browser:
            browser_check(path,True,root)
            if args.input:
                observed=root/"observed.html"
                observed.write_bytes(view.render(args.input))
                browser_check(observed,False,args.input)


if __name__=="__main__":
    main()

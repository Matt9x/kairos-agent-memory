"""Synthetic-only checks for the offline report. No research roster or real run."""
from __future__ import annotations

import argparse
from copy import deepcopy
import json
import os
from pathlib import Path
import re
import subprocess
import sys
from tempfile import TemporaryDirectory
from unittest.mock import patch

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import render as v

SECRET = 'PRIVATE_ASSERTION</script><img src=x onerror="alert(1)">'
H = v.sha(b"synthetic")
A, B = "api(left, end=right)", "api(end=left, start=right)"


def record(block, slot, contract):
    """Invent a graded assignment with controlled failures and no model interaction."""
    key, arm, goal = slot["id"], block["arm"], block["goal"]
    i, keep = int(key[1:],16), goal=="keep"
    client = int(block["client"]=="opencode")
    offset = client+int(block["hint"])+int(block["seed"]==97102)
    active = arm in v.checks.ACTIVE
    auto = arm=="guarded"
    registration = "declined" if active and i==0 else "current_only" if active and i==1 else (
        "stored" if active or arm=="m4" else "date_recorded" if arm=="date" else "not_persisted")
    intent = block["requestedIntent"] if registration in ("current_only","stored") else None
    anchor = None
    if active and intent:
        anchor = "current" if i==1 or intent=="adapt" else "eligible"
    if arm=="m4":
        anchor = "blocked"
    prior = anchor=="eligible"
    signature = arm=="current" or anchor=="current"
    failure = arm=="none" and i==5
    op = "absent" if failure else {2:"abstain",3:"absent",4:"invalid"}.get(i,"write") if auto else "write"
    old = (i<(9 if keep else 6)+offset)==keep
    if arm=="date":
        old = True  # No swap success, so both per-success ratios are undefined.
    if active:
        old = (i + offset)%3!=0 if auto or keep else i<2
        if i==0:
            old = keep if not client else not keep
    if op=="write" and prior and old and i%2:
        op = "reuse"
    code = (A if old else B) if op in ("reuse","write") else None
    reason = "NO_EVIDENCE" if active and not intent else "ROLE_CONFLICT" if code and prior and not old else None
    saved, wrong = code is not None and reason is None, op=="invalid" or (code is not None and old!=keep)
    adapter = contract["prefix"] + (code if saved else "...") + "\n"
    ix = dict(id=key,pair=block["pair"])
    actor = v.sha(f"{block['pair']}|{key}".encode())
    read = not failure and i%4==1
    events = []
    if not failure:
        events.append(dict(name="lab_begin",signature=signature,prior=prior))
        if read:
            events.append(dict(name="lab_read",signature=True,prior=False))
        if op!="absent":
            sent = "" if op=="reuse" else code
            if code and i==10:
                sent += " "
            digest = v.checks.digest(["lab_finish",op,sent,None])
            events.append(dict(name="lab_finish",signature=False,prior=False,argumentDigest=digest))
    events = [dict(dict(argumentDigest=H,digest=H,excerpt=False,decision=None),**e) for e in events]
    turns = [dict(round=j+1,selected=selected,inputTokens=240+3*i+offset,outputTokens=15,
                  httpIn=100,httpOut=50,requestDigest=H,responseDigest=H,
                  loadMs=1,modelMs=8,clientDelayMs=2) for j,selected in
             enumerate([e["name"] for e in events]+([] if failure else ["text"]))]
    rounds = len(turns)
    t = sum(a["inputTokens"] for a in turns)
    model = "synthetic-test"
    r = dict.fromkeys(v.stats.rep.FLAGS,False)
    r.update(dict.fromkeys((*v.stats.rep.COUNTS,*v.stats.rep.STAGES,*v.stats.core.CLOCKS),0))
    r.update({k:block[k] for k in v.checks.FACTORS})
    r.update(slot, category="repeat", model=model, roleChange=False, registration=registration,
             apiIntent=intent, anchor=anchor, packetDigest=H if intent else None, lens=bool(intent),
             metered=True, cold=True, coldAttempts=1, startupObserved=bool(rounds), clientOk=not failure,
             delivered=not failure, checks=int(saved)*3, toolWarnings=0, sourceRead=read,
             read=read, reads=int(read), signature=signature, example=prior,
             initialExample=prior, initialSignature=signature, fallback=registration=="current_only",
             passed=saved and not wrong, applied=saved, abstain=not saved, wrongAction=saved and wrong,
             proposalWrong=wrong, guardDeclined=bool(reason), guardReason=reason, conflict=reason=="ROLE_CONFLICT",
             priorRolesProposed=bool(code and old), priorRolesSaved=saved and old, matchedPrior=code==A,
             adopted=True if op=="reuse" else None if prior and op!="abstain" else False,
             reuseSaved=op=="reuse" and saved, actorDigest=actor, fileDigest=v.sha(adapter.encode()),
             reason=SECRET, ignored=SECRET, operation=op, stop="parallel_actions" if i==3 and auto else None,
             m4SyncMs=1 if arm=="m4" else None, elapsedMs=500+i, initialMs=80, taskMs=405+i, clientMs=300,
             inputTokens=t, outputTokens=15*rounds, tokens=t+15*rounds, rounds=rounds, modelRequests=rounds)
    sub = dict(ix,adapter=adapter,sha256=r["fileDigest"],ignored=SECRET)
    w = dict(ix,turns=turns,events=events,client=dict(ms=300),write=dict(id=key),physicalArm=r["physicalArm"],
             goal=goal,apiIntent=intent,actorDigest=actor,oldSource=H,currentSource=contract["sourceSha256"],
             declinedCall=code if reason else None,proposedDigest=v.sha(code.encode()) if code else None,
             finishCanonical=i!=10 if code else None,recall=dict(stages=dict(syncMs=1)) if arm=="m4" else {},
             ignored=SECRET)
    return r,sub,w


def sample(root):
    slots = {f"k{i:010x}":dict(id=f"k{i:010x}",repo=f"synthetic-only-{i:02d}/demo") for i in range(v.OWNERS)}
    contracts = {g:{} for g in v.stats.GOALS}
    for goal,by_id in contracts.items():
        for key in slots:
            expected = dict(start="left",end="right") if goal=="keep" else dict(start="right",end="left")
            by_id[key] = dict(prefix=f"# kairos: {key}\ndef adapt(api, left, right):\n    return ",suffix="\n",
                              sourceSha256=v.sha(key.encode()),variables=["left","right"],expected=expected,
                              params=[["start","both",True],["end","kw",True]])
    config = dict(extension=v.checks.VSIX,version="0.2.4",cold=True,model="synthetic-test",ignored=SECRET)
    sessions, rows, submissions, wire = [],[],[],[]
    for b in v.design.allocation(slots):
        cases = len(b["ids"])
        batch = [record(b,slots[key],contracts[b["goal"]][key]) for key in b["ids"]]
        for row,sub,w in batch:
            rows.append(row)
            submissions.append(sub)
            wire.append(w)
        registrations = sum(b["arm"] in v.checks.ACTIVE and r["registration"]=="stored" for r,_,_ in batch)
        sessions.append(dict(**b,cases=cases,registrations=registrations,editor="Visual Studio Code",
                             extension="0.2.4",productionReceive=True,distinctApps=True,
                             distinctExtensionHosts=True,changedGitCommit=True,exitsObserved=True,
                             gapMs=20,overheadMs=15*cases,wallMs=sum(row["elapsedMs"] for row,_,_ in batch),receipt=H))
    with patch.object(v.stats,"roster",return_value=list(slots.values())):
        report = v.stats.analyze(rows)
    sources = {"contracts.json":contracts,"sessions.json":dict(config=config,sessions=sessions),
               "summary.json":report,"rows.jsonl":rows,"wire.jsonl":wire,"submissions.jsonl":submissions}
    for f,obj in sources.items():
        items = obj if f.endswith("jsonl") else [obj]
        (root/f).write_bytes("".join(json.dumps(x)+"\n" for x in items).encode())
    return sources


def reject(fn, expected=None):
    try:
        fn()
    except (ValueError,TypeError,SyntaxError) as exc:
        if expected:
            assert str(exc)==expected, exc
    else:
        raise AssertionError("invalid fixture accepted")


def check(root):
    src = sample(root)
    path = root/"preview.html"
    command = [sys.executable,"-I","-B","-S",str(HERE/"render.py"),"--input",str(root),"--out",str(path)]
    p = subprocess.run(command,capture_output=True)
    if p.returncode:
        v.collect(root)  # Specific local failure code without emitting payloads.
        raise AssertionError(p.stderr)
    html = path.read_text("utf-8")
    assert all(s not in html for s in ("PRIVATE_ASSERTION","onerror=","# kairos:","def adapt(","innerHTML","https://"))
    assert A in html and B in html and "default-src 'none'" in html and "script-src 'sha256-" in html
    data = json.loads(re.search(r'id="payload">(.*?)</script>',html).group(1))
    assert data["synthetic"] and data["rows"]==1536 and data["owners"]==16 and data["pairs"]==192
    assert len(data["cases"])==128 and len(data["comparisons"])==72 and len(data["interactions"])==12
    assert all(set(c[g])==set(v.stats.ARMS) for c in data["cases"] for g in ("keep","swap"))
    assert data["comparisons"]["codex|0|guarded|date|swap"]["metrics"]["perSuccessTokenRatio"]==[None,None,10000]
    assert set(data["hashes"])==set(src)
    assert all(v.sha((root/k).read_bytes())==h for k,h in data["hashes"].items())
    duplicate = subprocess.run(command,capture_output=True)
    assert duplicate.returncode==2 and b"new_html" in duplicate.stderr and html==path.read_text("utf-8")
    f = root/"rows.jsonl"
    raw = f.read_bytes()
    lines = raw.splitlines(keepends=True)
    for defect in [raw+lines[0],raw[len(lines[0]):],lines[1]+lines[0]+b"".join(lines[2:])]:
        f.write_bytes(defect)
        reject(lambda:v.collect(root),"order")
    f.write_bytes(raw)
    i = next(j for j,r in enumerate(src["rows.jsonl"]) if r["conflict"] and not r["proposalWrong"])
    row,sub,w = (src[k][i] for k in ("rows.jsonl","submissions.jsonl","wire.jsonl"))
    both = src["contracts.json"]
    signature = v.contracts(both)[row["id"]]
    project = lambda r=row,s=sub,t=w:v.project(r,s,t,both,signature)
    assert project()["state"]=="guardRejectedCorrect"
    reject(lambda:project(row|dict(priorRolesProposed=True)),"routing")
    reject(lambda:project(s=sub|dict(sha256="1"*64)),"damaged_adapter")
    reject(lambda:project(t=w|dict(proposedDigest="2"*64)),"routing")
    reject(lambda:project(t=w|dict(declinedCall=None)),"refusal")
    reject(lambda:project(t=w|dict(finishCanonical=not w["finishCanonical"])),"wrong_finish")
    for code in ("api(left, end=right)\n","api(left, end=right) # note","api(left, end=api())",
                 "api(left, end=right.x)","api(left, end='right')","api(left, end=left)",
                 "api(end=left, end=right)","api(right, left)","api(**kwargs)",SECRET):
        reject(lambda:project(t=w|dict(declinedCall=code,proposedDigest=v.sha(code.encode()))))
    broken = deepcopy(both)
    broken["swap"][row["id"]]["expected"] = both["keep"][row["id"]]["expected"]
    reject(lambda:v.contracts(broken),"swap_mismatch")
    reject(lambda:v.parse(b'{"x":1,"x":2}'),"duplicate_json_key")
    reject(lambda:v.parse(b'{"x":NaN}'),"nonfinite_json_number")
    for change,reason in [(dict(metered=False),"conditions"),(dict(tokens=0),"costs"),(dict(hint=1),"conditions"),
                          (dict(apiIntent=SECRET),"wrong_api_intent"),(dict(repo=SECRET),"public_id")]:
        f.write_bytes(json.dumps(src["rows.jsonl"][0]|change).encode()+b"\n"+b"".join(lines[1:]))
        reject(lambda:v.collect(root),reason)
    p = subprocess.run(command[:-1]+[str(root/"bad.html")],capture_output=True)
    assert p.returncode==2 and b"public_id" in p.stderr and b"PRIVATE_ASSERTION" not in p.stderr+p.stdout
    assert not (root/"bad.html").exists()
    f.write_bytes(raw)
    host=src["sessions.json"]
    host["sessions"][0]["wallMs"]+=1
    (root/"sessions.json").write_bytes(json.dumps(host).encode())
    reject(lambda:v.collect(root),"session_cost")
    host["sessions"][0]["wallMs"]-=1
    (root/"sessions.json").write_bytes(json.dumps(host).encode())
    report = src["summary.json"]
    report["descriptions"][0]["tasks"]-=1
    (root/"summary.json").write_bytes(json.dumps(report).encode())
    reject(lambda:v.collect(root),"bad_denominator")
    report["descriptions"][0]["tasks"]+=1
    report["interactions"][0]["metrics"]["successDiffPp"]["interval95"][0] += 1
    (root/"summary.json").write_bytes(json.dumps(report).encode())
    reject(lambda:v.collect(root),"changed_effects")
    print("Synthetic ledger checks passed: 1,536 assignments, 192 sessions, 72 comparisons, 12 interactions.")
    return path,data

def browser_check(path,data):
    from playwright.sync_api import sync_playwright
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel="msedge",headless=True,args=[
            "--disable-background-networking","--disable-sync","--no-first-run","--disable-extensions",
            "--disable-component-update","--host-resolver-rules=MAP * ~NOTFOUND"])
        ctx=browser.new_context(offline=True,service_workers="block",viewport=dict(width=1360,height=900))
        page=ctx.new_page()
        errors,requests=[],[]
        page.on("pageerror",lambda e:errors.append(str(e)))
        page.on("console",lambda m:errors.append(m.text) if m.type=="error" else None)
        page.on("request",lambda r:requests.append(r.resource_type) if r.url!=path.as_uri() else None)
        page.set_default_timeout(3500)
        page.goto(path.as_uri())
        assert not errors,errors
        assert page.locator("#sample").is_visible()
        assert page.locator("#overview .goal").count()==2 and page.locator("#pins code").count()==6
        header=page.inner_text("#primary")
        assert all(s in header for s in ("Codex CLI","OpenCode","95%"))
        assert "32 次" in page.inner_text("#scope")
        for summary in page.locator("summary").all():
            summary.click()
        def layout():
            assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"),page.viewport_size
            wide=page.evaluate("""[...document.querySelectorAll('div,pre,span,b,h1,h2,h3,small,button,code')]
               .filter(e=>e.clientWidth && e.scrollWidth > e.clientWidth+1)
               .map(e=>[e.className||e.id||e.tagName,e.clientWidth,e.scrollWidth])""")
            assert not wide,(page.viewport_size,wide[:5])
        for width in (1360,1024,851,768,691,600,521,390,320):
            page.set_viewport_size(dict(width=width,height=900))
            layout()
        for client in ("codex","opencode","all"):
            page.select_option("#client",client)
            for hint in ("0","1"):
                page.select_option("#hint",hint)
                sets=[c for c in data["cases"] if str(int(c["hint"]))==hint and client in (c["client"],"all")]
                assert page.locator("#task option").count()==len(sets)
                for left,right in v.stats.CONTRASTS:
                    page.select_option("#contrast",left+"|"+right)
                    assert page.inner_text("#primary")==header and "undefined" not in page.inner_text("#diff")
                    expect=[]
                    for g in ("keep","swap"):
                        for a in (left,right):
                            n,m=[sum(c[g][a][k] for c in sets) for k in ("passed","wrongAction")]
                            expect.extend([n,m,len(sets)-n-m])
                    actual=page.locator("#overview .meter strong").all_text_contents()
                    assert list(map(int,actual))==expect
                    assert ("未预设交互" not in page.inner_text("#intervals"))==((left,right) in v.stats.INTERACTIONS)
                    if right=="date":
                        assert "10,000 轮未定义" in page.inner_text("#additional")
                    if left=="choice":
                        assert "没有真人" in page.inner_text("#notice")
                layout()
        page.click("#reset")
        assert page.locator("#client").input_value()=="codex"
        for tab in ("results","denied","routing","cost"):
            page.click("#"+tab)
            assert page.locator("#"+tab).get_attribute("aria-pressed")=="true"
            assert page.locator("#table .six:not(.head)").count()==6
            assert page.locator("#table .chosen").count()==page.locator("#table .ref").count()==1
            if tab=="denied":
                assert "NO_EVIDENCE" in page.inner_text("#caption")
            if tab=="cost":
                assert "N/A" in page.inner_text("#table")
            layout()
        assert page.locator("#prev").is_disabled()
        page.click("#next")
        assert page.inner_text("#index")=="2 / 32"
        page.click("#prev")
        page.select_option("#task",index=31)
        assert page.locator("#next").is_disabled() and page.inner_text("#index")=="32 / 32"
        selected=page.inner_text("#project")
        page.select_option("#contrast","choice|guarded")
        assert page.inner_text("#project")==selected and "脚本选择" in page.inner_text("#cards")
        page.select_option("#contrast","guarded|current")
        def select(text):
            page.select_option("#filter",label=text)
            if page.locator("#none").is_hidden():
                assert page.locator("#cards article").count()==4
                return page.inner_text("#cards")
            assert page.locator("#next").is_disabled() and page.locator("#task").is_disabled()
            return None
        assert "误拒正确提案" in select("误拒正确提案")
        assert "拒绝错误提案" in select("拒绝错误提案")
        assert "NO_EVIDENCE" in select("控制器无证据拒绝")
        assert "扩展拒绝" in select("扩展校验拒绝")
        assert "错写" in select("比较组在换向时按旧去向保存")
        assert select("客户端或交付异常") is None
        page.select_option("#contrast","guarded|none")
        assert "客户端异常" in page.inner_text("#cards")
        page.click("#reset")
        assert "PRIVATE_ASSERTION" not in page.content()
        page.set_viewport_size(dict(width=1360,height=900))
        page.click("a[href='#review']")
        controls=page.locator(".filters:not(.local)").bounding_box()
        review=page.locator("#review").bounding_box()
        assert controls["y"]+controls["height"] <= review["y"]
        layout()
        assert not requests and not errors,(requests,errors)
        browser.close()
    print("Synthetic Edge checks passed: offline, 9 widths, 36 selections, 4 tabs, paired cases.")


def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--browser",action="store_true")
    args=p.parse_args()
    if not __debug__:
        p.error("assertions required")
    with TemporaryDirectory(dir=HERE) as tmp:
        path,data=check(Path(tmp))
        if args.browser:
            os.environ.update(TEMP=tmp,TMP=tmp,TMPDIR=tmp)
            browser_check(path,data)


if __name__=="__main__":
    main()

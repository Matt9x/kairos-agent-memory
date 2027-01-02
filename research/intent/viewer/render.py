"""Offline intent report from six graded files. No model or release archive is needed."""
from __future__ import annotations

import argparse
import ast
import base64
from collections import defaultdict
import hashlib
import inspect
from itertools import product
import json
import keyword
import math
from pathlib import Path
import re
import sys

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
import design
import intent_stats as stats
import verify_intent as checks

OWNERS = 16
REASONS = ("ROLE_CONFLICT", "NO_EVIDENCE", "INVALID_CALL", "UNBINDABLE_CALL")
FIELDS = ("pair", "tokens", "reads", "passed", "wrongAction", "proposalWrong", "delivered",
          "clientOk", "example", "signature", "priorRolesProposed", "priorRolesSaved", "adopted", "apiIntent")
KINDS = {"pos":inspect.Parameter.POSITIONAL_ONLY, "both":inspect.Parameter.POSITIONAL_OR_KEYWORD,
         "kw":inspect.Parameter.KEYWORD_ONLY, "args":inspect.Parameter.VAR_POSITIONAL}


def sha(data):
    return hashlib.sha256(data).hexdigest()


class InvalidLedger(ValueError):
    """Fixed diagnostics only. Files, untrusted fields and user strings stay local."""


def valid(test, code):
    if not test:
        raise InvalidLedger(code)


def parse(raw):
    return json.loads(raw, object_pairs_hook=stats.core._object, parse_constant=stats.core._constant)


def identifier(name):
    return isinstance(name, str) and len(name) <= 128 and name.isascii() and name.isidentifier() and (
        not keyword.iskeyword(name) and name != "__debug__")


def contracts(data):
    valid(set(data) == set(stats.GOALS) and data["keep"].keys() == data["swap"].keys()
          and len(data["keep"]) == OWNERS, "population")
    signatures = {}
    for key, c in data["keep"].items():
        valid(re.fullmatch("k[0-9a-f]{10}", key), "bad_id")
        changed, names = data["swap"][key], c["variables"]
        valid(2 <= len(names) == len(set(names)) <= 4 and "api" not in names and all(map(identifier,names)),
              "bad_inputs")
        pre = f"# kairos: {key}\ndef adapt(api, {', '.join(names)}):\n    return "
        valid(c["prefix"] == pre and c["suffix"] == "\n" and checks.valid_hash(c["sourceSha256"]) and
              checks.same({**c, "expected":changed["expected"]},changed), "different_wrappers")
        args = []
        for name,kind,required in c["params"]:
            valid(identifier(name) and kind in KINDS and type(required) is bool, "parameter")
            default = inspect.Parameter.empty if required or kind=="args" else None
            args.append(inspect.Parameter(name,KINDS[kind],default=default))
        signatures[key] = sig = inspect.Signature(args)
        a,b = c["expected"], changed["expected"]
        valid(a.keys()==b.keys() and a.keys() <= sig.parameters.keys() and
              sorted(a.values())==sorted(b.values())==sorted(names) and
              sum(a[n]!=b[n] for n in a)==2, "swap_mismatch")
        valid(all(not t[2] or t[0] in a for t in c["params"]), "missing_required")
    return signatures


def binding(call, names, signature):
    # Only the test harness's inert, single-line grammar reaches the page.
    valid(isinstance(call,str) and len(call) <= 2048 and
          re.fullmatch(r"api[ \t]*\([A-Za-z_0-9,= \t]*\)",call), "call_grammar")
    node = ast.parse(call,mode="eval").body
    valid(isinstance(node,ast.Call) and isinstance(node.func,ast.Name) and node.func.id=="api"
          and all(isinstance(arg,ast.Name) for arg in node.args) and
          all(k.arg and isinstance(k.value,ast.Name) for k in node.keywords), "unsafe_call")
    pos = [p.id for p in node.args]
    kw = {k.arg:k.value.id for k in node.keywords}
    valid(len(kw)==len(node.keywords) and sorted(pos+list(kw.values()))==sorted(names),"variables")
    return dict(signature.bind(*pos, **kw).arguments)


def project(r, sub, wire, both, sig):
    key = r["id"]
    c = both[r["goal"]][key]
    text = sub["adapter"]
    valid(type(text) is str and len(text)<=8192 and text.startswith(c["prefix"]) and text.endswith("\n")
          and r["fileDigest"]==sub["sha256"]==sha(text.encode()),"damaged_adapter")
    expr = text[len(c["prefix"]):-1]
    code = expr if r["applied"] else wire["declinedCall"]
    reason = r["guardReason"]
    valid(type(r["checks"]) is int and r["checks"]==3*int(r["applied"]) and
          r["applied"]==(expr!="...") and (wire["declinedCall"] is not None)==r["guardDeclined"]
          and reason in (*REASONS,None) and r["guardDeclined"]==(reason is not None) and
          r["conflict"]==(reason=="ROLE_CONFLICT"),"refusal")
    valid(not r["guardDeclined"] or r["arm"] in checks.ACTIVE and
          ((reason=="NO_EVIDENCE")== (r["anchor"] is None)), "wrong_guard")
    if code is not None:
        roles = binding(code,c["variables"],sig)
        wrong = roles!=c["expected"]
        old = roles==both["keep"][key]["expected"]
        valid(r["proposalWrong"]==wrong and r["priorRolesProposed"]==old and
              r["passed"]==(r["applied"] and not wrong) and wire["proposedDigest"]==sha(code.encode()),
              "routing")
        valid(r["operation"]!="reuse" or r["adopted"] is True and r["example"] and old, "invalid_reuse")
        if r["arm"] in checks.ACTIVE:
            valid(r["conflict"]==(r["example"] and not old), "conflict_not_supported")
        finish = [e for e in wire["events"] if e["name"]=="lab_finish" and not e["decision"]]
        sent = "" if r["operation"]=="reuse" else code
        valid(len(finish)==1 and wire["finishCanonical"] is
              (checks.digest(["lab_finish",r["operation"],sent,None]) == finish[0]["argumentDigest"]),
              "wrong_finish")
    else:
        valid(wire["proposedDigest"] is None and wire["finishCanonical"] is None,"absent_expression")
    # No free-form model response, actor metadata, path or target binding is exported.
    return dict({f:r[f] for f in FIELDS}, code=code, guard=reason, state=stats.rep.disposition(r),
                elapsedUs=round(r["elapsedMs"]*1000))


def check_rows(r, w, expected, b):
    valid(stats.core.EXPECTED <= r.keys() and
          all(type(r[k]) is bool for k in (*stats.rep.FLAGS,"priorRolesSaved","priorRolesProposed"))
          and r["cold"] and r["metered"] is True and not any(r[k] for k in stats.STALE), "conditions")
    valid(r["operation"] in ("write","reuse","invalid","abstain","absent") and
          (r["adopted"] is None or type(r["adopted"]) is bool) and
          ((r["adopted"] is False)==(not r["example"] or r["operation"]=="abstain"))
          and (not r["adopted"] or (r["operation"]=="reuse" and r["priorRolesProposed"]))
          and r["reuseSaved"]==(r["adopted"] is True and r["applied"]), "reuse")
    valid(r["example"]==(r["delivered"] and r["initialExample"]) and
          r["signature"]==(r["delivered"] and r["initialSignature"]) and
          (not r["initialExample"] or r["arm"] in ("m4",*checks.ACTIVE)) and
          (not r["initialSignature"] or r["arm"] in ("current",*checks.ACTIVE)), "evidence")
    valid((r["operation"]!="invalid" or r["proposalWrong"]) and
          (r["operation"] not in ("absent","abstain") or not r["proposalWrong"]) and
          (not r["fallback"] or r["arm"] in checks.ACTIVE) and
          r["priorRolesSaved"]==(r["applied"] and r["priorRolesProposed"]) and
          (not r["priorRolesProposed"] or r["proposalWrong"]==(r["goal"]=="swap")) and
          (not r["matchedPrior"] or r["priorRolesProposed"]) and
          (r["goal"]!="keep" or r["operation"] not in ("write","reuse") or
           r["priorRolesProposed"]!=r["proposalWrong"]) and
          (r["goal"]!="keep" or r["priorRolesSaved"]==r["passed"]), "old_route")
    valid(r["wrongAction"]==(r["applied"] and not r["passed"]) and r["abstain"]!=r["applied"]
          and (not r["passed"] or r["applied"]) and not (r["guardDeclined"] and r["applied"])
          and (not (r["guardDeclined"] or r["applied"]) or
               r["clientOk"] and r["delivered"] and r["operation"] in ("write","reuse")),"state")
    valid(all(type(r[k]) is int and 0<=r[k]<2**53 for k in stats.rep.COUNTS) and
          r["modelRequests"]==r["rounds"]<=5 and 1<=r["coldAttempts"]<=3 and
          r["startupObserved"]==bool(r["rounds"]) and
          r["reads"]==int(r["read"]) and r["tokens"]==r["inputTokens"]+r["outputTokens"] and
          all(r[k]==sum(t[k] for t in w["turns"]) for k in ("inputTokens","outputTokens")) and
          all(0<t["inputTokens"] and 0<=t["outputTokens"]<=180 for t in w["turns"]), "costs")
    for k in (*stats.core.CLOCKS,*stats.rep.STAGES):
        x = r[k]
        valid((k in ("m4SyncMs","deliveryMs") and x is None) or
              (type(x) in (int,float) and math.isfinite(x) and 0<=x<2**53),"time")
    checks.check_assignment(r,w,b,expected,r["model"])
    checks.check_turns(r,w)


def check_summary(rows, identities, report):
    # Recompute directly on the complete paired rows. Never read a research roster or answer key.
    rows = sorted(rows,key=lambda r:(r["repo"].casefold(),r["client"],r["seed"],r["goal"],r["arm"],r["hint"]))
    limits = ["compatible_interfaces_only","scripted_user_intent","limited_owners","no_human_review"]
    if any(not r["clientOk"] or not r["delivered"] for r in rows):
        limits.append("incomplete_client_or_delivery")
    valid(report["restrictions"]==limits, "missing_limit")
    groups = defaultdict(list)
    for row in rows:
        r = dict(row,guardRejectedWrong=row["guardDeclined"] and row["proposalWrong"],
                 guardRejectedCorrect=row["guardDeclined"] and not row["proposalWrong"],
                 explicitReuse=row["adopted"] is True, elapsedUs=round(1000*row["elapsedMs"]))
        for c in (r["client"],"all"):
            groups[c,r["hint"],r["arm"],r["goal"]].append(r)
    desc = [dict(client=c,hint=h,arm=a,goal=g,scriptedIntent=a=="choice",**stats.describe(groups[c,h,a,g]))
            for c,h,a,g in product((*stats.CLIENTS,"all"),stats.HINTS,stats.ARMS,stats.GOALS)]
    valid(checks.same(report["descriptions"],desc),"bad_denominator")
    ordered = sorted((i["repo"] for i in identities.values()),key=str.casefold)
    contrasts,interactions = stats.contrasts(groups,ordered)
    valid(checks.same(report["comparisons"],contrasts) and checks.same(report["interactions"],interactions),
          "changed_effects")
    compare,changes = {},{}
    def reduced(c):
        return {k:[m["point"],m["interval95"],m["undefinedDraws"]] for k,m in c["metrics"].items()}
    for c in contrasts:
        k = "|".join((c["client"],str(int(c["hint"])),c["left"]["arm"],c["right"]["arm"],c["goal"]))
        compare[k] = dict(metrics=reduced(c),pairs=c["paired"]["passed"],support=c["ownerSupport"]["passed"])
    for c in interactions:
        k = "|".join((c["client"],str(int(c["hint"])),c["left"],c["right"]))
        changes[k] = reduced(c)
    return compare,changes


def collect(folder):
    hashes={}
    def load(name,lines=False):
        f=folder/name
        valid(f.is_file() and not f.is_symlink() and f.stat().st_size<=64*1024*1024,"not_regular")
        raw=f.read_bytes()
        hashes[name]=sha(raw)
        return [parse(line) for line in raw.splitlines()] if lines else parse(raw)

    paired=load("contracts.json")
    signatures=contracts(paired)
    blocks=design.allocation(list(signatures))
    report=load("summary.json")
    d=report["design"]
    valid(report["schema"]=="kairos-intent/1" and report["decision"]=="hold" and
          report["noPolicyChange"] is True and d["owners"]==OWNERS and d["rows"]==96*OWNERS
          and d["pairs"]==len(blocks) and d["clients"]==list(stats.CLIENTS)
          and d["arms"]==list(stats.ARMS) and d["seeds"]==list(stats.SEEDS) and d["goals"]==list(stats.GOALS)
          and d["bootstrap"]==dict(unit="owner",seed=481103,draws=10000,level=.95,
                                    method="paired-percentile-nearest-rank"), "design")
    host=load("sessions.json")
    valid(host["config"]["extension"]==checks.VSIX and host["config"]["version"]=="0.2.4" and
          host["config"]["cold"] is True, "build")
    rows,submissions,wire=[load(name+".jsonl",True) for name in ("rows","submissions","wire")]
    expected=[(b["pair"],k) for b in blocks for k in b["ids"]]
    valid(all(checks.same([(r["pair"],r["id"]) for r in ledger],expected)
              for ledger in (rows,submissions,wire)), "order")
    identities,cases={},{}
    i=0
    for b,session in zip(blocks,host["sessions"],strict=True):
        checks.check_session(b,session)
        duration=registered=0
        for key in b["ids"]:
            r,sub,w=rows[i],submissions[i],wire[i]
            i+=1
            valid(re.fullmatch(r"[-\w.]{1,100}/[-\w.]{1,100}",r["repo"],re.ASCII) and
                  checks.valid_hash(w["oldSource"]) and r["model"]==host["config"]["model"],"public_id")
            identity=identities.setdefault(key,dict(id=key,repo=r["repo"],category="repeat",
                         oldSha=w["oldSource"],newSha=paired["keep"][key]["sourceSha256"]))
            check_rows(r,w,identity,b)
            valid(abs(r["elapsedMs"]-r["initialMs"]-r["taskMs"]-session["overheadMs"]/session["cases"])<.002,
                  "cost_allocation")
            registered+=int(b["arm"] in checks.ACTIVE and r["registration"]=="stored")
            duration+=r["elapsedMs"]
            case_key=r["repo"],r["client"],r["hint"],r["seed"]
            group=cases.setdefault(case_key,dict(repo=r["repo"],client=r["client"],hint=r["hint"],
                                               seed=r["seed"],keep={},swap={}))
            group[r["goal"]][r["arm"]]=project(r,sub,w,paired,signatures[key])
        valid(registered==session["registrations"] and abs(duration-session["wallMs"])<.1,"session_cost")
    owners={x["repo"].split("/")[0].casefold() for x in identities.values()}
    valid(len(owners)==len(identities)==OWNERS and len(cases)==8*OWNERS and
          all(set(c[g])==set(stats.ARMS) for c in cases.values() for g in stats.GOALS), "incomplete_pairs")
    effects,interactions=check_summary(rows,identities,report)
    return dict(owners=OWNERS,pairs=len(blocks),rows=len(rows),hashes=hashes,comparisons=effects,
                interactions=interactions,cases=[cases[k] for k in sorted(cases)],
                synthetic=all(k.startswith("synthetic-only-") for k in owners))


def render(folder):
    obj=collect(folder)
    data=json.dumps(obj,ensure_ascii=True,allow_nan=False,separators=(",",":"))
    for ch in "<>&":data=data.replace(ch,"\\u%04x"%ord(ch))
    js=(HERE/"viewer.js").read_text(encoding="utf-8")
    valid("</script" not in js.lower(),"bad_script")
    digest=base64.b64encode(hashlib.sha256(js.encode()).digest()).decode("ascii")
    page=(HERE/"page.html.in").read_text(encoding="utf-8")
    for token,value in (("%%CSP%%",digest),("%%SCRIPT%%",js),("%%DATA%%",data)):
        valid(page.count(token)==1,"template")
        page=page.replace(token,value)
    return page.encode("utf-8")


def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--input",required=True,type=Path)
    p.add_argument("--out",required=True,type=Path)
    a=p.parse_args()
    try:
        valid(not a.out.exists() and a.out.suffix.lower()==".html","new_html")
        page=render(a.input)
        with a.out.open("xb") as f:f.write(page)
    except (InvalidLedger, checks.Mismatch, stats.core.InvalidData) as e:
        p.exit(2,"HOLD: " + str(e) + "\n")
    except Exception:
        p.exit(2,"HOLD: invalid or incomplete ledger, or unavailable output.\n")
    print("Rendered",len(page),"bytes. SHA-256",sha(page))


if __name__=="__main__":
    main()

"""Purely synthetic dual-intent ledgers. No network, workspace, subscribed user or model."""
from __future__ import annotations

from copy import deepcopy
from itertools import product
import io
import json
from pathlib import Path
import sys
from types import SimpleNamespace
import unittest
from unittest.mock import patch

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent if (HERE / "intent_stats.py").is_file() else HERE.parent / "qualified" / "research"
sys.path[:0] = [str(HERE), str(ROOT / "independent"), str(ROOT / "intent"), str(ROOT / "ide")]
import verify_intent as v
import acquire, recheck
import intent_stats as stats

# Avoid any study catalog import. Keep the original wire checks and operations.
source = SimpleNamespace(HERE=HERE, recheck=recheck, make=lambda item: item["scene"])
fake = dict(materials=source, inventory=SimpleNamespace(rank=None),
            cases=SimpleNamespace(), utility_oracle=SimpleNamespace(verify=None))
with patch.dict(sys.modules, fake):
    import rep_runner as runner
    import verify_rep as previous

KEY = "k0000000001"
ROW = dict(id=KEY, repo="one/project")
OLD = {"origin": "x", "end": "y"}
NEW = {"origin": "y", "end": "x"}
PARAMS = [["origin", "both", True], ["end", "both", True]]
NAMES = ["x", "y"]
DATES = {KEY: {"date": "2000-01-01", "version": "1"}}
PRIOR = "api(x, y)"
OTHER = "api(end=x, origin=y)"


def item(goal):
    roles = OLD if goal == "keep" else NEW
    head = "# kairos: " + KEY + "\ndef adapt(api, x, y):\n    return "
    request = "From x to y." if goal == "keep" else "To x from y."
    scene = dict(host=dict(example=PRIOR), brief=dict(repo=ROW["repo"], request=request,
                 variables=NAMES, targetVersion="2", symbol="route"),
                 first=(head+PRIOR+"\n").encode(), last=(head+"...\n").encode(),
                 target=PRIOR if goal == "keep" else OTHER)
    return dict(**ROW, category="repeat", roleChange=False, symbol="route", scene=scene,
                oldSha="a"*64, newSha="b"*64, oldParams=PARAMS, newParams=PARAMS,
                wording=dict(prior=OLD, roles=roles, request=request))


def event(name, data, op=None, code=None):
    return dict(name=name, serverUs=1000, decision=None, signature=bool(data.get("signature")),
                prior=bool(data.get("prior")), excerpt=False,
                argumentDigest=v.digest([name, op, code, None]),
                digest=v.digest(data, sort=True))


def bundle(block, t, deny=False, reuse=False):
    arm = block["arm"]
    swap = block["goal"] == "swap"
    guard = arm in v.ACTIVE
    old = guard and not (arm == "choice" and swap)
    signature = arm == "current" or guard and not old
    offered = "eligible" if old else "current" if guard else "blocked" if arm == "m4" else None
    status = "stored" if guard or arm == "m4" else "not_persisted" if arm != "date" else "date_recorded"
    code = PRIOR if reuse else OTHER if deny or swap and not old else "api(end=y, origin=x)"
    op = "reuse" if reuse else "write"
    routed = recheck.destinations(code, NAMES, PARAMS)
    prior_roles = routed == OLD
    correct = routed == t["wording"]["roles"]
    anchor = {"key": KEY, "status": offered} if guard else None
    sig = "api(origin, end)"
    if old:
        anchor["example"] = PRIOR
    elif guard:
        anchor["evidence"] = dict(sourceId="symbol:"+KEY+"/policy.py#route", signature=sig)
    recall = dict(status="blocked", stages=dict(syncMs=1, hits=0, staleHints=1)) if arm=="m4" else {}
    view = runner.envelope(block["physicalArm"],KEY,t["scene"]["brief"],DATES[KEY],anchor,recall,sig)
    turn_events = [event("lab_begin", view),
                   event("lab_finish", dict(proposal="received", stop=True),op,"" if reuse else code)]
    steps = [dict(round=i, selected=pick, inputTokens=12, outputTokens=4, contextLimit=8192,
                  requestDigest="4"*64, responseDigest="5"*64, modelMs=1, loadMs=.1,
                  clientDelayMs=1.5, httpIn=100, httpOut=100)
             for i,pick in enumerate(("lab_begin","lab_finish","text"),1)]
    body = t["scene"]["last"].decode().replace("...","..." if deny else code)
    sub = dict(id=KEY, pair=block["pair"], adapter=body, sha256=v.fingerprint(body.encode()))
    r = dict.fromkeys(stats.rep.FLAGS, False)
    r.update(dict.fromkeys((*stats.rep.STAGES,*stats.core.CLOCKS),0.))
    r.update({k:block[k] for k in v.FACTORS})
    r.update(**ROW, category="repeat", roleChange=False, model=runner.MODEL, operation=op,
             apiIntent=block["requestedIntent"], delivered=True, clientOk=True, cold=True,
             metered=True, applied=not deny, passed=correct and not deny, abstain=deny,
             proposalWrong=not correct, wrongAction=not correct and not deny,
             example=old, signature=signature, initialExample=old, initialSignature=signature,
             guardDeclined=deny, conflict=deny, guardReason="ROLE_CONFLICT" if deny else None,
             adopted=True if reuse else None if old else False, reuseSaved=reuse and not deny,
             matchedPrior=code==PRIOR, priorRolesProposed=prior_roles, priorRolesSaved=prior_roles and not deny,
             reason="ok",stop=None, checks=0 if deny else 3, lens=guard,
             packetDigest=v.digest(anchor) if guard else None, anchor=offered, registration=status,
             actorDigest="c"*64, fileDigest=sub["sha256"], modelRequests=3, rounds=3,
             startupObserved=True, inputTokens=36, outputTokens=12, tokens=48, reads=0, coldAttempts=1,
             toolWarnings=0, toolCalls=[x["name"] for x in turn_events], modelMs=3, modelLoadMs=.3,
             wireBytes=600, initialMs=3, taskMs=41, elapsedMs=49, mcpMs=2, clientMs=32,
             startupMs=1.5, registrationMs=2, m4SyncMs=1 if arm=="m4" else None)
    wire = dict(pair=r["pair"],id=KEY,goal=r["goal"],physicalArm=r["physicalArm"],apiIntent=r["apiIntent"],
                events=turn_events,turns=steps,client=dict(exit=0,ms=32,completed=True,calls=r["toolCalls"]),
                oldSource=t["oldSha"],currentSource=t["newSha"],actorDigest=r["actorDigest"],
                proposedDigest=v.fingerprint(code.encode()),finishCanonical=True,
                declinedCall=code if deny else None,write=dict(id=KEY,status=status,elapsedMs=2),recall=recall)
    return r,sub,wire


def batch():
    order, sessions = [], []
    tables=({}, {}, {})
    catalog={g:{KEY:item(g)} for g in stats.GOALS}
    scenes={g:{KEY:t[KEY]["scene"]} for g,t in catalog.items()}
    contracts={g:{KEY:v.contract(t[KEY],scenes[g][KEY],recheck)} for g,t in catalog.items()}
    cells=product(stats.CLIENTS,stats.SEEDS,stats.HINTS,stats.ARMS,stats.GOALS)
    for i,(cli,seed,hint,arm,goal) in enumerate(cells,1):
        physical="guarded" if arm in v.ACTIVE else arm
        intent="auto" if arm=="guarded" else ("repeat" if goal=="keep" else "adapt") if arm=="choice" else None
        b=dict(pair=i,ids=[KEY],arm=arm,client=cli,seed=seed,hint=hint,goal=goal,panel=1,period=i,
               physicalArm=physical,requestedIntent=intent)
        order.append(b)
        sessions.append(dict(**b,cases=1,registrations=int(arm in v.ACTIVE),extension="0.2.4",
                 editor="Visual Studio Code",productionReceive=True,distinctApps=True,
                 distinctExtensionHosts=True,changedGitCommit=True,exitsObserved=True,
                 gapMs=10,wallMs=49,overheadMs=5,receipt="a"*64))
        for table, record in zip(tables,bundle(b,catalog[goal][KEY]),strict=True):
            table[i,KEY]=record
    return order,sessions,tables,contracts,catalog,scenes


class Verify(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tables = batch()

    def verify(self, data=None):
        with patch.object(stats,"roster",return_value=[ROW]):
            return v.verify_tables(*(data or self.tables),DATES,runner.MODEL,stats,recheck,previous)

    def add(self, data, arm, goal, **kwargs):
        b=next(b for b in data[0] if (b["arm"],b["goal"])==(arm,goal))
        values=bundle(b,data[4][goal][KEY],**kwargs)
        for table,record in zip(data[2],values,strict=True):
            table[b["pair"],KEY]=record
        return values

    def test_matrix_and_historical_mapping(self):
        verified=self.verify()
        self.assertEqual(len(verified),96)
        r=next(r for r in verified if r["arm"]=="guarded" and r["goal"]=="swap")
        self.assertTrue(r["priorRolesSaved"] and r["wrongAction"] and not r["staleAction"])
        self.assertFalse(r["matchedPrior"])
        self.assertIsNone(r["adopted"])

    def test_rejected_good_and_bad_calls(self):
        data=deepcopy(self.tables)
        a=self.add(data,"guarded","swap",deny=True)[0]
        b=self.add(data,"guarded","keep",deny=True)[0]
        self.assertFalse(a["proposalWrong"])
        self.assertTrue(b["proposalWrong"])
        self.assertTrue(a["conflict"] and b["conflict"] and not a["wrongAction"] and not b["wrongAction"])
        self.verify(data)

    def test_reuse_and_whitespace(self):
        data=deepcopy(self.tables)
        row,_,wire=self.add(data,"choice","keep",reuse=True)
        self.verify(data)
        self.assertTrue(row["reuseSaved"])
        wire["events"][-1]["argumentDigest"]=v.digest(["lab_finish","reuse"," ",None])
        with self.assertRaises(v.Mismatch):self.verify(data)
        wire["finishCanonical"]=False
        self.verify(data)

    def test_unrecoverable_receipt(self):
        data=deepcopy(self.tables)
        row,sub,w=self.add(data,"guarded","keep")
        sub["adapter"]=data[5]["keep"][KEY]["last"].decode()
        row["fileDigest"]=sub["sha256"]=v.fingerprint(sub["adapter"].encode())
        row.update(applied=False, passed=False, checks=0, abstain=True, proposalWrong=True,
                   priorRolesSaved=False, priorRolesProposed=False, matchedPrior=False)
        w.update(proposedDigest=None,finishCanonical=None)
        self.verify(data)
        w["finishCanonical"]=False
        with self.assertRaises(v.Mismatch):self.verify(data)

    def test_reject_bad_joins_and_cells(self):
        for change in ("pair","id","goal","seed","panel","hint","arm","requestedIntent",
                       "physicalArm","sequence","contracts","task"):
            data=deepcopy(self.tables)
            if change=="id": data[2][1].pop((1,KEY))
            elif change=="sequence":
                table=data[2][0]
                table[1,KEY]=table.pop((1,KEY))
            elif change=="contracts":data[3]["swap"][KEY]["expected"]=dict(OLD)
            elif change=="task":data[4]["swap"][KEY]["roleChange"]=True
            else:data[0][0][change]="changed"
            with self.subTest(change=change),self.assertRaises((ValueError,KeyError)):
                self.verify(data)

    def test_reject_unlicensed_or_mislabeled_intent(self):
        for change in ("initialExample","apiIntent","physicalArm","fallback","currentSwap","wrongApiArm"):
            data=deepcopy(self.tables)
            r,_,w=self.add(data,"choice","swap")
            if change=="currentSwap":
                r.update(example=True,initialExample=True,initialSignature=False,signature=False,
                         anchor="eligible",adopted=None)
            elif change=="wrongApiArm":r["apiIntent"]=w["apiIntent"]="auto"
            else:r[change]=True
            with self.subTest(change=change),self.assertRaises(ValueError):self.verify(data)

    def test_reject_unsupported_mapping(self):
        for change in ("fileDigest","actorDigest","applied","priorRolesProposed","priorRolesSaved",
                       "matchedPrior","guardDeclined","conflict","guardReason","proposalWrong"):
            data=deepcopy(self.tables)
            r,_,w=self.add(data,"guarded","swap",deny=True)
            r[change]=not r[change]
            with self.subTest(change=change),self.assertRaises(ValueError):
                self.verify(data)
        data=deepcopy(self.tables)
        r,_,w=self.add(data,"guarded","swap",deny=True)
        r["priorRolesProposed"]=True
        r["proposalWrong"]=True
        with self.assertRaises(ValueError):self.verify(data)

    def test_reject_missing_or_mismatched_receipts(self):
        for change in ("event","calls","prompt","rawhash","model","unmetered","budget","duration","wall","registration"):
            data=deepcopy(self.tables)
            r,_,w=self.add(data,"current","swap")
            if change=="event":w["events"][0]["digest"]="0"*64
            if change=="calls":w["client"]["calls"]=[]
            if change=="prompt":w["turns"][0]["inputTokens"]+=1
            if change=="rawhash":w["turns"][0]["requestDigest"]="z"*64
            if change=="model":w["turns"][0]["modelMs"]+=1
            if change=="unmetered":r["metered"]=False
            if change=="budget":w["turns"][1]["outputTokens"]=181
            if change=="duration":r["taskMs"]+=1
            if change=="wall":data[1][0]["wallMs"]+=1
            if change=="registration":data[1][0]["registrations"]+=1
            with self.subTest(change=change),self.assertRaises((ValueError,acquire.Skip)):
                self.verify(data)

    def test_audit_in_memory(self):
        plan,sessions,tables,contracts,catalog,scenes=self.tables
        memory={}
        def put(name,value):
            memory[name]=json.dumps(value,sort_keys=True).encode()
            return v.fingerprint(memory[name])
        seal=dict(version="0.2.4",extension=v.VSIX,model=runner.MODEL,weights=runner.MODELS[runner.MODEL],
                  m4=runner.m4.BASE_COMMIT,m4Dist=runner.m4.DIST_SHA256,drivers={"mock":"0"*64},
                  files={"verify_intent.py":put("verify_intent.py","mock")},
                  allocation=put("order.json",plan),materials=put("fixtures.json",{}),releases=put("dates.json",DATES))
        config=dict(seal,lock=put("seal.json",seal),cold=True,ollama="0.40.23")
        put("sessions.json",dict(config=config,sessions=sessions))
        put("contracts.json",contracts)
        for key,table in zip(("rows","submissions","wire"),tables,strict=True):
            memory[key+".jsonl"]=b"\n".join(json.dumps(r).encode() for r in table.values())
        modules={"materials":SimpleNamespace(**vars(source),catalog=lambda goal:catalog[goal]),
                 "intent_stats":stats,"rep_runner":runner,"verify_rep":previous}
        # This one-owner unit test deliberately bypasses the production 16-owner lock.
        with patch.object(v,"verify_full_plan"),patch.dict(sys.modules,modules),\
             patch.object(previous,'materials',modules["materials"]),\
             patch.object(previous.first,'materials',modules["materials"]),patch.object(stats,'HERE',HERE),\
             patch.object(stats,"roster",return_value=[ROW]),patch.object(stats.core,"DRAWS",60),\
             patch.object(Path,"read_bytes",lambda path:memory[path.name]),\
             patch.object(Path,"open",lambda path,*a,**k:io.BytesIO(memory[path.name])):
            summary=stats.analyze(list(tables[0].values()))
            put("summary.json",summary)
            self.assertEqual(len(v.audit(HERE)),96)
            summary["decision"]="pass"
            put("summary.json",summary)
            with self.assertRaises(v.Mismatch):v.audit(HERE)
            memory["seal.json"]+=b" "
            with self.assertRaises(v.Mismatch):v.audit(HERE,False)


if __name__ == "__main__":
    unittest.main()

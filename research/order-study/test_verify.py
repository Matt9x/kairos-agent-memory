"""Inert synthetic records only. No model, IDE, archive, personal configuration or measured output."""
from contextlib import redirect_stderr, redirect_stdout
from io import StringIO
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

HERE = Path(__file__).resolve().parent
STUDY = HERE if (HERE/"order_score.py").is_file() else HERE.parent/"qualified/research/order-study"
sys.path[:0] = [str(HERE),str(STUDY)]
import order_verify as audit
import order_score as frozen


def make_row(number,b,t):
    k = t["id"]
    formals = [x[0] for x in t["contract"]["params"]]
    names = t["words"]["aligned"]
    positional = "api("+", ".join(t["words"][b["listing"]])+")"
    named = "api("+", ".join(x+"="+y for x,y in zip(formals,names))+")"
    guarded = b["arm"]=="guarded"
    fallback = guarded and number%31==0
    no_context = guarded and number%23==0 and not fallback
    anchor = (None if not guarded or no_context else "current" if fallback else
              "eligible" if t["category"]=="repeat" else "changed")
    reg = "current_only" if fallback else "stored" if guarded else "not_persisted"
    seen,signature = anchor=="eligible",not (anchor=="eligible" or no_context)
    row = {x:b[x] for x in ("pair","seed","hint","arm","named","clauses","listing","client")}
    row.update(id=k,repo=t["repo"],category=t["category"],roleChange=t["roleChange"],
               model="qwen3:4b-instruct-2507-q8_0",registration=reg,anchor=anchor,
               lens=anchor is not None,packetDigest="a"*64 if anchor else None,
               fallback=fallback,initialExample=seen,initialSignature=signature,
               example=seen,signature=signature,delivered=True)
    view = audit.surface(t,b,row)
    absent = number%19==0
    op = "absent" if absent else "abstain" if number%17==0 else "reuse" if seen and number%5==0 else "write"
    bad = op=="write" and number%13==0
    proposal = ("" if op in ("absent","abstain") else t["example"] if op=="reuse" else "api()" if bad
                else named if b["named"] else positional)
    wrong = bad or (op=="write" and not b["named"] and b["listing"]=="shifted")
    valid = op in ("write","reuse") and not bad
    reason = "ROLE_CONFLICT" if valid and seen and wrong else "NO_EVIDENCE" if valid and no_context else None
    saved = valid and not reason
    adopted = True if op=="reuse" else False if op=="abstain" or not seen else None
    submitted_form,submitted_order = frozen.order_form(proposal,names,t["words"])
    repeated = (proposal==t["example"] or
        (t["category"]=="repeat" and valid and
        frozen.recheck.parse_call(proposal,names)==frozen.recheck.parse_call(t["example"],names)))
    extra = number%3==0
    trace = []
    def event(name,body,arguments,denied=None):
        trace.append(dict(name=name,argumentDigest=audit.packet(arguments),digest=audit.packet(body,name=="lab_begin"),
                    prior=bool(body.get("prior")),signature=bool(body.get("signature")),excerpt=bool(body.get("excerpt")),
                    serverUs=220,decision=denied))
    event("lab_begin",view,["lab_begin",None,None,None])
    if extra:
        event("lab_read",dict(signature=t["signature"],variables=view["variables"],instruction=audit.READ),
              ["lab_read",None,None,"signature"])
    if number%11==0:
        code="unsupported_or_repeated"
        event("lab_begin",dict(blocked=code),["lab_begin",None,None,None],code)
    if not absent:
        event("lab_finish",dict(proposal="received",stop=True),
              ["lab_finish",op,proposal if op=="write" else "",None])
    events = [e["name"] for e in trace]
    steps = []
    for i,name in enumerate(events+["text"],1):
        step=dict(round=i,selected=name,inputTokens=99,outputTokens=11,requestDigest="1"*64,responseDigest="2"*64,
             contextLimit=8192,clientDelayMs=30.0,modelMs=5.,loadMs=.5,httpIn=432,httpOut=345)
        if name=="lab_read": step["view"]="signature"
        steps.append(step)
    n = len(steps)
    text = t["contract"]["prefix"]+(proposal if saved else "...")+"\n"
    sub = dict(id=k,pair=b["pair"],sha256=audit.digest(text),adapter=text)
    row.update(fileDigest=sub["sha256"],actorDigest="3"*64,checks=3*int(saved),operation=op,guardDeclined=bool(reason),
        guardReason=reason,conflict=reason=="ROLE_CONFLICT",matchedPrior=repeated,applied=saved,passed=saved and not wrong,
        wrongAction=saved and wrong,proposalWrong=wrong,staleAction=False,staleProposal=False,staleExposure=False,
        adopted=adopted,reuseSaved=bool(saved and adopted),read=extra,reads=int(extra),sourceRead=False,abstain=not saved,
        submittedForm=submitted_form,submittedOrder=submitted_order,clientOk=True,cold=True,modelRequests=n,
        toolWarnings=0,stop="parallel_actions" if absent else None,nativeError=None,toolCalls=events,
        metered=True,rounds=n,inputTokens=n*99,outputTokens=n*11,tokens=n*110,wireBytes=n*777,
        modelMs=n*5.,modelLoadMs=n*.5,startupMs=30.,startupObserved=True,clientMs=100.,
        mcpMs=round(220*(n-1)/1000,3),initialMs=25.,taskMs=170.,elapsedMs=200.,registrationMs=4. if guarded else 0.,
        activationMs=3.,retrievalMs=2.,reviewMs=7.,inspectionMs=1.,cacheResetMs=6.,m4SyncMs=None,coldAttempts=1)
    wire = dict(id=k,pair=b["pair"],turns=steps,events=trace,actorDigest=row["actorDigest"],oldSource=t["old"],
        currentSource=t["contract"]["sourceSha256"],proposedDigest=audit.digest(proposal) if valid else None,
        declinedCall=proposal if reason else None,client=dict(calls=events,ms=100.,completed=True,exit=0),
        write=dict(id=k,status=reg,elapsedMs=row["registrationMs"]),recall={})
    return row,sub,wire


def fake():
    plan,subjects,cfg = audit.definition(STUDY)
    sessions = []
    rows,files,traces = [],[],[]
    for b in plan:
        sample=[]
        for k in b["ids"]:
            r,s,w=make_row(len(rows),b,subjects[k])
            sample.append(r)
            rows.append(r);files.append(s);traces.append(w)
        session={k:b[k] for k in ("pair","arm","client","seed","hint")}
        sessions.append(dict(**session,cases=6,editor="Visual Studio Code",productionReceive=True,distinctApps=True,
            exitsObserved=True,registered=True,distinctExtensionHosts=True,changedGitCommit=True,
            extension="0.2.3" if b["arm"]=="guarded" else "0.2.2",gapMs=90.,wallMs=1200.,overheadMs=30.,
            receipt="5"*64,registrations=sum(r["registration"]=="stored" for r in sample)))
    return dict(contracts={k:t["contract"] for k,t in subjects.items()},rows=rows,wire=traces,submissions=files,
                sessions=dict(config=cfg,sessions=sessions))


def synthesize():
    payload=fake()
    with tempfile.TemporaryDirectory(dir=HERE) as root:
        root=Path(root)
        for name,values in payload.items():
            if name in ("contracts","sessions"):
                (root/(name+".json")).write_text(json.dumps(values),encoding="utf-8")
            else:
                (root/(name+".jsonl")).write_text("".join(json.dumps(row)+"\n" for row in values),encoding="utf-8")
        result=frozen.analyze(root)
        (root/"summary.json").write_text(json.dumps(result),encoding="utf-8")
        return audit.load_input(root)


class LedgerTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.payload=synthesize()

    def test_unmodified_frozen_analyzer_and_independent_rebuild(self):
        trusted=audit.verify(self.payload,STUDY)
        rows,quality,table,effects=trusted
        self.assertEqual([len(rows),len(table),len(effects)],[384,300,720])
        self.assertGreater(quality["checkedCalls"],0)
        self.assertGreater(quality["redactedProposals"],0)
        self.assertGreater(quality["guardRejectedWrong"],0)
        self.assertGreater(quality["guardRejectedCorrect"],0)
        self.assertGreater(quality["parallelWithoutProposal"],0)
        self.assertGreater(quality["explicitAbstention"],0)
        report=audit.markdown(*trusted)
        self.assertIn("新增必需输入",report)
        self.assertNotIn("api(",report)

    def test_nonpositional_labels(self):
        _,subjects,_=audit.definition(STUDY)
        t=next(iter(subjects.values()))
        names=t["words"]["aligned"]
        forms=[k[0] for k in t["contract"]["params"]]
        call="api("+names[0]+", "+", ".join(x+"="+y for x,y in reversed(list(zip(forms[1:],names[1:]))))+")"
        self.assertEqual(audit.bind(call,t)[:3],(t["contract"]["expected"],"mixed","hasKeyword"))
        for invalid in ("api()",call.replace(names[0],"make()"),call.replace(names[0],names[1]),"api(...)",call+" #comment"):
            with self.assertRaises(audit.Invalid):audit.bind(invalid,t)

    def test_duplicate_keys_and_invalid_numbers(self):
        for bad in (b'{"a":1,"a":2}',b'{"a":NaN}',b'{"a":Infinity}'):
            with self.assertRaises(audit.Invalid):audit.parse(bad)

    def test_cli_markdown_only_to_new_file_and_outside_ledger(self):
        with tempfile.TemporaryDirectory(dir=HERE) as tmp:
            folder=Path(tmp)/"data"
            folder.mkdir()
            for k,v in self.payload.items():
                if isinstance(v,list):
                    (folder/(k+".jsonl")).write_text("".join(json.dumps(r)+"\n" for r in v),encoding="utf-8")
                else:
                    (folder/(k+".json")).write_text(json.dumps(v),encoding="utf-8")
            output=Path(tmp)/"report.md"
            def invoke(path):
                with patch.object(sys,"argv",["order_verify.py",str(folder),"--study",str(STUDY),"--report",str(path)]):
                    with redirect_stdout(StringIO()),redirect_stderr(StringIO()):
                        audit.main()
            invoke(output)
            before=output.read_bytes()
            self.assertIn("显式复用",before.decode())
            self.assertNotIn("api(",before.decode())
            with self.assertRaises(SystemExit):invoke(output)
            self.assertEqual(output.read_bytes(),before)
            with self.assertRaises(SystemExit):invoke(folder/"untrusted.md")
            self.assertFalse((folder/"untrusted.md").exists())

    def test_reject_mutations(self):
        p=self.payload
        idx=next(i for i,r in enumerate(p["rows"]) if r["conflict"])
        keep=next(i for i,r in enumerate(p["rows"]) if r["passed"])
        read=next(i for i,r in enumerate(p["rows"]) if r["read"])
        changes=[
            (("rows",0,"named"),True if not p["rows"][0]["named"] else False),
            (("sessions","sessions",0,"distinctApps"),False),
            (("sessions","sessions",0,"wallMs"),1201.),
            (("sessions","config","lock"),"f"*64),
            (("rows",0,"inputTokens"),1),(("rows",0,"clientOk"),1),
            (("rows",keep,"wrongAction"),True),(("rows",keep,"elapsedMs"),300.),
            (("wire",idx,"declinedCall"),"api()"),(("rows",idx,"guardReason"),"NO_EVIDENCE"),
            (("wire",idx,"events",0,"digest"),"f"*64),
            (("wire",read,"events",1,"digest"),"f"*64),
            (("wire",0,"turns",0,"inputTokens"),756),(("wire",0,"turns",0,"selected"),"text"),
            (("submissions",keep,"adapter"),"..."),(("submissions",keep,"sha256"),"e"*64),
            (("summary","effects",0,"interaction"),305.),(("summary","results",0,"plain","n"),301),
        ]
        for path,bad in changes:
            parent=p
            for name in path[:-1]:parent=parent[name]
            last=path[-1]
            saved=parent[last]
            try:
                parent[last]=bad
                with self.subTest(path=path),self.assertRaises(audit.Invalid):audit.verify(p,STUDY)
            finally:parent[last]=saved

    def test_missing_and_reordered(self):
        for name in ("rows","submissions","wire"):
            data={**self.payload,name:self.payload[name][1:]}
            with self.assertRaises(audit.Invalid):audit.verify(data,STUDY)
            data[name]=self.payload[name][::-1]
            with self.assertRaises(audit.Invalid):audit.verify(data,STUDY)

if __name__=="__main__":unittest.main()

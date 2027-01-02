"""Offline controls for the full design and supplementary reports, without trial outputs."""
from pathlib import Path
from unittest.mock import patch
import sys, unittest

HERE=Path(__file__).resolve().parent
sys.path.insert(0,str(HERE))
import prepare, verify_intent, paired_tasks as p, sensitivity
from acquire import read,Skip
import test_intent_stats as fixture
import intent_run,roadmap_table as table
stats=p.stats


def demo():
    slots,rows=fixture.fixture(16)
    # Use the real public subject indices only to exercise the predeclared exclusions.
    lookup={slot["id"]:row for slot,row in zip(slots,stats.roster(),strict=True)}
    panel={name:i//8 for i,name in enumerate(lookup)}
    wire=[]
    for r in rows:
        item=lookup[r["id"]]
        r["pair"]=2*r["pair"]-1+panel[r["id"]]
        r.update(id=item["id"],repo=item["repo"],actorDigest="0"*64,
                 fileDigest="old" if r["priorRolesSaved"] else "new",anchor=None,guardReason=None)
        packet="old" if r["example"] else "current" if r["signature"] else "other"
        turns=[dict(requestDigest="start",responseDigest="open"),dict(requestDigest=packet,responseDigest="done")]
        wire.append(dict(pair=r["pair"],id=r["id"],goal=r["goal"],actorDigest=r["actorDigest"],
                         proposedDigest=r["fileDigest"],turns=turns,
                         events=[dict(name="lab_begin",decision=None,digest=packet)]))
    return rows, wire


class Twin(unittest.TestCase):
    def test_unmodified_study_modules(self):
        self.assertEqual(prepare.smoke.__file__,str(HERE/"smoke.py"))
        self.assertIn(b"api.guardedContext(id,entry.variables)",prepare.smoke.omitted_bytes())
        self.assertNotIn(b"entry.requestedIntent",prepare.smoke.omitted_bytes())

    def test_audit_rejects_incomplete_or_substituted_lock(self):
        engine=intent_run.engine
        tools={k:dict(version=v.VERSION,sha256=v.EXE_SHA256) for k,v in engine.provider.CLIENTS.items()}
        order=read(HERE/"order.json")
        mock=dict(schema="kairos-intent-lock/1",**intent_run.identity(),tools=tools,
                  owners=16,pairs=192,assignments=1536,files={**prepare.package_members(),"smoke.json":"f"*64})
        old=prepare.hfile
        def file(path):return "f"*64 if path.name=="smoke.json" else old(path)
        with patch("acquire.hfile",file),patch("acquire.read",lambda path:{} if path.name=="smoke.json" else read(path)),\
             patch.object(prepare,"check_smoke") as control:
            verify_intent.verify_full_plan(mock,order,engine)
            control.assert_called_once()
            for change in (dict(schema="new"),dict(files={}),dict(owners=15),dict(pairs=191),
                           dict(assignments=1500),dict(tools={}),dict(drivers={})):
                with self.subTest(field=next(iter(change))),self.assertRaises(verify_intent.Mismatch):
                    verify_intent.verify_full_plan(mock|change,order,engine)
            with self.assertRaises(ValueError):
                verify_intent.verify_full_plan(mock,list(reversed(order)),engine)

    def test_roadmap_margins(self):
        good=dict(point=3,interval95=[3,4],undefinedDraws=0)
        zero=dict(point=0,interval95=[0,0],undefinedDraws=0)
        metrics=dict(successDiffPp=good,wrongActionDiffPp=zero,totalTokenDiff=zero,
                     perSuccessTokenRatio=dict(point=.8,interval95=[.5,.85],undefinedDraws=0))
        self.assertEqual(table.limits(metrics),("无","无"))
        metrics["successDiffPp"]=dict(good,interval95=[-2,4])
        self.assertEqual(table.limits(metrics),("成功","无"))
        metrics["wrongActionDiffPp"]=dict(zero,interval95=[-1,.00001])
        self.assertEqual(table.limits(metrics),("错写、成功","错写"))
        metrics["perSuccessTokenRatio"]=dict(point=None,interval95=None,undefinedDraws=1)
        self.assertEqual(table.limits(metrics)[1],"错写、单耗缺值")

    def test_whole_roadmap_table(self):
        rows,_=demo()
        summary=stats.analyze(rows)
        raw=table.render(rows,summary)
        self.assertEqual(raw.count(b"### "),8)
        self.assertEqual(raw.count(b"| M4 |"),8)
        self.assertNotIn(b"PRIVATE_SENTINEL",raw)
        summary["decision"]="pass"
        with self.assertRaises(verify_intent.Mismatch):table.render(rows,summary)

    def test_distinct_reasons(self):
        def row(reason,wrong=False):
            return dict(guardReason=reason,proposalWrong=wrong,guardDeclined=bool(reason),
                        anchor=None if reason=="NO_EVIDENCE" else "eligible",conflict=reason=="ROLE_CONFLICT")
        records=[row("ROLE_CONFLICT"),row("NO_EVIDENCE",True),row("UNBINDABLE_CALL",True),row(None)]
        out=p.blocked(records)
        self.assertEqual(out["extension"],dict(correct=1,wrong=1))
        self.assertEqual(out["controller"],dict(correct=0,wrong=1))
        for change in (dict(anchor=None),dict(guardReason="unexpected"),dict(conflict=False)):
            with self.assertRaises((ValueError,Skip)):p.blocked([records[0]|change])

    def test_joint_and_matched_denominators(self):
        rows,wire=demo()
        result=p.analyze(rows,reversed(wire))
        self.assertEqual([len(result[key]) for key in ("goalPairs","matchedDelivery","refusals")],[36,12,24])
        for cell in result["goalPairs"]:
            n=64 if cell["client"]=="all" else 32
            self.assertEqual(cell["matchedPairs"],n)
            if cell["arm"]=="guarded":
                self.assertEqual(cell["onlyKeep"],n)
                self.assertEqual(cell["savedOldTwice"],n)
            elif cell["arm"]=="choice":self.assertEqual(cell["both"],n)
        for cell in result["matchedDelivery"]:
            self.assertEqual(cell["matchedPairs"],cell["sameRequestAfterDelivery"])
            self.assertEqual(cell["differentSuccess"],cell["matchedPairs"]//2 if cell["goal"]=="swap" else 0)
        with self.assertRaises((ValueError,Skip)):p.analyze(rows,wire[1:])
        with self.assertRaises((ValueError,Skip)):p.analyze(rows,[wire[1],*wire[1:]])
        with self.assertRaises(ValueError):p.analyze(rows[1:],wire[1:])

    def test_missing_packet_is_not_matched(self):
        rows,wire=demo()
        x,y=rows[:2]
        a,b=wire[:2]
        a["events"]=b["events"]=[]
        comparison=p.compare(x,y,{(r["pair"],r["id"]):r for r in (a,b)})
        self.assertFalse(any(comparison[k] for k in ("bothDelivered","sameDelivery","sameRequestAfterDelivery",
                                                    "sameFullRequests","sameFullResponses","sameCheckedProposal")))

    def test_sensitivity_preserves_whole_owners(self):
        rows,_=demo()
        with patch.object(stats.core,"DRAWS",100):
            out=sensitivity.analyze(rows)
        for key,n in (("remove81",15),("unambiguous",14)):
            section=out[key]
            self.assertEqual((section["owners"],section["attempts"]),(n,96*n))
            self.assertEqual(len(section["interactions"]),12)
            self.assertEqual(len(section["comparisons"]),36)
            self.assertEqual(len(section["refusals"]),24)
            for value in section["interactions"]:
                self.assertEqual(value["owners"],n)
                self.assertAlmostEqual(value["metrics"]["successDiffPp"]["point"],
                                       -100 if value["left"]=="guarded" else 100)


if __name__=="__main__":unittest.main()

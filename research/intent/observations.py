"""Post-run file and receipt census after the prespecified cost check stopped.

This separate read-only analysis accepts only the two observed transport losses.
It does not replace a missing token charge, remove a task, call a model or issue
an efficacy report. It requires the original analysis to *reject* the data.
"""
from __future__ import annotations
import argparse
from collections import Counter, defaultdict
from itertools import product
from pathlib import Path
import sys
import json
import math

HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE), str(HERE.parent / "replication"), str(HERE.parent / "independent")]
import materials as m
from materials import recheck
from acquire import hfile
import intent_stats as stats
import verify_intent as v
from verify_intent import need, same
import rep_runner, verify_rep as previous
import paired_tasks

LOCK = "110e4541c6b3fc3b025850c8fb972099193a1b56a53989a381f8e2be3e72eb6c"
LOST = {(183, "k3f751ff85e"): "choice", (189, "k3f751ff85e"): "current"}
INPUTS = ("sessions.json", "rows.jsonl", "wire.jsonl", "submissions.jsonl",
          "contracts.json", "incomplete.json")
CLIENTS = (*stats.CLIENTS, "all")


def read(path):
    return v.read(path, stats.core)


def hashes():
    p=HERE/"observed-pins.json"
    need(hfile(p)=="a76dc87214838a01ef422279f308531ac40e4fd5e2211232d92580898cf43c22","changed_reference")
    return read(p)["inputs"]


def cost_stop(rows):
    try:
        stats.validate(rows)
    except stats.core.InvalidData as exc:
        need(str(exc) == "invalid_measurement", "other_primary_failure")
    else:
        raise v.Mismatch("not_a_missing_cost_dataset")


def verify_loss(r, w, task, scene, signature, dates):
    """Match the surviving first exchange and the untouched adapter, not a guessed second turn."""
    key = r["pair"], r["id"]
    need(key in LOST and r["arm"] == LOST[key] and r["goal"] == "swap" and
         r["client"] == "opencode" and r["seed"] == 97101 and r["hint"] is True,
         "unrecognized_loss")
    need(r["nativeError"] == "local_http_500" and r["reason"] == "unknown_usage" and
         not r["clientOk"] and not r["metered"] and r["stop"] is None and
         not any(r[k] for k in ("read", "example", "guardDeclined", "proposalWrong", "applied",
                               "wrongAction", "passed", "priorRolesProposed", "matchedPrior")) and
         r["adopted"] is False and r["operation"] == "absent" and r["abstain"] and r["delivered"]
         and r["signature"] and r["modelRequests"] == 2 and r["rounds"] == 1, "loss_disposition")
    host = w["client"]
    need(not host["completed"] and host["exit"] == 1 and host["timeout"] is False and
         host["calls"] == r["toolCalls"] == ["lab_begin"] and len(w["events"]) == 1 and
         r["tokens"] == 651 and (r["inputTokens"], r["outputTokens"]) == (635,16), "partial_meter")
    need(w["write"]["status"] == r["registration"] ==
         ("stored" if r["arm"] == "choice" else "not_persisted") and
         r["registrationMs"] == w["write"]["elapsedMs"] and
         (r["apiIntent"], r["anchor"]) == (("adapt", "current") if r["arm"] == "choice" else (None, None)),
         "failure_input_mode")
    event, = w["events"]
    view = rep_runner.envelope("current", task["id"], scene["brief"], dates[task["id"]], None, {}, signature)
    need(event["signature"] and not event["prior"] and event["decision"] is None and
         event["digest"] == v.digest(view, True), "loss_initial_packet")
    previous.first.confirm_receipts(r, w)


def check_row(r, w, sub, block, task, scene, contract, dates, model):
    need(stats.core.EXPECTED <= r.keys() and
         all(type(r[k]) is bool for k in (*stats.rep.FLAGS, "priorRolesSaved", "priorRolesProposed", "metered"))
         and r["cold"] and not any(r[k] for k in stats.STALE), "invalid_flags")
    need(all(type(r[k]) is int and 0 <= r[k] < 2**53 for k in stats.rep.COUNTS) and
         1 <= r["coldAttempts"] <= 3 and r["reads"] == int(r["read"]) and
         r["tokens"] == r["inputTokens"] + r["outputTokens"] and
         all(r[k] == sum(t[k] for t in w["turns"]) for k in ("inputTokens","outputTokens")) and
         r["rounds"] <= r["modelRequests"] <= 5 and r["startupObserved"] == bool(r["rounds"]),
         "bad_observed_usage")
    need(all(t["round"] == i and 0 < t["inputTokens"] and t["outputTokens"] <= 180 and
             t["inputTokens"] + t["outputTokens"] < t["contextLimit"] == 8192
             for i,t in enumerate(w["turns"],1)), "request_bounds")
    for name in (*stats.core.CLOCKS, *stats.rep.STAGES):
        x = r[name]
        need((name in ("deliveryMs","m4SyncMs") and x is None) or
             (type(x) in (float,int) and math.isfinite(x) and 0 <= x < 2**53), "cost_type")
    v.check_assignment(r,w,block,task,model)
    v.check_turns(r,w)
    v.check_mapping(r,w,sub,task,scene,contract,recheck)
    need(r["wrongAction"] == (r["applied"] and not r["passed"]) and
         r["abstain"] != r["applied"] and not (r["applied"] and r["guardDeclined"]) and
         (not r["guardDeclined"] or r["arm"] in v.ACTIVE) and
         (not (r["applied"] or r["guardDeclined"]) or r["clientOk"] and r["delivered"]) and
         (not r["proposalWrong"] or r["operation"] in ("write","reuse","invalid")),
         "outcome_identity")
    need(r["example"] == (r["delivered"] and r["initialExample"]) and
         r["signature"] == (r["delivered"] and r["initialSignature"]) and
         r["delivered"] and r["priorRolesSaved"] == (r["priorRolesProposed"] and r["applied"]) and
         (not r["matchedPrior"] or r["priorRolesProposed"]) and
         (not r["priorRolesProposed"] or r["proposalWrong"] == (r["goal"] == "swap")) and
         (r["goal"] != "keep" or r["priorRolesSaved"] == r["passed"]), "exposure_or_history")
    need((r["adopted"] is None or type(r["adopted"]) is bool) and
         (r["adopted"] is False) == (not r["example"] or r["operation"] == "abstain") and
         (r["adopted"] is not True or r["operation"] == "reuse" and r["priorRolesProposed"]) and
         r["reuseSaved"] == (r["adopted"] is True and r["applied"]), "adoption")
    loss = (r["pair"],r["id"]) in LOST
    need(loss == (not r["metered"]) == (r["modelRequests"] != r["rounds"]) == (not r["clientOk"]),
         "loss_identity")
    if loss:
        sig = previous.score_rep.signature(contract["params"])
        verify_loss(r,w,task,scene,sig,dates)
    elif r["arm"] in v.ACTIVE:
        previous.guarded(r,w,sub,contract,task,dates)
    else:
        previous.first.confirm_step(r,w,sub,contract,task,block["physicalArm"],dates)


def verify(folder):
    folder=Path(folder).resolve(strict=True)
    need(__debug__ and hfile(HERE/"seal.json") == LOCK and not (folder/"summary.json").exists(),
         "wrong_or_promoted_dataset")
    need(m.HERE == HERE and previous.materials is m and previous.first.materials is m,"module_identity")
    paths={k:folder/k for k in INPUTS}
    need(all(path.is_file() and path.resolve() == path and path.stat().st_size <= 64*1024**2
             for path in paths.values()),"files")
    pins=hashes()
    need(all(hfile(path)==pins[name] for name,path in paths.items()),"post_run_file_changed")
    plan=read(HERE/"order.json")
    lock=read(HERE/"seal.json")
    report=read(paths["sessions.json"])
    v.check_lock(HERE,lock,report["config"],rep_runner)
    v.verify_full_plan(lock,plan,rep_runner)
    tables=[recheck.records(paths[name+".jsonl"]) for name in ("rows","submissions","wire")]
    keys=[(b["pair"],k) for b in plan for k in b["ids"]]
    need(len(keys)==1536 and all(list(table)==keys for table in tables),"missing_allocation")
    rows,subs,wire=tables
    data=list(rows.values())
    cost_stop(data)
    contracts=read(paths["contracts.json"])
    catalog={g:m.catalog(g) for g in stats.GOALS}
    scenes={g:{k:m.make(t) for k,t in entries.items()} for g,entries in catalog.items()}
    v.check_contracts(catalog,scenes,contracts,recheck)
    dates=read(HERE/"dates.json")
    receipts=set()
    for b,session in zip(plan,report["sessions"],strict=True):
        v.check_session(b,session)
        receipts.add(session["receipt"])
        elapsed=registered=0
        for k in b["ids"]:
            ix=b["pair"],k
            r,w,sub=rows[ix],wire[ix],subs[ix]
            goal=b["goal"]
            check_row(r,w,sub,b,catalog[goal][k],scenes[goal][k],contracts[goal][k],dates,lock["model"])
            need(abs(r["elapsedMs"] - r["initialMs"] - r["taskMs"] -
                     session["overheadMs"] / session["cases"]) < .002, "clock_distribution")
            elapsed+=r["elapsedMs"]
            registered+=int(r["arm"] in v.ACTIVE and r["registration"] == "stored")
        need(registered==session["registrations"] and abs(elapsed-session["wallMs"]) < .1,
             "batch_accounting")
    need(len(receipts)==len(plan)==192,"session_identity")
    loss={key:r["arm"] for key,r in rows.items() if not r["metered"]}
    need(loss==LOST and same(read(paths["incomplete.json"]),dict(
        decision="hold",measuredTokens=sum(r["tokens"] for r in data),
        unmetered=len(loss),reason="unknown_usage")), "missing_receipt")
    actual={k:hfile(p) for k,p in paths.items()}
    need(all(actual[k]==pins[k] for k in actual),"file_changed_while_reading")
    return data,wire,report["sessions"],actual


def counts(rows):
    """All assignments stay in the denominators, including both failures."""
    n=len(rows)
    def total(key):return sum(r[key] for r in rows)
    unknown=n-total("metered")
    ok,wrong,unsaved=total("passed"),total("wrongAction"),total("abstain")
    need(ok+wrong+unsaved == n, "partition")
    declined=paired_tasks.blocked(rows)
    exclusive=dict(Counter(stats.rep.disposition(r) for r in rows))
    need(sum(exclusive.values()) == n, "outcome_count")
    return dict(assigned=n,clientCompleted=total("clientOk"),launched=sum(r["modelRequests"]>0 for r in rows),
        delivered=total("delivered"),passed=ok,wrong=wrong,unsaved=unsaved,
        proposalsWrong=total("proposalWrong"),rejectedCorrect=exclusive.get("guardRejectedCorrect",0),
        rejectedWrong=exclusive.get("guardRejectedWrong",0),byReason=declined["reasons"],
        exclusive=exclusive,signature=total("signature"),example=total("example"),priorSaved=total("priorRolesSaved"),
        sameSyntaxSaved=sum(r["matchedPrior"] and r["applied"] for r in rows),
        explicitReuse=sum(r["adopted"] is True for r in rows),adoptionUnknown=sum(r["adopted"] is None for r in rows),
        refusedClientParallel=sum(r["stop"]=="parallel_actions" for r in rows),
        reads=total("reads"),sourceReads=total("sourceRead"),preloadRetries=total("coldAttempts")-n,
        metered=n-unknown,missing=unknown,requests=total("modelRequests"),rounds=total("rounds"),
        knownInputTokens=total("inputTokens"),knownOutputTokens=total("outputTokens"),
        knownTokens=total("tokens"),totalTokens=None if unknown else total("tokens"),
        tokensPerSuccess=None if unknown or not ok else total("tokens")/ok,
        elapsedUs=sum(round(1000*r["elapsedMs"]) for r in rows))


def viewed(groups,wire,goal,other):
    stats0=Counter()
    for group in groups:
        a,b=group["choice",goal],group[other,goal]
        wa,wb=(wire[r["pair"],r["id"]] for r in (a,b))
        pa,pb=(paired_tasks.opened(w)[0] for w in (wa,wb))
        done=a["clientOk"] and b["clientOk"]
        stats0.update(dict(pairs=1,sameDelivery=pa is not None and pa==pb,bothComplete=done,
            sameRequestsOnComplete=done and [t["requestDigest"] for t in wa["turns"]]==
                [t["requestDigest"] for t in wb["turns"]],
            bothSaved=a["applied"] and b["applied"],
            sameSaved=a["applied"] and b["applied"] and a["fileDigest"]==b["fileDigest"],
            outcomeDifferent=(a["applied"],a["passed"])!=(b["applied"],b["passed"])))
    return dict(stats0)


def inventory(rows,wire,sessions,pins):
    by=defaultdict(dict)
    values=defaultdict(list)
    for r in rows:
        by[r["id"],r["client"],r["hint"],r["seed"]][r["arm"],r["goal"]]=r
        for label in (r["client"],"all"):
            values[label,r["hint"],r["goal"],r["arm"]].append(r)
    need(len(by)==128 and all(set(cells)==set(product(stats.ARMS,stats.GOALS)) for cells in by.values()),
         "unpaired_subject")
    cells=[];matched=[];twins=[];exposure=[]
    for client,hint in product(CLIENTS,stats.HINTS):
        group=[v for (_,c,h,_),v in by.items() if h==hint and client in (c,"all")]
        need(len(group)==(64 if client=="all" else 32),"group_size")
        for arm in stats.ARMS:
            pair_records=[paired_tasks.pair(t[arm,"keep"],t[arm,"swap"]) for t in group]
            twins.append(dict(client=client,hint=hint,arm=arm,pairs=len(group),
                              **paired_tasks.summarize(pair_records)))
            for goal in stats.GOALS:
                selected=values[client,hint,goal,arm]
                need(len(selected)==len(group),"arm_size")
                cells.append(dict(client=client,hint=hint,arm=arm,goal=goal,**counts(selected)))
                if arm=="guarded":
                    for old in (True,False):
                        records=[r for r in selected if r["example"] is old]
                        exposure.append(dict(client=client,hint=hint,goal=goal,receivedExample=old,
                                             **counts(records)))
        for goal,other in paired_tasks.CONTROLS:
            matched.append(dict(client=client,hint=hint,goal=goal,left="choice",right=other,
                                **viewed(group,wire,goal,other)))
    # Keep full and predeclared narrower descriptive counts side by side, without bootstrap inference.
    parents={r["id"]:r["parent"] for r in stats.roster()}
    slices=[]
    for drop in ([],[81],[81,159]):
        n=len(set(parents.values())-set(drop))
        for c,h,g,a in product(CLIENTS,stats.HINTS,stats.GOALS,("guarded","current","choice")):
            group=[r for r in values[c,h,g,a] if parents[r["id"]] not in drop]
            need(len(group)==n*(4 if c=="all" else 2),"split_owner")
            cols=counts(group)
            slices.append(dict(excluded=drop,owners=n,client=c,hint=h,goal=g,arm=a,
                **{k:cols[k] for k in ("assigned","passed","wrong","unsaved","missing",
                                        "rejectedCorrect","rejectedWrong")}))
    gaps=[{k:r[k] for k in ("pair","id","repo","goal","client","hint","seed","arm","nativeError",
                            "operation","modelRequests","rounds","inputTokens","outputTokens","applied")}
          for r in rows if not r["metered"]]
    return dict(schema="kairos-observed-only/1",decision="hold",primaryAnalysis="stopped_invalid_measurement",
        postRun=True,noPolicyChange=True,humanResponses=0,bootstrap=None,officialSummary=None,allocation=LOCK,
        sourceDigests=pins,restarts=len(sessions),owners=len(parents),editorWallMs=sum(s["wallMs"] for s in sessions),
        coverage=counts(rows),missingCharges=gaps,cells=cells,goalPairs=twins,
        matchedDelivery=matched,guardExposure=exposure,ownerCounts=slices)


def audit(folder):
    return inventory(*verify(folder))


def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("folder",type=Path)
    p.add_argument("--output",type=Path,help="Create a new post-run observations.json")
    args=p.parse_args()
    need(sys.flags.isolated and sys.dont_write_bytecode and sys.flags.no_site and __debug__,"use_isolated_python")
    report=audit(args.folder)
    rebuilt=(json.dumps(report,ensure_ascii=False,sort_keys=True,allow_nan=False,indent=2)+"\n").encode()
    expected=hashes()["observations.json"]
    need(v.fingerprint(rebuilt)==expected,"changed_recalculation")
    if args.output:
        need(args.output.name=="observations.json" and not args.output.exists(),"new_observation_file")
        with args.output.open("xb") as out:
            out.write(rebuilt)
    else:
        need(hfile(args.folder/"observations.json")==expected and same(report,read(args.folder/"observations.json")),
             "observations_changed")
    print("HOLD. Confirmed the original invalid_measurement stop, 1536 assignments, 1534 complete meters,",
          "two unknown charges. Descriptive file checks only.")


if __name__=="__main__":
    main()

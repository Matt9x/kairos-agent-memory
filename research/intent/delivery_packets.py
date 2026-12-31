"""Explain the recorded 0.2.4 packet decisions using only pre-existing public contracts."""
from __future__ import annotations
import argparse
from collections import Counter
import json
from pathlib import Path
import subprocess
import sys
import tempfile
from zipfile import ZipFile

HERE = Path(__file__).resolve().parent
sys.path.insert(0,str(HERE))
import observations as obs
from verify_intent import digest,need,VSIX


def packet(task, row, flags):
    key=task["id"]
    sid="symbol:"+key+"/policy.py#"+task["symbol"]
    content=dict(key=key,sourceId=sid,flags=flags,status=row["anchor"])
    if row["anchor"]=="eligible":
        content.update(mode="binding",example=obs.m.make(task)["host"]["example"])
    else:
        need(row["anchor"]=="current","unhandled_packet")
        signature=obs.previous.score_rep.signature(task["newParams"])
        content.update(evidence=dict(sourceId=sid,signature=signature))
    return content


def recover_flags(task, row):
    # A post-run, limited dictionary match to the archived packet SHA-256.
    # Unknown layouts or flags are not assumed to be empty.
    found=[f for f in ([],["defaults-changed"]) if digest(packet(task,row,f))==row["packetDigest"]]
    need(len(found)==1,"unconfirmed_packet")
    return found[0]


def derive(rows):
    current,switched=[obs.m.catalog(g) for g in ("keep","swap")]
    flags={}
    counts=Counter()
    for r in rows:
        if r["arm"] not in ("guarded","choice"):continue
        k=r["id"]
        types=recover_flags(current[k],r)
        need(flags.setdefault(k,types)==types,"inconsistent_warning")
        need(r["initialExample"]==(not types and r["apiIntent"] in ("repeat","auto")),"guard_selection")
        counts[r["apiIntent"],r["anchor"],tuple(types)]+=1
    need(len(flags)==16 and sum(counts.values())==512,"packet_count")
    controls=[]
    for k,t in current.items():
        keep,swap=obs.m.make(t),obs.m.make(switched[k])
        prior=keep["host"]["example"]
        variables=keep["brief"]["variables"]
        sid="symbol:"+k+"/policy.py#"+t["symbol"]
        for call,expected in [(prior,t["wording"]["prior"]),(keep["target"],t["wording"]["roles"]),
                              (swap["target"],switched[k]["wording"]["roles"])]:
            need(obs.recheck.destinations(call,variables,t["newParams"])==expected,"unbound_control")
        controls.append(dict(key=k,sourceId=sid,variables=variables,flags=flags[k],old=prior,
                             keep=keep["target"],swap=swap["target"],placeholder=keep["last"].decode(),
                             signature=obs.previous.score_rep.signature(t["newParams"])))
    return controls, counts


def controls(cases, package):
    # Compare local code with the shipped bytes. Do not import a supplied archive.
    need(obs.hfile(package)==VSIX,"wrong_extension")
    with ZipFile(package) as archive:
        for name in ("guarded.cjs","assistant.cjs","extension.cjs"):
            need(archive.read("extension/"+name)==
                 (HERE.parents[1]/"integrations"/"vscode"/name).read_bytes(),"product_changed")
    with tempfile.TemporaryDirectory(prefix="intent-contract-") as home:
        stages=[]
        for i,t in enumerate(cases):
            path=Path(home)/f"inert-{i}.py"
            with path.open("xb") as f:f.write(t["placeholder"].encode())
            stages.append(dict(**t,buffer=str(path.resolve())))
        report=subprocess.run(["node",str(HERE/"guard_unit.cjs")],capture_output=True,check=True,
                              input=json.dumps(stages,ensure_ascii=True).encode(),timeout=45,
                              creationflags=getattr(subprocess,"CREATE_NO_WINDOW",0))
    return json.loads(report.stdout)


def describe(folder):
    rows,_,_,_=obs.verify(folder)
    subjects,by_packet=derive(rows)
    print("Verified 512 packet digests for",len(subjects),"owners.")
    for key,n in sorted(by_packet.items()):print(key,n)
    return subjects


if __name__=="__main__":
    p=argparse.ArgumentParser()
    p.add_argument("folder",type=Path)
    p.add_argument("--unit-package",type=Path,help="Also run optional isolated Node controls on inert files")
    args=p.parse_args()
    cases=describe(args.folder)
    if args.unit_package:print("Separate unit checks:",json.dumps(controls(cases,args.unit_package)))

"""Negative controls against the observed post-run order ledgers. All changes are in memory."""
import argparse
from copy import deepcopy
from pathlib import Path
import sys
from unittest.mock import patch

sys.path.insert(0,str(Path(__file__).resolve().parent))
import observed_order as study
from order_verify import Invalid, need


def denied(call,code):
    try:
        call()
    except Invalid as e:
        need(str(e)==code,"unexpected_negative")
        return
    raise AssertionError("accepted_mutation")


def check(folder):
    rows,quality,sessions=study.audit(folder)
    need(len(rows)==384 and len(sessions)==64 and quality["checkedCalls"]==336,"census")
    data=study.load(folder)
    pairs=[(r,w) for r,w in zip(rows,data["wire"],strict=True) if not r["metered"]]
    _,catalog,_=study.v.definition(study.HERE)
    need(len(pairs)==5,"gaps")
    for r,w in pairs:
        for change in (dict(metered=True),dict(modelRequests=0),dict(delivered=True),
                       dict(applied=True),dict(operation="abstain")):
            denied(lambda:study.timeout(r|change,w,catalog[r["id"]]),"unconfirmed_timeout")
        denied(lambda:study.timeout(r,w|dict(events=[{}]),catalog[r["id"]]),"partial_ledger_mismatch")
        need(study.tally([r])["total"] is None,"cost_exposure")
    original=study.v.raw
    for name in study.v.read(study.HERE/"observed-pins.json")["inputs"]:
        with patch.object(study.v,"raw",lambda p:original(p)+(b" " if p.name==name and p.parent==folder else b"")):
            denied(lambda:study.load(folder),"changed_evidence")
    missing=deepcopy(rows)
    missing.pop()
    denied(lambda:study.paired(missing),"missing_condition")
    denied(lambda:study.paired([*rows,rows[0]]),"duplicate_condition")
    print("Verified 30 missing-request controls, five file changes and two allocation mutations.")


if __name__=="__main__":
    p=argparse.ArgumentParser()
    p.add_argument("folder",type=Path)
    args=p.parse_args()
    check(args.folder.resolve())

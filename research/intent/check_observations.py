"""Deny incomplete or misleading displays using in-memory copies of the real redacted evidence."""
from pathlib import Path
from copy import deepcopy
import argparse
import sys
from unittest.mock import patch

HERE=Path(__file__).resolve().parent
sys.path.insert(0,str(HERE))
import observations as obs


def rejected(action, reason):
    try:action()
    except obs.v.Mismatch as e:
        obs.need(str(e)==reason,"wrong_negative_control")
        return
    raise AssertionError("negative_control_failed")


def exercise(folder):
    rows,wires,sessions,pins=obs.verify(folder)
    summary=obs.inventory(rows,wires,sessions,pins)
    obs.need(obs.same(summary,obs.read(folder/"observations.json")) and
             obs.hfile(folder/"observations.json")==obs.hashes()["observations.json"],"wrong_summary")
    root=summary["coverage"]
    obs.need(root["assigned"]==1536 and root["missing"]==2 and root["totalTokens"] is None and
             root["tokensPerSuccess"] is None,"incomplete_overall")
    for cell in summary["cells"]:
        incomplete=(cell["client"]!="codex" and cell["hint"] and cell["goal"]=="swap" and
                    cell["arm"] in ("choice","current"))
        obs.need(cell["missing"]==int(incomplete) and (cell["totalTokens"] is None)==incomplete and
                 (cell["tokensPerSuccess"] is None)==(incomplete or not cell["passed"]),"missing_cost_exposed")
    obs.need(all(cell["passed"]+cell["wrong"]+cell["unsaved"]==cell["assigned"]
                 for cell in summary["ownerCounts"]),"slice_loss")
    for omitted in ([],[81],[81,159]):
        losses=sum(cell["missing"] for cell in summary["ownerCounts"]
                   if cell["client"]=="all" and cell["excluded"]==omitted)
        obs.need(losses==2,"failure_removed_with_different_owner")
    for leaf in pins:
        original=obs.hfile
        with patch.object(obs,"hfile",lambda p:"0"*64 if p.name==leaf and p.parent==folder else original(p)):
            rejected(lambda:obs.verify(folder),"post_run_file_changed")
    for row in (r for r in rows if not r["metered"]):
        record=wires[row["pair"],row["id"]]
        # Each of these failures is rejected before a rebuilt signature could be used.
        def attempt(x,w=record):return obs.verify_loss(x,w,None,None,None,None)
        for change in (dict(metered=True),dict(applied=True),dict(rounds=2),dict(modelRequests=1),
                       dict(operation="abstain"),dict(nativeError=None),dict(clientOk=True)):
            rejected(lambda:attempt({**row,**change}),"loss_disposition")
        rejected(lambda:attempt({**row,"pair":999}),"unrecognized_loss")
        rejected(lambda:attempt({**row,"tokens":0}),"partial_meter")
        altered=deepcopy(record)
        altered["client"]["timeout"]=True
        rejected(lambda:attempt(row,altered),"partial_meter")
        obs.need(obs.counts([row])["totalTokens"] is None,"invented_charge")
    print("Verified 6 file substitutions and 20 false-claim controls were rejected.")
    print("No imputed costs in the 72 descriptive cells or narrowed owner counts.")


if __name__=="__main__":
    p=argparse.ArgumentParser()
    p.add_argument("folder",type=Path)
    args=p.parse_args()
    exercise(args.folder.resolve())

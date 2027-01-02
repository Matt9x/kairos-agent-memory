"""Offline comparison of all six arms on the already seen M6 second sample."""
from collections import Counter
from pathlib import Path
import argparse
import hashlib
import json
import re

HERE = Path(__file__).resolve().parent
BASE = HERE.parent / "new-semantic" / "evidence"
OLD = BASE / "holdout"
OUTPUT = HERE / "evidence"
COMMIT = "5b905eb9baba67490e1890f080deed2c50ea70cc"
SEAL = "2e49b0b017db3fdc4ebb6f67faee681f85a757e650e707902e4c5e695fb03e7d"
RESULTS = "13d5557e2fb1b5550e4e4ce8ea9e018dfbd1578841184eb3777afab50c16f6f1"
DECISIONS = "e8a4a048063ae2da623d3b5fd6cac1b03529e1c646e205fbb72c46653ebc68f1"
ARMS = ["file", "symbol", "builtin", "compiler", "reference", "directed"]


def need(test, label):
    if not test:
        raise ValueError(label)


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


def load(path, digest=None):
    buf = path.read_bytes()
    if digest:
        need(sha(buf) == digest, "checksum mismatch " + path.name)
    return json.loads(buf)


def save(path, result, create):
    data = (json.dumps(result, indent=2, sort_keys=True) + "\n").encode()
    if create and not path.exists():
        with path.open("xb") as stream:
            stream.write(data)
    need(path.read_bytes() == data, "frozen comparison changed")
    return sha(data)


def load_rows():
    seal = load(OLD / "seal.json", SEAL)
    prior = load(OLD / "observations.json", RESULTS)
    need(prior["sealHash"] == SEAL, "prior seal")
    plans = load(OLD / "plans.json", seal["planHash"])["plans"]
    units = load(OLD / "blind.json", seal["blindHash"])["units"]
    releases = load(BASE / "releases.json", seal["releaseHash"])["rows"]
    obs = load(OUTPUT / "decisions.json", DECISIONS)
    engine = load(OUTPUT / "engine.json", obs["engineHash"])
    need(engine["commit"] == COMMIT and engine["baseline"] == seal["candidate"]
         and engine["sealHash"] == SEAL and engine["observationsHash"] == RESULTS
         and engine["boundary"] == "kairos-js-callable-v2" and engine["typescript"] == "5.9.3"
         and engine["replay"] == sha((HERE / "replay.mjs").read_bytes()), "incorrect engine")
    need(obs["arms"] == ARMS and obs["kind"] == "seen-sample-regression", "schema")
    need(len(units) == len(obs["results"]) == len(plans) == len(prior["results"]) == 2484, "population")
    rows, changed = [], []
    for u, p, a, raw in zip(units, plans, prior["results"], obs["results"]):
        need(u["id"] == p["id"] == a["id"] == raw["id"], "alignment")
        need(all(u[k] == a[k] for k in ("slot", "edge", "kind")), "frozen stratum")
        plan = raw.get("plan", p)
        need(plan["id"] == a["id"] and ("plan" in raw) == (p != plan), "incorrect delta")
        need(re.fullmatch("[01-]{6}", raw["mask"]), "mask")
        current = {arm: flag == "1" for arm, flag in zip(ARMS, raw["mask"]) if flag != "-"}
        old = a.get("allowed", {})
        valid = a["value"] in {"true", "false"}
        if valid:
            need(set(current).isdisjoint(raw["invalid"]) and set(current) | set(raw["invalid"]) == set(ARMS),
                 "unexplained current exclusion")
        direct = plan["suggestions"]["directed"]
        need(direct["count"] in (0, 1), "directed count")
        need(not direct["count"] or (u["kind"] != "neighbor"
             and plan["suggestions"]["compiler"]["includesClaimHelper"]), "unapproved target")
        if "directed" in current:
            need(current["directed"] == current["reference" if direct["count"] else "symbol"], "directed drift")
        r = dict(id=u["id"], edge=u["edge"], slot=u["slot"], kind=u["kind"], status=a["status"],
                 valid=valid, flip=a["value"] == "false", before=old, after=current,
                 oldInvalid=a.get("invalid", {}), newInvalid=raw["invalid"],
                 oldPlan=p, newPlan=plan, sameCaller=a.get("callerUnchanged", False))
        rows.append(r)
        if old != current or r["oldInvalid"] != r["newInvalid"] or p != plan:
            changed.append(u["id"])
    need(len({r["id"] for r in rows}) == len(rows), "duplicate IDs")
    need(sum("plan" in x for x in obs["results"]) == obs["changedPlans"], "plan count")
    return rows, releases, changed


def fully(row, side):
    return row["valid"] and len(row[side]) == 6


def measure(rows, side):
    sample = [r for r in rows if fully(r, side)]
    bad = [r for r in sample if r["flip"]]
    good = [r for r in sample if not r["flip"]]
    return {"paired": len(sample), "owners": len({r["slot"] for r in sample}),
            "flipped": len(bad), "stillTrue": len(good),
            "stale": [sum(r[side][a] for r in bad) for a in ARMS],
            "extra": [sum(not r[side][a] for r in good) for a in ARMS]}


def deltas(rows):
    def count(fn):
        return [sum(bool(fn(r, a)) for r in rows) for a in ARMS]

    def comparable(r, a):
        return r["valid"] and a in r["before"] and a in r["after"]

    def error(r, a, side):
        return r[side][a] == r["flip"]

    data = {"old": measure(rows, "before"), "current": measure(rows, "after"),
            "unknown": sum(not r["valid"] for r in rows),
            "entered": sum(not fully(r, "before") and fully(r, "after") for r in rows),
            "left": sum(fully(r, "before") and not fully(r, "after") for r in rows),
            "armEntered": count(lambda r,a: a in r["after"] and a not in r["before"]),
            "armLeft": count(lambda r,a: a in r["before"] and a not in r["after"]),
            "anchorChanged": count(lambda r,a: r["oldPlan"]["anchors"][a] != r["newPlan"]["anchors"][a]),
            "invalidChanged": count(lambda r,a: r["oldInvalid"].get(a) != r["newInvalid"].get(a))}
    for flip, label in [(True, "Stale"), (False, "Extra")]:
        data["added"+label] = count(lambda r,a: comparable(r,a) and r["flip"] == flip
                                  and not error(r,a,"before") and error(r,a,"after"))
        data["fixed"+label] = count(lambda r,a: comparable(r,a) and r["flip"] == flip
                                  and error(r,a,"before") and not error(r,a,"after"))
    return data


def direction(rows):
    edges = {}
    for r in rows:
        if r["kind"] != "neighbor":
            edges[r["edge"]] = r
    def advice(r,side):
        return r[side+"Plan"]["suggestions"]["directed"]
    return {"edges":len(edges),
            "oldPicked":sum(advice(r,"old")["count"] for r in edges.values()),
            "currentPicked":sum(advice(r,"new")["count"] for r in edges.values()),
            "dropped":sum(advice(r,"old")["count"]>advice(r,"new")["count"] for r in edges.values()),
            "gained":sum(advice(r,"old")["count"]<advice(r,"new")["count"] for r in edges.values()),
            "changed":sum(advice(r,"old") != advice(r,"new") for r in edges.values())}


def control_checks():
    # Offset a new failure with a fixed failure on a different owner. Totals alone miss this.
    def changed(slot, flip, before, after):
        old = dict.fromkeys(ARMS, before)
        new = dict.fromkeys(ARMS, before)
        new["directed"] = after
        p = {"anchors": dict.fromkeys(ARMS, "stamp")}
        return dict(slot=slot, valid=True, flip=flip, before=old, after=new, oldInvalid={},
                    newInvalid={}, oldPlan=p, newPlan=p)
    rows = [changed(1, True, False, True), changed(2, True, True, False),
            changed(3, False, True, False), changed(4, False, False, True)]
    d = deltas(rows)
    need(d["old"] == d["current"], "control totals")
    for tag in ("addedStale", "fixedStale", "addedExtra", "fixedExtra"):
        need(d[tag] == [0, 0, 0, 0, 0, 1], "masked regression")
    del rows[0]["after"]["directed"]
    rows[0]["newInvalid"]["directed"] = "next-wrong-span"
    d = deltas(rows)
    need(d["left"] == 1 and d["armLeft"][-1] == 1 and d["addedStale"][-1] == 0, "exclusion control")


def compare(create):
    rows, releases, changed = load_rows()
    primary = [r for r in rows if r["kind"] == "lexical" and r["status"] == "retained"]
    by_edge = {}
    for r in primary:
        if r["edge"] not in by_edge or r["flip"]:
            by_edge[r["edge"]] = r
    groups = {"all": rows, "main": primary, "byEdge": list(by_edge.values()),
              "unchangedCaller": [r for r in primary if r["sameCaller"]],
              "includingDeletion": [r for r in rows if r["kind"] == "lexical"],
              "neighbor": [r for r in rows if r["kind"] == "neighbor"],
              "behavior": [r for r in rows if r["kind"] == "behavior" and r["status"] == "retained"],
              "behaviorWithDeletion": [r for r in rows if r["kind"] == "behavior"]}
    tables = {k:deltas(group) for k,group in groups.items()}
    prior = load(BASE / "summary.json", "0b76b71475706d38cbf7dbde879005b7c81cec82647405378d3087bfaf40f999")
    for label, values in tables.items():
        if label == "all":
            continue
        old = values["old"]
        need((old["paired"],old["owners"]) == (prior[label]["n"],prior[label]["owners"]), "prior stratum")
        for metric in ("stale","extra"):
            need(old[metric] == [prior[label]["metrics"][metric]["arms"][a]["errors"] for a in ARMS],
                 "prior error counts")
    owners = []
    for slot in sorted({r["slot"] for r in rows}):
        sub = [r for r in rows if r["slot"] == slot]
        old_repo = releases[slot]["old"]["repository"]
        need(old_repo == releases[slot]["next"]["repository"], "owner changed")
        owners.append({"slot":slot,"ownerSha256":sha(old_repo.split("/")[0].encode()),
            "records":len(sub),"changes":sum(r["id"] in changed for r in sub),"directed":direction(sub),
            "all":deltas(sub),"neighbor":deltas([r for r in sub if r["kind"]=="neighbor"]),
            "main":deltas([r for r in sub if r["kind"]=="lexical" and r["status"]=="retained"])})
    need(len(owners)==len({r["ownerSha256"] for r in owners})==68,"owner strata")
    owner_hash=save(OUTPUT/"owners.json",{"arms":ARMS,"rows":owners},create)
    summary={"schema":"kairos/seen-sample-regression/1","commit":COMMIT,"arms":ARMS,
             "changedUnitIds":changed,"changedOwners":[o["slot"] for o in owners if o["changes"]],
             "records":len(rows),"owners":len(owners),"groups":tables,
             "directions":{"all":direction(rows),"main":direction(primary)},
             "exclusions":{label:dict(Counter(reason for r in rows for reason in r[label+"Invalid"].values()))
                           for label in ["old","new"]},
             "ownerHash":owner_hash,"decisionsHash":sha((OUTPUT/"decisions.json").read_bytes())}
    summary_hash=save(OUTPUT/"summary.json",summary,create)
    print(json.dumps({"checksum":summary_hash,"changed":len(changed),"owners":len(summary["changedOwners"]),
                      "directed":summary["directions"],"all":tables["all"]}))


if __name__ == "__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--create",action="store_true")
    control_checks()
    compare(parser.parse_args().create)

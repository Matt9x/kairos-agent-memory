"""Check frozen hashes, paired counts and primary percentile intervals without imports from Kairos."""
from collections import Counter
from pathlib import Path
import hashlib
import json
import math
import sys

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import stage

E = HERE / "evidence"
D = E / "holdout"
ARMS = ("file", "symbol", "builtin", "compiler", "reference", "directed")


def expect(ok, reason):
    if not ok:
        raise ValueError(reason)


def read(path, checksum=None):
    b = path.read_bytes()
    if checksum:
        expect(hashlib.sha256(b).hexdigest() == checksum, "changed file " + path.name)
    return json.loads(b)


def near(a, b):
    return a == b if a is None or b is None else math.isclose(a, b, rel_tol=1e-11, abs_tol=1e-11)


def measure(rows, metric):
    flip = "false" if metric == "stale" else "true"
    eligible = [r for r in rows if r["value"] == flip]
    errors = {a: sum(r["allowed"][a] == (metric == "stale") for r in eligible) for a in ARMS}
    return len(eligible), errors


def check_summary(rows, summary):
    expect(len(rows) == summary["n"] and len({r["slot"] for r in rows}) == summary["owners"],
           "sample size")
    for metric, control in [("stale", "symbol"), ("extra", "file")]:
        actual = summary["metrics"][metric]
        n, counts = measure(rows, metric)
        expect(n == actual["denominator"], "denominator")
        for arm, count in counts.items():
            item = actual["arms"][arm]
            baseline = counts[control]
            expect(item["errors"] == count, "error count")
            expect(near(item["rate"], count / n if n else None), "rate")
            expect(near(item["absoluteGainPP"], (baseline-count)*100/n if n else None), "pp reduction")
            expect(near(item["relativeReduction"], 1-count/baseline if baseline else None), "relative")
            expect(near(item["gapToReferencePP"], (count-counts["reference"])*100/n if n else None), "reference gap")


def clusters(rows, summary, config):
    # Reproduce xorshift32 and the paired owner draws independently of the JS implementation.
    state = config["seed"]
    groups = {}
    for row in rows:
        groups.setdefault(row["slot"], []).append(row)
    metrics = (("stale", "symbol"), ("extra", "file"))
    tally = [[measure(group, metric)[1] for group in groups.values()] for metric, _ in metrics]
    samples = {(metric, arm): [] for metric, _ in metrics for arm in ARMS}
    size = len(groups)
    for _ in range(config["replicates"]):
        draw = []
        for _ in range(size):
            state ^= (state << 13) & 0xffffffff
            state ^= state >> 17
            state ^= (state << 5) & 0xffffffff
            draw.append(state * size // 2**32)
        for tables, (metric, control) in zip(tally, metrics):
            counts = {a: sum(tables[i][a] for i in draw) for a in ARMS}
            if counts[control]:
                for a in ARMS:
                    samples[(metric, a)].append(1 - counts[a]/counts[control])
    for (metric, arm), values in samples.items():
        interval = summary["metrics"][metric]["arms"][arm]["ci"]["relativeReduction"]
        expect(interval["valid"] == len(values), "undefined bootstrap replicates")
        values.sort()
        for key, p in [("lo", .025), ("hi", .975)]:
            q = None
            if values:
                j, f = divmod((len(values)-1)*p, 1)
                q = (1-f)*values[int(j)] + f*values[min(len(values)-1, int(j)+1)]
            expect(near(interval[key], q), "paired cluster quantile")


def audit():
    stage.verify_releases()
    result = read(E / "summary.json")
    observations = read(D / "observations.json", result["observationsHash"])
    seal = read(D / "seal.json", observations["sealHash"])
    plan = read(D / "plans.json", seal["planHash"])
    blind = read(D / "blind.json", seal["blindHash"])
    for filename, field in [("old.json", "oldHash"), ("next.json", "nextHash"),
                            ("../releases.json", "releaseHash"), ("../engine.json", "engineHash")]:
        read(D / filename, seal[field])
    for prefix, files in [(HERE, seal["scripts"]), (HERE, seal["additional"]), (HERE, seal["pins"]),
                          (stage.PREVIOUS, seal["shared"])]:
        for name, h in files.items():
            expect(hashlib.sha256((prefix/name).read_bytes()).hexdigest() == h, "script drift " + name)
    rows = observations["results"]
    ids = [r["id"] for r in rows]
    expect(ids == [u["id"] for u in blind["units"]] == [p["id"] for p in plan["plans"]], "order")
    expect(len(ids) == len(set(ids)), "duplicate unit")
    active, extended = [], []
    for row, p in zip(rows, plan["plans"]):
        expected = row["value"]
        if expected not in {"true", "false"}:
            continue
        if set(row.get("allowed", {})) != set(ARMS):
            expect(row.get("invalid"), "unexplained pair failure")
            continue
        expect(not row.get("invalid"), "inconsistent arm inclusion")
        if p["suggestions"]["directed"]["count"]:
            expect(p["suggestions"]["compiler"]["includesClaimHelper"], "directed mismatch")
        if row["status"] == "retained":
            active.append(row)
        else:
            expect(expected == "false" and row["status"] in {"absent-path", "missing-caller",
                   "missing-edge", "missing-helper"}, "unverified deletion")
        extended.append(row)
    main = [r for r in active if r["kind"] == "lexical"]
    checks = {
        "main": main,
        "unchangedCaller": [r for r in main if r["callerUnchanged"]],
        "includingDeletion": [r for r in extended if r["kind"] == "lexical"],
        "behavior": [r for r in active if r["kind"] == "behavior"],
        "behaviorWithDeletion": [r for r in extended if r["kind"] == "behavior"],
        "neighbor": [r for r in extended if r["kind"] == "neighbor"],
    }
    edges = {}
    for r in main:
        if r["edge"] not in edges or r["value"] == "false":
            edges[r["edge"]] = r
    checks["byEdge"] = list(edges.values())
    for label, sample in checks.items():
        check_summary(sample, result[label])
    for kind, table in result["byType"].items():
        check_summary([r for r in main if r["type"] == kind], table)
    expect(result["bootstrap"] == stage.design["bootstrap"], "bootstrap mismatch")
    clusters(main, result["main"], result["bootstrap"])
    print(json.dumps({"status":"checked", "records":len(rows), "ownerClusters":result["main"]["owners"],
                      "replicates":result["bootstrap"]["replicates"],"strata":len(checks)+len(result["byType"]),
                      "summarySha256":hashlib.sha256((E/"summary.json").read_bytes()).hexdigest()}))


if __name__ == "__main__":
    audit()

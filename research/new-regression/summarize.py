"""Recompute the six paired arms without reading any code or data cache."""
from collections import Counter
import hashlib
import json
import math
from pathlib import Path

ROOT = Path(__file__).resolve().parent
SCORES = ROOT / "evidence"
FROZEN = ROOT.parent / "new-probes/evidence/holdout"
ARMS = ("file", "symbol", "builtin", "compiler", "reference", "targeted")
EXPECTED = {"primary": (736, 623, 62, 561), "caller": (500, 413, 35, 378), "neighbor": (283, 224, 23, 201)}


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def read(path):
    return json.loads(path.read_bytes())


def ratio(n, d):
    return round(n / d, 8) if d else None


def rate(n, d):
    return dict(numerator=n, denominator=d, rate=ratio(n, d))


def interval(samples):
    values = sorted(samples)
    return {
        "defined": len(values), "undefined": 10000 - len(values),
        "low": round(values[math.ceil(len(values) * .025) - 1], 8) if values else None,
        "high": round(values[math.ceil(len(values) * .975) - 1], 8) if values else None,
    }


def comparison(records, slots, arm, baseline, stable):
    pairs = []
    for slot in slots:
        group = [r for r in records if r["slot"] == slot and (r["truth"] == "still-true") is stable]
        pairs.append((len(group), sum(r["revised"][arm] != stable for r in group),
                      sum(r["revised"][baseline] != stable for r in group)))
    n, a, b = (sum(x[j] for x in pairs) for j in range(3))
    group = [r for r in records if (r["truth"] == "still-true") is stable]
    introduced = sum(r["revised"][baseline] == stable and r["revised"][arm] != stable for r in group)
    avoided = sum(r["revised"][baseline] != stable and r["revised"][arm] == stable for r in group)
    assert b - a == avoided - introduced
    seed = 121630
    absolute, relative = [], []
    for _ in range(10000):
        denom = trial = ref = 0
        for _ in slots:
            seed = (1664525 * seed + 1013904223) % (2**32)
            k, x, y = pairs[(seed * len(slots)) >> 32]
            denom += k
            trial += x
            ref += y
        if denom:
            absolute.append((ref - trial) / denom)
        if ref:
            relative.append(1 - trial / ref)
    return {
        "arm": arm, "baseline": baseline, "metric": "extraReview" if stable else "stalePass",
        "cases": n, "errors": a, "baselineErrors": b, "introduced": introduced, "avoided": avoided,
        "relativeReduction": ratio(b - a, b), "relative95": interval(relative),
        "absoluteReduction": ratio(b - a, n), "absolute95": interval(absolute),
    }


def rates(rows, side):
    out = {}
    for arm in ARMS if side == "revised" else ARMS[:-1]:
        stable = [r for r in rows if r["truth"] == "still-true"]
        flips = [r for r in rows if r["truth"] != "still-true"]
        out[arm] = dict(stale=rate(sum(row[side][arm] for row in flips), len(flips)),
                        extra=rate(sum(not row[side][arm] for row in stable), len(stable)))
    return out


def summarize(rows, stratum, original):
    paired = [r for r in rows if r["original"]]
    slots = sorted({r["slot"] for r in paired})
    flips = sum(row["truth"] != "still-true" for row in paired)
    assert (len(rows), len(paired), flips, len(paired) - flips) == EXPECTED[stratum]
    assert all(r["revised"] for r in paired), "New exclusions present. Preserve original denominators and report these losses."
    assert all(set(r["revised"]) == set(ARMS) for r in paired)
    assert all(r["revised"]["targeted"] == r["revised"][
        "reference" if r["guideReason"] == "direct-call" else "symbol"] for r in paired)
    if stratum != "primary":
        assert all(r["guideReason"] != "direct-call" for r in rows)
    before = rates(paired, "original")
    for arm in ARMS[:-1]:
        for metric in ("stale", "extra"):
            for field in ("numerator", "denominator"):
                assert before[arm][metric][field] == original["rates"][arm][metric][field]
    def count_changes(key, pool):
        return {arm: sum(arm in r[key] for r in pool) for arm in ARMS[:-1]}
    return {
        "oldUnits": len(rows), "oldOwners": len({r["slot"] for r in rows}),
        "retainedUnits": len(paired), "retainedOwners": len(slots),
        "originalExclusions": dict(Counter(r["originallyExcluded"] for r in rows if r["originallyExcluded"])),
        "directAdvisorAllOld": dict(Counter(r["guideReason"] for r in rows)),
        "directAdvisorPaired": dict(Counter(r["guideReason"] for r in paired)),
        "bindingStampChangesAllOld": count_changes("oldBindingChanges", rows),
        "bindingStampChangesPaired": count_changes("oldBindingChanges", paired),
        "adviceChangesAllOld": count_changes("oldAdviceChanges", rows),
        "upgradeBlocksPaired": count_changes("upgradeBlocks", paired),
        "upgradeUnknownPaired": sum(r["upgradeUnknown"] is not None for r in paired),
        "changedDecisions": {a: sum(r["original"][a] != r["revised"][a] for r in paired) for a in ARMS[:-1]},
        "original": before, "revised": rates(paired, "revised"),
        "pairedIntervals": [
            comparison(paired, slots, "targeted", "symbol", False),
            comparison(paired, slots, "targeted", "file", True),
            comparison(paired, slots, "targeted", "symbol", True),
            comparison(paired, slots, "targeted", "compiler", True),
            comparison(paired, slots, "targeted", "reference", True),
        ],
        "byRepository": [
            {"slot": slot, "retained": sum(r["slot"] == slot for r in paired),
             "rates": rates([r for r in paired if r["slot"] == slot], "revised")} for slot in slots
        ],
    }


def main():
    if not __debug__:
        raise SystemExit("Verification requires Python assertions")
    assert digest(FROZEN / "observations.json") == "58af62cb172307fcbaa559d5669266466d86517a33b6ea8414070b817ce4b3b2"
    assert digest(FROZEN / "summary.json") == "43b7c27d355932cba8245035f389f09b13860b4674e87a048ba0816f02b1f365"
    original = read(FROZEN / "summary.json")
    obs = read(FROZEN / "observations.json")["results"]
    decision = read(SCORES / "decisions.json")
    rows = decision["records"]
    assert len(rows) == len(obs) == 1519
    for prior, now in zip(obs, rows):
        assert all(prior[k] == now[k] for k in ("id", "slot", "kind", "truth"))
        assert prior.get("excluded") == now["originallyExcluded"] and prior.get("allowed") == now["original"]
    spans = read(SCORES / "boundaries.json")
    classes = read(SCORES / "classification.json")
    assert len(spans["differences"]) == len(classes["rows"])
    assert {r["anchorId"] for r in spans["differences"]} == {r["anchorId"] for r in classes["rows"]}
    assert not decision["losses"]
    result = {"schema": "kairos/js-known-regression-summary-v1", "evidence": "previously-seen-structural-regression",
              "bootstrap": {"seed": 121630, "draws": 10000, "paired": "repository", "limits": "nearest rank 2.5%, 97.5%"},
              "sha256": {p: digest(SCORES / p) for p in ("builds.json", "boundaries.json", "classification.json", "decisions.json")},
              "newlyResolvableOutsideFrozenRates": len(decision["restored"]), "humanComparison": None, "defaultChange": False}
    for group in EXPECTED:
        report = summarize([r for r in rows if r["kind"] == group], group, original[group])
        result[group] = report
        print(group, json.dumps({k: v for k, v in report.items() if k not in {"byRepository", "original", "pairedIntervals"}}))
        if group == "primary":
            print(json.dumps(report["pairedIntervals"], indent=2))
    out = SCORES / "summary.json"
    data = (json.dumps(result, ensure_ascii=True, sort_keys=True, indent=2) + "\n").encode()
    if out.exists():
        assert data == out.read_bytes(), "Summary mismatch"
    else:
        with out.open("xb") as f:
            f.write(data)
    print("summary SHA-256", digest(out))


if __name__ == "__main__":
    main()

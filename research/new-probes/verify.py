"""Independent byte and paired-statistic audit. No network, model, npm or Git operations."""
import argparse
from collections import Counter
from datetime import datetime
import hashlib
import json
import math
from pathlib import Path
import re
from statistics import mean, variance

HERE = Path(__file__).resolve().parent
EVIDENCE = HERE / "evidence"
ARMS = ("file", "symbol", "builtin", "compiler", "reference")
CANDIDATES = ("builtin", "compiler", "reference")
EXPECTED_RELEASES = "e7dfe25bcbde4acdde44d54a55554bc8ecd4c1b25866c4c0c49bfd885eb26055"
SEALS = {
    "development": "052a1d72d21e4f3595821a4b907c396056b9b402ccf80bc03ebf2db2982305d4",
    "holdout": "1bffaba1099378cdff82b18fc56e2b5b351466544df021890f0801dea4df142e",
}
REPORTS = {
    "development": "972ef2b31c4c2d5df9213f0a13bb711362e2c0635588dbb11ea59b12b1bde63c",
    "holdout": "43b7c27d355932cba8245035f389f09b13860b4674e87a048ba0816f02b1f365",
}


def read(path):
    return json.loads(path.read_bytes())


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def match(actual, expected):
    if expected is None:
        assert actual is None
    else:
        assert actual is not None and abs(actual - expected) <= 5.01e-9, (actual, expected)


def ratio(n, d):
    return n / d if d else None


def compare_interval(actual, samples, size):
    assert actual["defined"] == len(samples) and actual["undefined"] == size - len(samples)
    data = sorted(samples)
    for field, quantile in (("low", 0.025), ("high", 0.975)):
        match(actual[field], data[math.ceil(len(data) * quantile) - 1] if data else None)


def moments(actual, values):
    assert actual["repositories"] == len(values)
    match(actual["mean"], mean(values) if values else None)
    match(actual["sampleVariance"], variance(values) if len(values) > 1 else None)


def bootstrap(slots, counts, total, design, metric, baseline):
    """Compute independent paired percentiles from integer repository counts."""
    size = design["bootstrap"]["replicates"]
    state = design["bootstrap"]["seed"]
    relative = {c: [] for c in CANDIDATES}
    absolute = {c: [] for c in CANDIDATES}
    values = [(counts[s][0], counts[s][1][baseline], *(counts[s][1][a] for a in CANDIDATES)) for s in slots]
    for _ in range(size):
        n = b = a0 = a1 = a2 = 0
        for _slot in slots:
            state = (1664525 * state + 1013904223) % 2**32
            row = values[state * len(slots) // 2**32]
            n += row[0]
            b += row[1]
            a0 += row[2]
            a1 += row[3]
            a2 += row[4]
        for arm, value in zip(CANDIDATES, (a0, a1, a2)):
            if b:
                relative[arm].append(1 - value / b)
            if n:
                absolute[arm].append((b - value) / n)
    for arm in CANDIDATES:
        result = total["contrasts"][arm][metric]
        compare_interval(result["relativeInterval"], relative[arm], size)
        compare_interval(result["absoluteInterval"], absolute[arm], size)


def verify_stratum(rows, report, design):
    assert report["original"] == len(rows)
    assert report["exclusions"] == dict(Counter(row["excluded"] for row in rows if "excluded" in row))
    assert report["truthBeforePairedExclusions"] == dict(Counter(r["truth"] for r in rows))
    paired = [row for row in rows if "allowed" in row]
    assert len(paired) == report["paired"]
    slots = sorted({r["slot"] for r in paired})
    assert len(slots) == report["pairedRepositories"]
    assert report["pairedTruth"] == dict(Counter(r["truth"] for r in paired))
    for row in paired:
        assert set(row["allowed"]) == set(ARMS)
        assert row["truth"] in {"still-true", "missing-helper", "missing-caller", "missing-direct-call", "shape-changed"}
        assert all(type(v) is bool for v in row["allowed"].values())
        # Adding sources must not turn a blocked claim into an allowed one.
        assert row["allowed"]["symbol"] or all(not row["allowed"][arm] for arm in CANDIDATES)
    per_repo = {r["slot"]: r for r in report["perRepository"]}
    for stable, metric, baseline in [(False, "stale", "symbol"), (True, "extra", "file")]:
        group = [r for r in paired if (r["truth"] == "still-true") == stable]
        counts = {}
        for slot in slots:
            matching = [row for row in group if row["slot"] == slot]
            errors = {arm: sum(r["allowed"][arm] != stable for r in matching) for arm in ARMS}
            counts[slot] = len(matching), errors
            assert per_repo[slot][metric] == len(matching)
            for arm in ARMS:
                assert per_repo[slot]["errors"][arm][metric] == errors[arm]
        e = {arm: sum(x[1][arm] for x in counts.values()) for arm in ARMS}
        for arm in ARMS:
            rate = report["rates"][arm][metric]
            assert (rate["numerator"], rate["denominator"]) == (e[arm], len(group))
            match(rate["rate"], ratio(e[arm], len(group)))
            moments(rate["equalRepository"], [v[arm] / n for n, v in counts.values() if n])
        for arm in CANDIDATES:
            result = report["contrasts"][arm][metric]
            assert result["comparator"] == baseline
            assert result["candidateErrors"] == e[arm] and result["baselineErrors"] == e[baseline]
            assert result["denominator"] == len(group)
            assert result["baselineErrorRepositories"] == sum(v[baseline] > 0 for _, v in counts.values())
            match(result["relativeReduction"], ratio(e[baseline] - e[arm], e[baseline]))
            match(result["absoluteReduction"], ratio(e[baseline] - e[arm], len(group)))
            moments(result["equalRepositoryAbsoluteReduction"], [(v[baseline] - v[arm]) / n for n, v in counts.values() if n])
            for comparison in (["symbol", "file"] if stable else ["symbol"]):
                base = metric.title() + "Vs" + comparison.title()
                worsen = sum(r["allowed"][comparison] == stable and r["allowed"][arm] != stable for r in group)
                improve = sum(r["allowed"][comparison] != stable and r["allowed"][arm] == stable for r in group)
                assert report["discordant"][arm]["new" + base] == worsen
                assert report["discordant"][arm]["prevented" + base] == improve
        bootstrap(slots, counts, report, design, metric, baseline)


def verify_cached(cache, stage, rows):
    count = 0
    for item in rows:
        if item.get("excluded"):
            continue
        root = (cache / stage / str(item["slot"])).resolve()
        assert root.is_relative_to(cache.resolve())
        for record in [item["notice"], *item["files"]]:
            src = (root / record["path"]).resolve()
            assert src.is_relative_to(root) and digest(src) == record["sha256"]
            count += 1
    return count


def verify_split(split, design, lock, cache):
    folder = EVIDENCE / split
    assert digest(folder / "seal.json") == SEALS[split]
    assert digest(folder / "summary.json") == REPORTS[split]
    seal = read(folder / "seal.json")
    for field in ("scripts", "additionalScripts", "inputs"):
        for name, expected in seal[field].items():
            assert digest((folder if field == "inputs" else HERE) / name) == expected
    assert seal["releaseLockSha256"] == EXPECTED_RELEASES
    manifest = read(folder / "plans.json")
    assert manifest["blindHash"] == digest(folder / "blind.json")
    assert manifest["product"] == seal["product"]
    assert seal["candidate"] == design["candidate"]
    checks = 0
    snapshots = {}
    slots = [row["slot"] for row in lock["rows"] if row["split"] == split and "excluded" not in row]
    for stage in ("old", "next"):
        doc = read(folder / (stage + ".json"))
        assert doc["releaseLockSha256"] == EXPECTED_RELEASES
        assert slots == [r["slot"] for r in doc["rows"]]
        snapshots[stage] = {r["slot"]: r for r in doc["rows"]}
        if cache:
            checks += verify_cached(cache, stage, doc["rows"])
    blind = read(folder / "blind.json")["units"]
    assert len({u["id"] for u in blind}) == len(blind)
    index = read(folder / "starter/questions.json")
    chosen = {}
    for u in blind:
        if u["kind"] != "primary":
            continue
        tie = hashlib.sha256((design["seed"] + "\0blind-one\0" + u["id"]).encode()).hexdigest()
        if u["slot"] not in chosen or chosen[u["slot"]][0] > tie:
            chosen[u["slot"]] = tie, u
    assert index["units"] == [row[1] for row in chosen.values()]
    answers = read(folder / "starter/answers.json")
    assert answers["questionsSha256"] == digest(folder / "starter/questions.json")
    assert [r["id"] for r in answers["rows"]] == [u["id"] for u in index["units"]]
    assert all(r["oldVerdict"] is None and r["selection"] is None and not r["anchors"] for r in answers["rows"])
    obs = read(folder / "observations.json")
    assert obs["sealSha256"] == SEALS[split]
    results = obs["results"]
    report = read(folder / "summary.json")
    assert report["observationSha256"] == digest(folder / "observations.json")
    assert report["humanGap"] is None and report["humanSelection"] is None and report["defaultChange"] is False
    assert len(results) == len(blind) == len(manifest["plans"])
    for row, u, plan in zip(results, blind, manifest["plans"]):
        assert row["id"] == u["id"] == plan["id"]
        slot = u["slot"]
        assert row["kind"] == u["kind"] and row["slot"] == slot
        assert ("allowed" in row) ^ ("excluded" in row)
        old = snapshots["old"][slot]
        assert u["notice"] == old["notice"]
        assert {"path": u["path"], "sha256": u["sha256"]} in old["files"]
        current = snapshots["next"][slot]
        if plan.get("excluded"):
            assert row["excluded"] == plan["excluded"]
        elif current.get("excluded"):
            assert row["excluded"] == "unknown-" + current["excluded"]
        elif u["path"] in current["missing"]:
            assert row["excluded"] == "unknown-" + current["missing"][u["path"]]
        else:
            assert any(f["path"] == u["path"] for f in current["files"])
    for kind in ("primary", "caller", "neighbor"):
        verify_stratum([r for r in results if r["kind"] == kind], report[kind], design)
    print(split, "old assertions", len(blind), "verified rate/interval strata", 3, "verified cache files", checks)


def verify(cache):
    assert __debug__, "Run without Python optimization flags"
    checksums = read(HERE / "SHA256SUMS.json")
    for name, expected in checksums.items():
        target = (HERE / name).resolve()
        assert target.is_relative_to(HERE) and "cache" not in Path(name).parts
        assert digest(target) == expected, "Changed delivery file " + name
    print("delivery files", len(checksums))
    assert digest(EVIDENCE / "releases.json") == EXPECTED_RELEASES
    lock = read(EVIDENCE / "releases.json")
    assert digest(HERE / "design.json") == lock["designSha256"]
    design = read(HERE / "design.json")
    assert [r["package"] for r in lock["rows"]] == design["development"] + design["holdout"]
    prior = set(lock["exclusions"]["owners"])
    assert {r.split("/")[0] for r in lock["exclusions"]["repositories"]} == prior
    assert {"matt9x", "microsoft", "sdispater", "dateutil", "kludex", "python-pillow"} <= prior
    for i, row in enumerate(lock["rows"]):
        assert i == row["slot"]
        owners = {r["repository"].split("/")[0] for r in [row.get("old"), row.get("next")] if r and r["repository"]}
        if not row.get("excluded"):
            assert owners and prior.isdisjoint(owners)
            a, b = row["old"], row["next"]
            assert a["repository"] == b["repository"] and a["gitHead"] != b["gitHead"]
            assert datetime.fromisoformat(a["published"]) < datetime.fromisoformat(b["published"])
            assert list(map(int, a["version"].split("."))) < list(map(int, b["version"].split(".")))
            for tag in ["old", "next"]:
                release = row[tag]
                assert datetime.fromisoformat(release["published"]) < datetime.fromisoformat(design[tag + "Before"])
                assert re.fullmatch("[0-9a-f]{40}", release["gitHead"])
                assert re.fullmatch("sha512-[a-zA-Z0-9+/]{86}==", release["integrity"])
                assert release["license"] in design["licenses"]
        prior.update(owners)
    print("historical owners", len(lock["exclusions"]["owners"]), "candidate packages", len(lock["rows"]))
    for split in ("development", "holdout"):
        verify_split(split, design, lock, cache)


if __name__ == "__main__":
    args = argparse.ArgumentParser(description=__doc__)
    args.add_argument("--cache", type=Path)
    if not __debug__:
        raise SystemExit("Verification requires assertions")
    verify(args.parse_args().cache)

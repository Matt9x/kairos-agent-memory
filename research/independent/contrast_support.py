"""Secondary owner-level support check. Does not alter the frozen M7 decision."""
from __future__ import annotations

import argparse
from collections import Counter
from itertools import product
import json
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
import qualification
import statistics_core as core

BASELINES = ("none", "m4")
SAFETY = {"saved": ("wrongAction", "staleAction"),
          "withProposalGuard": ("wrongAction", "staleAction", "proposalWrong")}


def require(ok, message):
    if not ok:
        raise ValueError(message)


def owner(r):
    return r["repo"].split("/", 1)[0].casefold()


def contrast(pairs, metric):
    """Each owner has one candidate/reference pair per seed, kept together."""
    table = Counter()
    histogram = Counter()
    cancelled = 0
    for by_seed in pairs.values():
        require(set(by_seed) == set(core.SEEDS), "missing_seed")
        deltas = []
        for a, b in by_seed.values():
            left, right = a[metric], b[metric]
            table["both" if left and right else "leftOnly" if left else
                  "rightOnly" if right else "neither"] += 1
            deltas.append(int(left) - int(right))
        net = sum(deltas)
        histogram[net] += 1
        cancelled += int(net == 0 and any(deltas))
    histogram = {str(i): histogram[i] for i in range(-len(core.SEEDS), len(core.SEEDS) + 1)}
    same = histogram["0"]
    return {
        "seedPairs": len(pairs) * len(core.SEEDS),
        "candidateCount": table["both"] + table["leftOnly"],
        "baselineCount": table["both"] + table["rightOnly"],
        "paired": {k: table[k] for k in ("leftOnly", "rightOnly", "both", "neither")},
        "seedDiscordant": table["leftOnly"] + table["rightOnly"],
        "owners": len(pairs), "nonzeroOwners": len(pairs) - same,
        "cancelledOwners": cancelled, "identicalOwners": same - cancelled,
        "higherOwners": sum(n for key, n in histogram.items() if int(key) > 0),
        "lowerOwners": sum(n for key, n in histogram.items() if int(key) < 0),
        "netHistogram": histogram,
    }


def panel(rows, comparisons, hint):
    n = len({owner(r) for r in rows})
    lookup = {(r["client"], r["arm"], owner(r), r["seed"]): r for r in rows if r["hint"] is hint}
    targets = {(c["client"], c["right"]["arm"]): c for c in comparisons
               if c["kind"] == "arm" and c["left"]["hint"] is hint}
    reports = []
    absent = []
    for client, base in product(core.CLIENTS, BASELINES):
        reference = targets[client, base]
        pairs = {}
        for (cli, arm, name, seed), a in lookup.items():
            if cli != client or arm != "candidate":
                continue
            b = lookup[client, base, name, seed]
            require(a["repo"] == b["repo"] and a["id"] == b["id"], "unpaired_owner")
            pairs.setdefault(name, {})[seed] = a, b
        require(len(pairs) == n == reference["repositories"], "wrong_owner_count")
        detail = {}
        for metric in core.OUTCOMES:
            d = contrast(pairs, metric)
            require(all(v == reference["paired"][metric][k] for k, v in d["paired"].items()),
                    "pair_count_mismatch")
            detail[metric] = d
            if metric in SAFETY["withProposalGuard"] and not d["nonzeroOwners"]:
                absent.append(dict(client=client, baseline=base, metric=metric,
                                   reason="seed_cancellation" if d["seedDiscordant"] else "all_seed_pairs_equal"))
        reports.append(dict(client=client, baseline=base, outcomes=detail))

    gate = core._gate(comparisons, hint)
    checks = {}
    for name, metrics in SAFETY.items():
        rules = (gate if name == "saved" else gate["withProposalGuard"])["commonRules"]
        missing = [x for x in absent if x["metric"] in metrics]
        checks[name] = dict(commonNumericalRules=rules, missingOwnerContrast=missing,
                            commonRulesWithContrast=[] if missing else rules)
    return dict(owners=n, hint=hint, comparisons=reports, screens=checks)


def agreement(panels):
    """Require the same label A or B, not one passing rule in each panel."""
    return {name: {
        key: sorted(set.intersection(*(set(p["screens"][name][key]) for p in panels)))
        for key in ("commonNumericalRules", "commonRulesWithContrast")
    } for name in SAFETY}


def canonical(obj):
    return json.dumps(obj, sort_keys=True, allow_nan=False, separators=(",", ":"))


def assess(rows, summary, decision):
    rows = core.validate(rows)
    require(all(r.get("metered") is True and r["cold"] for r in rows), "unmeasured_or_warm")
    require(len({owner(r) for r in rows}) == core.REPOSITORIES, "repeated_owner")
    # Recompute both summaries. This does not authenticate the source ledgers.
    computed = core.analyze(rows)
    require(canonical(summary) == canonical(computed), "summary_mismatch")
    expected = qualification.assessment(rows, computed)
    require(canonical(decision) == canonical(expected), "decision_mismatch")
    edge = expected["ambiguity"]["task"]
    short = [r for r in rows if r["id"] != edge]
    repos = sorted({r["repo"] for r in short}, key=str.casefold)
    require(len(repos) == expected["ambiguity"]["owners"] == core.REPOSITORIES - 1, "wrong_sensitivity")
    # The published decision retains only the unprompted arm contrasts for 63 owners.
    reduced = core._comparisons(core._groups(short), repos)
    panels = []
    hints = []
    for population, comparisons in ((rows, computed["comparisons"]), (short, reduced)):
        for hint in core.HINTS:
            panels.append(panel(population, comparisons, hint))
        hints.append({"owners": len({owner(r) for r in population}),
                      "contrasts": [c for c in core._sensitivity(comparisons)
                                    if c["client"] in core.CLIENTS and c["baseline"] in BASELINES]})
    return {
        "schema": "kairos-owner-contrast/1", "secondaryOnly": True,
        "frozen": {k: expected[k] for k in ("decision", "restrictions", "noPolicyChange")},
        "bootstrap": computed["design"]["bootstrap"], "omittedInSensitivity": edge,
        "panels": panels, "hintSensitivity": hints,
        "agreement": {
            "bothPopulationsPrimary": agreement([p for p in panels if not p["hint"]]),
            "bothPopulationsWithReminder": agreement([p for p in panels if p["hint"]]),
            "allFourPanels": agreement(panels),
        },
        "interpretation": [
            "Counts are candidate minus baseline across both seeds of each owner. Fewer errors favor candidate.",
            "A nonzero owner shows an observed difference. It cannot establish precision, safety or utility.",
            "Cross-panel intersections are descriptive robustness checks. Frozen restrictions remain in force.",
        ],
    }


def read_json(path):
    return json.loads(path.read_bytes(), object_pairs_hook=core._object, parse_constant=core._constant)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("folder", type=Path)
    parser.add_argument("out", type=Path)
    args = parser.parse_args()
    if args.out.exists():
        parser.error("output_exists")
    report = assess(core.read_jsonl(args.folder / "rows.jsonl"), read_json(args.folder / "summary.json"),
                    read_json(args.folder / "decision.json"))
    with args.out.open("x", encoding="utf-8", newline="\n") as stream:
        stream.write(json.dumps(report, allow_nan=False, sort_keys=True, indent=2) + "\n")
    print("Secondary owner contrasts only. Frozen decision:", report["frozen"]["decision"])


if __name__ == "__main__":
    main()

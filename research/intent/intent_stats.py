"""Pending intent study. Only synthetic checks have run. No live efficacy claim."""
from __future__ import annotations

import argparse
from array import array
from collections import Counter, defaultdict
from itertools import product
import json
import math
from pathlib import Path
from random import Random
import sys

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "replication"))
import statistics_rep as rep

core = rep.core
check = core._check
CLIENTS, HINTS = rep.CLIENTS, rep.HINTS
SEEDS = (97101, 97102)
GOALS = ("keep", "swap")
ARMS = ("none", "date", "m4", "current", "guarded", "choice")
CELLS = frozenset(product(CLIENTS, HINTS, SEEDS, ARMS, GOALS))
CONTRASTS = (("guarded", "current"), ("guarded", "none"), ("guarded", "m4"), ("guarded", "date"),
             ("choice", "guarded"), ("choice", "current"))
INTERACTIONS = (("guarded", "current"), ("choice", "guarded"))
STALE = ("staleAction", "staleProposal", "staleExposure")
BINARY = ("passed", "wrongAction", "proposalWrong", "priorRolesSaved", "priorRolesProposed",
          "guardRejectedCorrect", "guardRejectedWrong", "explicitReuse")
ADDITIVE = ("successDiffPp",) + tuple(k + "DiffPp" for k in BINARY[1:]) + (
    "totalTokenDiff", "meanElapsedDiffMs", "meanReadDiff")
METRICS = ADDITIVE + ("perSuccessTokenRatio", "perSuccessElapsedRatio")


def roster():
    return json.loads((HERE / "roster.json").read_bytes(), object_pairs_hook=core._object,
                      parse_constant=core._constant)["selected"]


def validate(rows):
    slots = roster()
    catalog = {t["id"]: t["repo"] for t in slots}
    owners = {v.split("/", 1)[0].casefold() for v in catalog.values()}
    check(0 < len(slots) == len(catalog) == len(owners) <= 16 and "" not in owners, "invalid_roster")
    rows = list(rows)
    check(len(rows) == len(slots)*len(CELLS), "incomplete_allocation")
    seen, pairs = defaultdict(set), {}
    for r in rows:
        check(core.EXPECTED <= r.keys() and r["category"] == "repeat" and
              r["id"] in catalog and r["repo"] == catalog[r["id"]], "wrong_task")
        check(all(type(r.get(k)) is bool for k in (*rep.FLAGS, "priorRolesSaved", "priorRolesProposed"))
              and r["cold"] and not any(r[k] for k in STALE), "invalid_flags_or_interface_change")
        cell = r["client"], r["hint"], r["seed"], r["arm"], r["goal"]
        check(type(r["seed"]) is int and cell in CELLS and cell not in seen[r["id"]], "wrong_or_duplicate_cell")
        seen[r["id"]].add(cell)
        check(type(r["pair"]) is int and r["pair"] > 0 and pairs.setdefault(r["pair"], cell) == cell, "mixed_pair")
        check(r.get("metered") is True and all(type(r.get(k)) is int and 0 <= r[k] < 2**53 for k in rep.COUNTS)
              and r["tokens"] == r["inputTokens"] + r["outputTokens"] and r["reads"] == int(r["read"])
              and 1 <= r["coldAttempts"] <= 3 and r["modelRequests"] == r["rounds"] <= 5
              and r["startupObserved"] == bool(r["rounds"]) and r["inputTokens"] >= r["rounds"]
              and (r["rounds"] or not (r["tokens"] or r["clientOk"]))
              and r["outputTokens"] <= 180*r["rounds"], "invalid_measurement")
        for k in (*core.CLOCKS, *rep.STAGES):
            v = r[k]
            check((k in ("deliveryMs", "m4SyncMs") and v is None) or
                  (type(v) in (float, int) and 0 <= v < 2**53 and math.isfinite(v)), "invalid_timing")
        op = r["operation"]
        proposed = op in ("write", "reuse", "invalid")
        check((proposed or op in ("absent", "abstain")) and r["abstain"] != r["applied"] and
              (not r["passed"] or r["applied"]) and r["wrongAction"] == (r["applied"] and not r["passed"])
              and (not r["proposalWrong"] or proposed) and (op != "invalid" or r["proposalWrong"])
              and (not r["applied"] or r["proposalWrong"] == r["wrongAction"]), "action_mismatch")
        check((not (r["applied"] or r["guardDeclined"]) or
               (op in ("write", "reuse") and r["delivered"] and r["clientOk"])) and
              not (r["applied"] and r["guardDeclined"]) and (not r["conflict"] or r["guardDeclined"]) and
              (r["arm"] in ("guarded", "choice") or
               not (r["conflict"] or r["guardDeclined"] or r["fallback"])), "guard_mismatch")
        check(r["example"] == (r["delivered"] and r["initialExample"]) and
              r["signature"] == (r["delivered"] and r["initialSignature"]) and
              (not r["initialExample"] or r["arm"] in ("m4", "guarded", "choice")) and
              (not r["initialSignature"] or r["arm"] in ("current", "guarded", "choice")), "exposure")
        check((r["adopted"] is None or type(r["adopted"]) is bool) and
              (r["adopted"] is False) == (not r["example"] or op == "abstain") and
              (not r["adopted"] or (op == "reuse" and r["priorRolesProposed"])) and
              r["reuseSaved"] == (r["adopted"] is True and r["applied"]), "adoption")
        old = r["priorRolesProposed"]
        check(r["priorRolesSaved"] == (r["applied"] and old) and (not r["matchedPrior"] or old) and
              (not old or (proposed and r["proposalWrong"] == (r["goal"] == "swap"))) and
              (r["goal"] != "keep" or r["passed"] == r["priorRolesSaved"]), "historical_mapping")
    check(all(seen[k] == CELLS for k in catalog), "missing_cell")
    return sorted(rows, key=lambda r: (r["repo"].casefold(), r["client"], r["seed"], r["goal"], r["arm"], r["hint"]))


def describe(group):
    d = rep.describe(group)
    # There is no API invalidation experiment in this study.
    for k in STALE:
        del d["rates"][k]
    del d["events"]["staleExampleDelivered"]
    counts = Counter({k: sum(r[k] for r in group) for k in BINARY})
    for k in BINARY[3:]:
        d["rates"][k] = core._fraction(counts[k], len(group))
    d["oldRouting"] = dict(
        amongSaved=core._fraction(counts["priorRolesSaved"], sum(r["applied"] for r in group)),
        amongProposals=core._fraction(counts["priorRolesProposed"],
                                     sum(r["operation"] in ("write", "reuse", "invalid") for r in group)),
        savedAfterExample=sum(r["priorRolesSaved"] and r["example"] for r in group),
        savedWithoutExample=sum(r["priorRolesSaved"] and not r["example"] for r in group))
    right, wrong = counts["guardRejectedCorrect"], counts["guardRejectedWrong"]
    d["guard"] = dict(rejectedCorrect=right, rejectedWrong=wrong,
                      correctAmongDeclined=core._fraction(right, right + wrong),
                      blockedAmongCorrect=core._fraction(right, right + counts["passed"]),
                      blockedAmongWrong=core._fraction(wrong, wrong + counts["wrongAction"]))
    return d


def delta(a, b, n):
    # First len(BINARY) columns count actions, followed by token, elapsed microsecond and read totals.
    at, ae, ar = a[-3:]
    bt, be, br = b[-3:]
    return (*(100*(x-y)/n for x, y in zip(a[:-3], b[:-3])), at-bt, (ae-be)/(1000*n), (ar-br)/n,
            core._ratio(at*b[0], bt*a[0]) if b[0] else None, core._ratio(ae*b[0], be*a[0]) if b[0] else None)


def side(arm, totals, n):
    return dict(arm=arm, tasks=n, **{k: core._fraction(x, n) for k, x in zip(BINARY, totals)},
                totalTokens=totals[-3], tokensPerSuccess=core._fraction(totals[-3], totals[0]),
                elapsedMsPerSuccess=core._fraction(totals[-2]/1000, totals[0]))


def contrasts(groups, repos):
    """Draw the very same owner indices for both goals, every arm, client and prompt."""
    columns = {}
    for key, entries in groups.items():
        by_repo = defaultdict(list)
        for r in entries:
            by_repo[r["repo"]].append(r)
        columns[key] = [[sum(r[k] for r in by_repo[repo]) for repo in repos]
                        for k in (*BINARY, "tokens", "elapsedUs", "reads")]
    plan = list(product((*CLIENTS, "all"), HINTS, CONTRASTS, GOALS))
    changes = list(product((*CLIENTS, "all"), HINTS, INTERACTIONS))

    def effects(totals):
        values = {}
        for key in plan:
            c, h, (left, right), g = key
            l, r = (c, h, left, g), (c, h, right, g)
            values[key] = delta(totals[l], totals[r], len(groups[l]))
        for key in changes:
            a, b = values[(*key, "swap")], values[(*key, "keep")]
            values[key] = tuple(a[i]-b[i] for i in range(len(ADDITIVE)))
        return values

    points = effects({k: tuple(map(sum, cols)) for k, cols in columns.items()})
    samples = {k: [array("d") for _ in values] for k, values in points.items()}
    rng = Random(core.BOOTSTRAP_SEED)
    for _ in range(core.DRAWS):
        indices = [rng.randrange(len(repos)) for _ in repos]
        draw = effects({k: tuple(sum(map(v.__getitem__, indices)) for v in cols) for k, cols in columns.items()})
        for key, values in draw.items():
            for buf, x in zip(samples[key], values):
                if x is not None:
                    buf.append(x)
    result, interactions = [], []
    for key, values in points.items():
        c, h, (left, right) = key[:3]
        names = METRICS if len(key) == 4 else ADDITIVE
        report = dict(client=c, hint=h, owners=len(repos), scriptedIntent=left == "choice",
                      metrics={k: core._interval(x, draws)
                               for k, x, draws in zip(names, values, samples[key], strict=True)})
        if len(key) == 3:
            interactions.append(dict(**report, left=left, right=right))
            continue
        g = key[-1]
        a, b = groups[c,h,left,g], groups[c,h,right,g]
        check(all((x["id"], x["seed"], x["client"]) == (y["id"], y["seed"], y["client"])
                  for x, y in zip(a, b, strict=True)), "unpaired_rows")
        def total(arm):
            return side(arm, tuple(map(sum, columns[c,h,arm,g])), len(a))
        # Old destinations can be either correct or wrong, so avoid win/loss labels.
        pairs = {f: {k: v for k, v in core._pairs(a, b, f).items() if k not in ("wins", "losses")}
                 for f in BINARY}
        result.append(dict(**report, goal=g, left=total(left), right=total(right), paired=pairs,
                           ownerSupport={f: rep.support(a,b,f) for f in BINARY}))
    return result, interactions


def analyze(rows):
    rows = validate(rows)
    groups = defaultdict(list)
    for raw in rows:
        r = dict(raw, guardRejectedCorrect=raw["guardDeclined"] and not raw["proposalWrong"],
                 guardRejectedWrong=raw["guardDeclined"] and raw["proposalWrong"],
                 explicitReuse=raw["adopted"] is True, elapsedUs=round(1000*raw["elapsedMs"]))
        for c in (r["client"], "all"):
            groups[c, r["hint"], r["arm"], r["goal"]].append(r)
    descriptions = [dict(client=c, hint=h, arm=a, goal=g, scriptedIntent=a == "choice",
                         **describe(groups[c,h,a,g])) for c, h, a, g in product((*CLIENTS, "all"), HINTS, ARMS, GOALS)]
    repos = sorted({r["repo"] for r in rows}, key=str.casefold)
    report, interactions = contrasts(groups, repos)
    limits = ["compatible_interfaces_only", "scripted_user_intent", "limited_owners", "no_human_review"]
    if any(not r["clientOk"] or not r["delivered"] for r in rows):
        limits.append("incomplete_client_or_delivery")
    return dict(schema="kairos-intent/1", decision="hold", noPolicyChange=True, restrictions=limits,
                design=dict(owners=len(repos), rows=len(rows), pairs=len({r["pair"] for r in rows}),
                            clients=list(CLIENTS), goals=list(GOALS), arms=list(ARMS), seeds=list(SEEDS),
                            interfaceInvalidation="not_applicable", primary="guarded vs current, no reminder",
                            direction="Left minus right. Per-success ratios are left divided by right.",
                            interaction="(left - right) on swap minus (left - right) on keep",
                            choice="Scripted user mode selected before handoff. Compare within the same goal only.",
                            bootstrap=dict(unit="owner", seed=core.BOOTSTRAP_SEED, draws=core.DRAWS,
                                           level=.95, method="paired-percentile-nearest-rank")),
                descriptions=descriptions, comparisons=report, interactions=interactions)


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("graded", type=Path)
    p.add_argument("output", type=Path)
    args = p.parse_args()
    try:
        check(not args.output.exists(), "output_exists")
        result = analyze(core.read_jsonl(args.graded / "rows.jsonl"))
        payload = json.dumps(result, sort_keys=True, allow_nan=False, separators=(",", ":"))
        with args.output.open("x", encoding="utf-8", newline="\n") as f:
            f.write(payload + "\n")
    except core.InvalidData as e:
        p.exit(2, "HOLD: " + str(e) + "\n")
    except (TypeError, KeyError, ValueError, OSError, OverflowError, RecursionError):
        p.exit(2, "HOLD: invalid data or output\n")
    print("Descriptive only, no policy change.", result["design"]["owners"], "owners.")


if __name__ == "__main__":
    main()

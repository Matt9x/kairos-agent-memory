"""Offline six-arm replication. Inputs are the locked roster and full graded rows."""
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
sys.path.insert(0, str(HERE.parent / "independent"))
import statistics_core as core

CLIENTS, HINTS = core.CLIENTS, core.HINTS
SEEDS = (92001, 92002)
BASELINES = ("none", "date", "m4", "current", "candidate")
REQUIRED = ("none", "m4")
ARMS = (*BASELINES, "guarded")
CELLS = frozenset(product(CLIENTS, ARMS, HINTS, SEEDS))
SAFETY = ("wrongAction", "staleAction")
METRICS = (*core.METRICS, "meanElapsedDiffMs", "perSuccessElapsedRatio", "meanReadDiff")
FLAGS = (*core.FLAGS, "cold", "hint", "guardDeclined", "conflict", "fallback", "staleExposure",
         "initialExample", "initialSignature", "matchedPrior", "staleProposal", "reuseSaved",
         "sourceRead", "lens", "startupObserved")
STAGES = ("initialMs", "taskMs", "activationMs", "deliveryMs", "inspectionMs", "cacheResetMs",
          "modelMs", "modelLoadMs", "mcpMs", "m4SyncMs")
COUNTS = (*core.COSTS, "rounds", "modelRequests", "wireBytes", "coldAttempts")
check = core._check


def roster():
    return json.loads((HERE / "roster.json").read_bytes(), object_pairs_hook=core._object,
                      parse_constant=core._constant)["selected"]


def validate(rows):
    slots = roster()
    check(0 < len(slots) <= 32, "empty_or_oversize_roster")
    catalog = {s["id"]: (s["repo"], s["category"]) for s in slots}
    owners = {s["repo"].split("/", 1)[0].casefold() for s in slots}
    check(len(owners) == len(catalog) == len(slots) and "" not in owners, "duplicate_owner_or_id")
    check(len(rows) == len(slots) * len(CELLS), "incomplete_allocation")
    seen, pairs = defaultdict(set), {}
    for r in rows:
        check(type(r) is dict and core.EXPECTED <= r.keys(), "missing_row_fields")
        check(catalog.get(r["id"]) == (r["repo"], r["category"]) and r["category"] in core.CATEGORIES,
              "unregistered_task")
        check(all(type(r.get(k)) is bool for k in FLAGS) and r["cold"], "bad_flag_or_warm_run")
        cell = r["client"], r["arm"], r["hint"], r["seed"]
        check(type(r["seed"]) is int and cell in CELLS and cell not in seen[r["id"]], "wrong_or_duplicate_cell")
        seen[r["id"]].add(cell)
        check(type(r["pair"]) is int and r["pair"] > 0 and pairs.setdefault(r["pair"], cell) == cell,
              "mixed_or_invalid_session")
        check(r.get("metered") is True and all(type(r.get(k)) is int and 0 <= r[k] <= 2**53-1
                                               for k in COUNTS), "unmetered_or_invalid_count")
        check(r["tokens"] == r["inputTokens"] + r["outputTokens"] and 1 <= r["coldAttempts"] <= 3
              and r["modelRequests"] == r["rounds"] <= 5 and r["startupObserved"] == bool(r["rounds"])
              and (not r["clientOk"] or r["rounds"]) and r["inputTokens"] >= r["rounds"]
              and (r["rounds"] or not r["tokens"]) and r["outputTokens"] <= 180*r["rounds"], "cost_mismatch")
        for k in (*core.CLOCKS, *STAGES):
            value = r[k]
            check((k in ("deliveryMs", "m4SyncMs") and value is None)
                  or (type(value) in (int, float) and 0 <= value <= 2**53-1 and math.isfinite(value)),
                  "bad_timing")
        check(r["reads"] == int(r["read"]) and (not r["sourceRead"] or r["read"]), "read_count")
        op = r["operation"]
        check(op in ("write", "reuse", "invalid", "abstain", "absent"), "unknown_operation")
        check(r["abstain"] != r["applied"] and (not r["applied"] or
              (r["clientOk"] and r["delivered"] and op in ("write", "reuse")))
              and (not r["passed"] or r["applied"]), "action_mismatch")
        check(r["wrongAction"] == (r["applied"] and not r["passed"])
              and (not r["applied"] or r["proposalWrong"] == r["wrongAction"])
              and (op != "invalid" or r["proposalWrong"])
              and (op not in ("abstain", "absent") or not r["proposalWrong"]), "proposal_mismatch")
        migration = r["category"] == "migration"
        check(r["staleProposal"] == (migration and r["matchedPrior"])
              and r["staleAction"] == (r["wrongAction"] and r["staleProposal"])
              and r["staleExposure"] == (migration and r["initialExample"]), "obsolete_syntax")
        check(r["example"] == (r["delivered"] and r["initialExample"])
              and r["signature"] == (r["delivered"] and r["initialSignature"])
              and (not r["initialExample"] or r["arm"] in ("m4", "candidate", "guarded"))
              and (not r["initialSignature"] or r["arm"] in ("current", "candidate", "guarded")),
              "unexpected_evidence")
        check((r["adopted"] is None or type(r["adopted"]) is bool)
              and ((r["adopted"] is False) == (not r["example"] or op == "abstain"))
              and (not r["adopted"] or op == "reuse")
              and r["reuseSaved"] == (r["applied"] and r["adopted"] is True), "adoption_mismatch")
        check(r["arm"] == "guarded" or not (r["guardDeclined"] or r["conflict"] or r["fallback"]),
              "guard_leakage")
        check((not r["guardDeclined"] or (op in ("write", "reuse") and not r["applied"]))
              and (not r["conflict"] or r["guardDeclined"])
              and (not r["fallback"] or (r["initialSignature"] and not r["initialExample"]
                                        and r["anchor"] != "changed")), "guard_mismatch")
    check(all(seen[k] == CELLS for k in catalog), "missing_cell")
    return sorted(rows, key=lambda r: (r["repo"].casefold(), r["client"], r["seed"], r["arm"], r["hint"]))


def disposition(r):
    """Exactly one outcome per assignment, including unexecuted or declined proposals."""
    if r["applied"]:
        return "successfulSave" if r["passed"] else "wrongSave"
    if r["operation"] == "absent":
        return "parallelWithoutProposal" if r["stop"] == "parallel_actions" else "otherMissingProposal"
    if r["operation"] == "abstain":
        return "explicitAbstention"
    if r["guardDeclined"]:
        return "guardRejectedWrong" if r["proposalWrong"] else "guardRejectedCorrect"
    return "otherUnappliedWrong" if r["proposalWrong"] else "otherUnappliedCorrect"


def describe(rows):
    result = core._describe(rows)
    ledger = Counter(map(disposition, rows))
    check(sum(ledger.values()) == len(rows) and sum(r["proposalWrong"] for r in rows) ==
          ledger["wrongSave"] + ledger["guardRejectedWrong"] + ledger["otherUnappliedWrong"], "double_count")
    result["exclusive"] = dict(ledger)
    for key in ("guardDeclined", "conflict", "fallback", "staleExposure", "staleProposal", "matchedPrior",
                "reuseSaved", "sourceRead", "lens"):
        result["rates"][key] = core._fraction(sum(r[key] for r in rows), len(rows))
    result["events"] = dict(
        fallbackDelivered=sum(r["fallback"] and r["signature"] for r in rows),
        otherGuardDeclines=sum(r["guardDeclined"] and not r["conflict"] for r in rows),
        wrongConflictDeclines=sum(r["conflict"] and r["proposalWrong"] for r in rows),
        staleExampleDelivered=sum(r["staleExposure"] and r["example"] for r in rows),
        parallelStops=sum(r["stop"] == "parallel_actions" for r in rows),
        preloadsRetried=sum(r["coldAttempts"]-1 for r in rows))
    # An unobserved startup in the first study used the full client time as a placeholder.
    for k in (*STAGES, "startupMs", "wireBytes", "modelRequests"):
        values = [r[k] for r in rows if r[k] is not None and (k != "startupMs" or r["startupObserved"])]
        result["cost"][k] = dict(observed=len(values), **core._distribution(values, ledger["successfulSave"]))
        if not values:
            result["cost"][k] = {"observed": 0, "total": None, "perSuccess": None}
    return result


def specs():
    for client in (*CLIENTS, "all"):
        for hint, arm in product(HINTS, BASELINES):
            yield (client, hint, "guarded"), (client, hint, arm)
        for arm in ARMS:
            yield (client, True, arm), (client, False, arm)


def delta(left, right, n):
    # The first five columns are the exact outcome and token totals used in the first study.
    a, b = left[5], right[5]
    ratio = core._ratio(a * right[0], b * left[0]) if right[0] else None
    return (*core._delta(left[:5], right[:5], n), (a-b)/(1000*n), ratio, (left[6]-right[6])/n)


def side(key, values, n):
    return dict(**core._side(key, values[:5], n), totalElapsedMs=values[5]/1000,
                elapsedMsPerSuccess=core._fraction(values[5]/1000, values[0]),
                readsPerSuccess=core._fraction(values[6], values[0]))


def support(left, right, metric):
    # Seed-level disagreements can cancel when the sampling unit is the owner.
    differences = defaultdict(list)
    for a, b in zip(left, right, strict=True):
        differences[a["repo"]].append(int(a[metric])-int(b[metric]))
    totals = [sum(v) for v in differences.values()]
    return dict(owners=len(totals), nonzeroOwners=sum(d != 0 for d in totals),
                higherOwners=sum(d > 0 for d in totals), lowerOwners=sum(d < 0 for d in totals),
                cancelledOwners=sum(not sum(v) and any(v) for v in differences.values()))


def point_rules(values):
    """Leave-one-owner-out points only. Never treat a point as a confidence interval."""
    gain, wrong, stale, _, tokens, ratio = values[:6]
    if ratio is None or wrong > 0 or stale > 0:
        return []
    return [rule for rule, ok in (("A", gain >= 3 and tokens <= 0), ("B", gain >= -2 and ratio <= .85)) if ok]


def omissions(ids, left, right, cols_left, cols_right, n):
    if len(ids) < 2:
        return dict(omissions=[], allPointRules=[], available=False)
    output = []
    for i, key in enumerate(ids):
        a, b = [[x-col[i] for x, col in zip(totals, cols)]
                for totals, cols in ((left, cols_left), (right, cols_right))]
        values = delta(a, b, n-n//len(ids))
        output.append(dict(omitted=key, points=dict(zip(METRICS, values)), pointRules=point_rules(values)))
    return dict(omissions=output, available=True,
                allPointRules=[rule for rule in ("A", "B") if all(rule in o["pointRules"] for o in output)])


def comparisons(groups, repos, ids):
    keys = list(groups)
    columns = []
    for key in keys:
        elapsed, reads = Counter(), Counter()
        for r in groups[key]:
            elapsed[r["repo"]] += round(r["elapsedMs"] * 1000)
            reads[r["repo"]] += r["reads"]
        columns.append([*core._columns(groups[key], repos),
                        [elapsed[k] for k in repos], [reads[k] for k in repos]])
    totals = [tuple(map(sum, matrix)) for matrix in columns]
    plan = [(keys.index(a), keys.index(b), len(groups[a])) for a, b in specs()]
    samples = [[array("d") for _ in METRICS] for _ in plan]
    rng = Random(core.BOOTSTRAP_SEED)
    for _ in range(core.DRAWS):
        selection = [rng.randrange(len(repos)) for _ in repos]
        draw = [tuple(sum(map(col.__getitem__, selection)) for col in matrix) for matrix in columns]
        for (i, j, n), buffers in zip(plan, samples):
            for buf, value in zip(buffers, delta(draw[i], draw[j], n)):
                if value is not None:
                    buf.append(value)
    results = []
    for (i, j, n), buffers in zip(plan, samples):
        a, b = keys[i], keys[j]
        left, right = groups[a], groups[b]
        check(len(left) == len(right) and all(all(x[k] == y[k] for k in ("repo", "id", "client", "seed"))
              for x, y in zip(left, right)), "unmatched_rows")
        points = delta(totals[i], totals[j], n)
        paired_states = Counter((disposition(x), disposition(y)) for x, y in zip(left, right))
        results.append(dict(
            kind="arm" if a[1] == b[1] else "hint", client=a[0], repositories=len(repos),
            left=side(a, totals[i], n), right=side(b, totals[j], n),
            paired={k: core._pairs(left, right, k) for k in core.OUTCOMES},
            pairedDispositions=[dict(left=x, right=y, count=v) for (x, y), v in sorted(paired_states.items())],
            ownerSupport={k: support(left, right, k) for k in core.OUTCOMES},
            metrics={k: core._interval(p, s) for k, p, s in zip(METRICS, points, buffers)},
            leaveOneOwnerOut=omissions(ids, totals[i], totals[j], columns[i], columns[j], n)))
    return results


def gate(report, hint):
    checks = []
    for c in report:
        if c["kind"] != "arm" or c["client"] not in CLIENTS or c["left"]["hint"] is not hint:
            continue
        t = core._criterion(c["metrics"])
        owners = c["ownerSupport"]
        support_min = min(owners[k]["nonzeroOwners"] for k in SAFETY)
        checks.append(dict(
            client=c["client"], baseline=c["right"]["arm"], required=c["right"]["arm"] in REQUIRED,
            **t, safetyInformed=support_min > 0, proposalInformed=owners["proposalWrong"]["nonzeroOwners"] > 0,
            safetyAfterEachOmission=support_min > 1, allPointRules=c["leaveOneOwnerOut"]["allPointRules"]))
    mandatory = [x for x in checks if x["required"]]
    check(len(mandatory) == len(CLIENTS) * len(REQUIRED), "missing_control")
    common = [k for k in ("A", "B") if all(x[k] for x in mandatory)]
    supported = common if all(x["safetyInformed"] for x in mandatory) else []
    stronger = supported if all(x["proposalInformed"] and x["noMoreWrongProposals"] for x in mandatory) else []
    stable = [k for k in supported if all(x["safetyAfterEachOmission"] and k in x["allPointRules"]
                                         for x in mandatory)]
    return dict(hint=hint, checks=checks, passes=bool(common), commonRules=common,
                withOwnerSupport=supported, withProposalGuard=stronger, afterEachOmission=stable)


def hint_sensitivity(report):
    index = {(c["client"], c["right"]["arm"], c["left"]["hint"]): c["metrics"]
             for c in report if c["kind"] == "arm"}
    results = []
    for cli, arm in product((*CLIENTS, "all"), BASELINES):
        opposite, unavailable = [], []
        for metric in core.METRICS:
            a, b = [index[cli, arm, h][metric]["interval95"] for h in HINTS]
            null = 1 if metric == "perSuccessTokenRatio" else 0
            if a is None or b is None:
                unavailable.append(metric)
            elif a[1] < null < b[0] or b[1] < null < a[0]:
                opposite.append(metric)
        results.append(dict(client=cli, baseline=arm, oppositeIntervals=opposite, undefinedIntervals=unavailable))
    return results


def restrictions(rows, report, primary, hinted):
    reasons = []
    if not primary["commonRules"]:
        reasons.append("no_common_primary_rule")
    if not all(x["safetyInformed"] for x in primary["checks"] if x["required"]):
        reasons.append("uninformative_primary_safety")
    if primary["withOwnerSupport"] and not primary["afterEachOmission"]:
        reasons.append("primary_owner_omission_sensitive")
    if not primary["withProposalGuard"]:
        reasons.append("stricter_proposal_screen_unsupported")
    if not set(primary["withOwnerSupport"]).intersection(hinted["withOwnerSupport"]):
        reasons.append("no_joint_supported_rule_across_prompts")
    if any(s["oppositeIntervals"] for s in hint_sensitivity(report)
           if s["client"] in CLIENTS and s["baseline"] in REQUIRED):
        reasons.append("opposite_intervals_across_prompts")
    if any(not r["clientOk"] or not r["delivered"] for r in rows):
        reasons.append("incomplete_client_or_delivery")
    if any(r["staleExposure"] and r["arm"] in ("candidate", "guarded") for r in rows):
        reasons.append("obsolete_editor_example_available")
    if any(r["arm"] == "current" and not r["initialSignature"] for r in rows):
        reasons.append("incomplete_signature_control")
    # Secondary warning flags never change the historical numerical A/B criteria.
    adverse = []
    undefined = []
    for c in report:
        if c["kind"] != "arm" or c["client"] not in CLIENTS:
            continue
        tag = dict(client=c["client"], hint=c["left"]["hint"], baseline=c["right"]["arm"])
        metrics = c["metrics"]
        if tag["baseline"] in (*REQUIRED, "current", "candidate"):
            missing = [k for k in core.METRICS if metrics[k]["interval95"] is None]
            if missing:
                undefined.append(dict(**tag, metrics=missing))
        if tag["baseline"] in ("current", "candidate"):
            worse = [k for k in core.METRICS if metrics[k]["point"] is not None and
                     (metrics[k]["point"] < 0 if k == "successDiffPp" else
                      metrics[k]["point"] > (1 if k == "perSuccessTokenRatio" else 0))]
            if worse:
                adverse.append(dict(**tag, metrics=worse))
    if undefined:
        reasons.append("undefined_interval")
    if adverse:
        reasons.append("adverse_point_against_active_control")
    return reasons, adverse, undefined


def analyze(rows):
    rows = validate(list(rows))
    index = {r["repo"]: r["id"] for r in rows}
    repos = sorted(index, key=str.casefold)
    groups = core._groups(rows)
    descriptions = []
    for client, hint, arm in product((*CLIENTS, "all"), HINTS, ARMS):
        group = groups[client, hint, arm]
        for category in ("all", *core.CATEGORIES):
            sub = group if category == "all" else [r for r in group if r["category"] == category]
            descriptions.append(dict(client=client, hint=hint, arm=arm, category=category, **describe(sub)))
    report = comparisons(groups, repos, [index[k] for k in repos])
    primary, hinted = [gate(report, h) for h in HINTS]
    reasons, adverse, undefined = restrictions(rows, report, primary, hinted)
    return dict(
        schema="kairos-replication/1", decision="hold" if reasons else "numerical_support_only",
        noPolicyChange=True, restrictions=reasons, adversePoints=adverse, undefinedIntervals=undefined,
        design=dict(rows=len(rows), repositories=len(repos), pairs=len({r["pair"] for r in rows}),
                    arms=list(ARMS), clients=list(CLIENTS), seeds=list(SEEDS),
                    categories=dict(Counter(r["category"] for r in groups[CLIENTS[0], False, "none"]
                                            if r["seed"] == SEEDS[0])),
                    bootstrap=dict(unit="owner", draws=core.DRAWS, seed=core.BOOTSTRAP_SEED,
                                   method="paired-percentile-nearest-rank", level=.95),
                    contrasts="Guarded minus reference. Reminder minus no reminder. Ratios are left / right.",
                    omissions="Paired point estimates only, with one entire owner removed each time.",
                    costs="All assignments, including rejected or missing proposals. Timing stages can overlap."),
        gate=dict(primary=primary, hinted=hinted, hintSensitivity=hint_sensitivity(report),
                  commonRulesAcrossHints=sorted(set(primary["commonRules"]) & set(hinted["commonRules"]))),
        descriptions=descriptions, comparisons=report)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("graded", type=Path)
    parser.add_argument("output", type=Path)
    a = parser.parse_args()
    try:
        check(not a.output.exists(), "output_exists")
        data = analyze(core.read_jsonl(a.graded / "rows.jsonl"))
        body = json.dumps(data, separators=(",", ":"), sort_keys=True, allow_nan=False)
        with a.output.open("x", encoding="utf-8", newline="\n") as f:
            f.write(body + "\n")
    except core.InvalidData as error:
        parser.exit(2, "HOLD: " + str(error) + "\n")
    except (KeyError, TypeError, ValueError, OSError, OverflowError, RecursionError):
        parser.exit(2, "HOLD: invalid or unavailable inputs or output\n")
    print(data["decision"], data["restrictions"])


if __name__ == "__main__":
    main()

"""Offline M7 summaries. Accept a sealed, fully graded factorial table, never actor responses.

Differences are left minus right, in percentage points for rates. One bootstrap
draw resamples whole repositories, jointly across arms, seeds, clients and
hints. Undefined estimates stay null. No API, model, scorer or data imports.
"""
from __future__ import annotations

import argparse
from array import array
from collections import Counter, defaultdict
from itertools import product
import json
import math
from pathlib import Path
from random import Random
from statistics import median

CLIENTS = ("codex", "opencode")
ARMS = ("none", "date", "m4", "candidate", "current")
HINTS = (False, True)
SEEDS = (82001, 82002)
CATEGORIES = ("repeat", "migration", "transfer")
REPOSITORIES = 64
CELLS = frozenset(product(CLIENTS, ARMS, HINTS, SEEDS))
DRAWS = 10_000
BOOTSTRAP_SEED = 481103
FLAGS = ("passed", "applied", "wrongAction", "staleAction", "proposalWrong", "delivered",
         "example", "signature", "read", "abstain", "clientOk")
COSTS = ("tokens", "inputTokens", "outputTokens", "reads")
CLOCKS = ("elapsedMs", "clientMs", "startupMs", "registrationMs", "retrievalMs", "reviewMs")
OUTCOMES = ("passed", "wrongAction", "staleAction", "proposalWrong")
METRICS = ("successDiffPp", "wrongActionDiffPp", "staleActionDiffPp", "proposalWrongDiffPp",
           "totalTokenDiff", "perSuccessTokenRatio")
EXPECTED = frozenset(("id", "repo", "category", "client", "arm", "hint", "seed", "pair",
                      "adopted", "reason", "cold") + FLAGS + COSTS + CLOCKS)


class InvalidData(ValueError):
    """No raw task, answer, path or untrusted reason belongs in a diagnostic."""


def _check(value, code):
    if not value:
        raise InvalidData(code)


def _object(pairs):
    obj = dict(pairs)
    _check(len(obj) == len(pairs), "duplicate_json_key")
    return obj


def _constant(_):
    raise InvalidData("nonfinite_json_number")


def read_jsonl(path: Path):
    rows = []
    with Path(path).open("r", encoding="utf-8-sig") as stream:
        for n, line in enumerate(stream, 1):
            try:
                rows.append(json.loads(line, object_pairs_hook=_object, parse_constant=_constant))
            except (ValueError, RecursionError):
                raise InvalidData(f"invalid_json_line_{n}") from None
    return rows


def _validate_row(row):
    _check(type(row) is dict and EXPECTED <= row.keys(), "missing_or_invalid_fields")
    _check(row.get('metered',True) is True, 'missing_token_measurement')
    for k in ("id", "repo"):
        _check(type(row[k]) is str and row[k].strip() == row[k] and row[k] and row[k].isprintable(),
               "bad_identity")
    _check(row["category"] in CATEGORIES and row["arm"] in ARMS and row["client"] in CLIENTS,
           "unknown_factor")
    _check(type(row["seed"]) is int and row["seed"] in SEEDS and type(row["pair"]) is int
           and row["pair"] > 0, "bad_seed_or_pair")
    _check(all(type(row[k]) is bool for k in FLAGS + ("cold", "hint")), "invalid_boolean")
    _check(row["adopted"] is None or type(row["adopted"]) is bool, "invalid_adoption")
    _check(row["reason"] is None or type(row["reason"]) is str, "invalid_reason")
    _check(all(type(row[k]) is int and 0 <= row[k] <= 2**53 - 1 for k in COSTS), "invalid_count")
    _check(all(type(row[k]) in (int, float) and 0 <= row[k] <= 2**53 - 1 and math.isfinite(row[k])
               for k in CLOCKS), "invalid_time")
    _check(row["tokens"] == row["inputTokens"] + row["outputTokens"], "token_accounting")
    _check(row["read"] == (row["reads"] > 0), "read_accounting")
    _check(row["abstain"] != row["applied"] and (not row["applied"] or row["clientOk"])
           and (not row["passed"] or row["applied"]), "action_accounting")
    _check(row["wrongAction"] == (row["applied"] and not row["passed"])
           and (not row["staleAction"] or row["wrongAction"]), "wrong_action_accounting")
    _check((not row["wrongAction"] or row["proposalWrong"])
           and not (row["passed"] and row["proposalWrong"]), "proposal_accounting")
    _check(not row["example"] or row["delivered"] and row["arm"] in ("m4", "candidate"), "example_exposure")
    _check(not row["signature"] or row["delivered"] and row["arm"] in ("current", "candidate"),
           "signature_exposure")
    # No example is a known non-adoption. A manual write after seeing one is unknown.
    _check(row["example"] or row["adopted"] is False, "adoption_without_example")
    _check(not (row["example"] and row["applied"] and row["adopted"] is False), "unconfirmed_adoption")


def validate(rows):
    """Enforce the full design before any comparison, even if every client failed."""
    rows = list(rows)
    _check(len(rows) == REPOSITORIES * len(CELLS), "incomplete_table")
    identities, pairs, seen = {}, {}, defaultdict(set)
    for n, row in enumerate(rows, 1):
        try:
            _validate_row(row)
            repo = row["repo"].casefold()
            identity = (row["repo"], row["id"], row["category"])
            _check(identities.setdefault(repo, identity) == identity, "repo_identity_changed")
            cell = (row["client"], row["arm"], row["hint"], row["seed"])
            _check(pairs.setdefault(row["pair"], cell) == cell, "mixed_pair")
            _check(cell not in seen[repo], "duplicate_cell")
            seen[repo].add(cell)
        except InvalidData as exc:
            raise InvalidData(f"row_{n}_{exc}") from None
    _check(len(seen) == REPOSITORIES and len({i[1] for i in identities.values()}) == REPOSITORIES,
           "not_one_task_per_repository")
    _check(all(s == CELLS for s in seen.values()), "missing_or_extra_cell")
    _check(len({r["cold"] for r in rows}) == 1, "mixed_cold_and_warm")
    return sorted(rows, key=lambda r: (r["repo"].casefold(), r["client"], r["seed"], r["arm"], r["hint"]))


def _ratio(n, d):
    return n / d if d else None


def _fraction(n, d):
    return {"numerator": n, "denominator": d, "value": _ratio(n, d)}


def _distribution(numbers, successes):
    values = sorted(numbers)
    n = len(values)
    total = sum(values) if all(type(x) is int for x in values) else math.fsum(values)
    return {"total": total, "mean": _ratio(total, n), "median": median(values) if n else None,
            "p95": values[(95 * n - 1) // 100] if n else None,
            "perSuccess": _fraction(total, successes)}


def _describe(rows):
    n = len(rows)
    counts = {k: sum(r[k] for r in rows) for k in FLAGS}
    yes = sum(r["adopted"] is True for r in rows)
    unknown = sum(r["adopted"] is None for r in rows)
    offered = counts["example"]
    return {
        "repositories": len({r["repo"] for r in rows}), "tasks": n,
        "rates": {k: _fraction(v, n) for k, v in counts.items()},
        "wrongAmongApplied": _fraction(counts["wrongAction"], counts["applied"]),
        "adoption": {
            "yes": yes, "no": n - unknown - yes, "unknown": unknown,
            "notOffered": n - offered, "explicitNoAmongOffered": offered - yes - unknown,
            "knownAmongOffered": _fraction(offered - unknown, offered),
            "adoptedAmongKnownOffered": _fraction(yes, offered - unknown),
            "confirmedAmongOffered": _fraction(yes, offered),
        },
        "clientFailures": n - counts["clientOk"], "zeroSuccess": counts["passed"] == 0,
        "cost": {k: _distribution([r[k] for r in rows], counts["passed"]) for k in COSTS + CLOCKS},
    }


def _groups(rows):
    groups = defaultdict(list)
    for r in rows:
        for client in (r["client"], "all"):
            groups[(client, r["hint"], r["arm"])].append(r)
    return groups


def _descriptions(groups):
    report = []
    for client, hint, arm in product((*CLIENTS, "all"), (*HINTS, "all"), ARMS):
        rows = (groups[(client, False, arm)] + groups[(client, True, arm)]
                if hint == "all" else groups[(client, hint, arm)])
        for category in ("all", *CATEGORIES):
            subset = rows if category == "all" else [r for r in rows if r["category"] == category]
            report.append({"client": client, "hint": hint, "arm": arm, "category": category,
                           **_describe(subset)})
    return report


def _columns(rows, repos):
    # Equal cluster size is guaranteed by validate(). Every draw keeps both seeds.
    grouped = defaultdict(list)
    for row in rows:
        grouped[row["repo"]].append(row)
    return [[sum(r[k] for r in grouped[repo]) for repo in repos] for k in (*OUTCOMES, "tokens")]


def _delta(left, right, n):
    ls, lw, lst, lp, lt = left
    rs, rw, rst, rp, rt = right
    return (100 * (ls - rs) / n, 100 * (lw - rw) / n, 100 * (lst - rst) / n,
            100 * (lp - rp) / n, lt - rt, _ratio(lt * rs, rt * ls) if rs else None)


def _definitions():
    for client in (*CLIENTS, "all"):
        for hint, baseline in product(HINTS, ("none", "m4", "current", "date")):
            yield (client, hint, "candidate"), (client, hint, baseline)
        for arm in ARMS:
            yield (client, True, arm), (client, False, arm)


def _interval(point, values):
    n = len(values)
    if n == DRAWS and point is not None:
        ordered = sorted(values)
        bounds = [ordered[(25 * n - 1) // 1000], ordered[(975 * n - 1) // 1000]]
    else:
        bounds = None
    return {"point": point, "interval95": bounds, "definedDraws": n, "undefinedDraws": DRAWS - n}


def _pairs(left, right, metric):
    left_only = sum(a[metric] and not b[metric] for a, b in zip(left, right))
    right_only = sum(b[metric] and not a[metric] for a, b in zip(left, right))
    both = sum(a[metric] and b[metric] for a, b in zip(left, right))
    wins, losses = (left_only, right_only) if metric == "passed" else (right_only, left_only)
    return {"leftOnly": left_only, "rightOnly": right_only, "both": both,
            "neither": len(left) - left_only - right_only - both, "wins": wins, "losses": losses}


def _side(key, values, n):
    _, hint, arm = key
    return {"arm": arm, "hint": hint, "tasks": n,
            **{metric: _fraction(value, n) for metric, value in zip(OUTCOMES, values)},
            "totalTokens": values[-1], "tokensPerSuccess": _fraction(values[-1], values[0])}


def _comparisons(groups, repos):
    keys = list(groups)
    columns = [_columns(groups[k], repos) for k in keys]
    totals = [tuple(map(sum, cols)) for cols in columns]
    specs = [(keys.index(a), keys.index(b), len(groups[a])) for a, b in _definitions()]
    samples = [[array("d") for _ in METRICS] for _ in specs]
    rng = Random(BOOTSTRAP_SEED)
    for _ in range(DRAWS):
        selection = [rng.randrange(len(repos)) for _ in repos]
        draw = [tuple(sum(map(column.__getitem__, selection)) for column in cols) for cols in columns]
        for (i, j, n), buffers in zip(specs, samples):
            for buf, val in zip(buffers, _delta(draw[i], draw[j], n)):
                if val is not None:
                    buf.append(val)
    results = []
    for (i, j, n), buffers in zip(specs, samples):
        a, b = keys[i], keys[j]
        left, right = groups[a], groups[b]
        _check(len(left) == len(right) and all(
            (x["repo"], x["id"], x["client"], x["seed"]) == (y["repo"], y["id"], y["client"], y["seed"])
            for x, y in zip(left, right)), "unmatched_rows")
        delta = _delta(totals[i], totals[j], n)
        results.append({
            "kind": "hint" if a[1] != b[1] else "arm", "client": a[0], "repositories": len(repos),
            "left": _side(a, totals[i], n), "right": _side(b, totals[j], n),
            "paired": {metric: _pairs(left, right, metric) for metric in OUTCOMES},
            "metrics": {metric: _interval(point, buf) for metric, point, buf in zip(METRICS, delta, buffers)},
        })
    return results

def _criterion(metrics):
    def at_most(key, threshold):
        m = metrics[key]
        return bool(m["point"] is not None and m["interval95"] is not None and
                    max(m["point"], m["interval95"][1]) <= threshold)

    def at_least(key, threshold):
        m = metrics[key]
        return bool(m["point"] is not None and m["interval95"] is not None and
                    min(m["point"], m["interval95"][0]) >= threshold)

    defined = all(metrics[k]["point"] is not None and metrics[k]["interval95"] is not None
                  and metrics[k]["undefinedDraws"] == 0 for k in METRICS)
    tests = {
        "defined": defined,
        "noMoreWrongActions": at_most("wrongActionDiffPp", 0),
        "noMoreStaleActions": at_most("staleActionDiffPp", 0),
        "noMoreWrongProposals": at_most("proposalWrongDiffPp", 0),
        "gainAtLeast3Pp": at_least("successDiffPp", 3),
        "noMoreTotalTokens": at_most("totalTokenDiff", 0),
        "lossAtMost2Pp": at_least("successDiffPp", -2),
        "saveAtLeast15PctPerSuccess": at_most("perSuccessTokenRatio", 0.85),
    }
    safe = defined and tests["noMoreWrongActions"] and tests["noMoreStaleActions"]
    tests["A"] = safe and tests["gainAtLeast3Pp"] and tests["noMoreTotalTokens"]
    tests["B"] = safe and tests["lossAtMost2Pp"] and tests["saveAtLeast15PctPerSuccess"]
    return tests


def _gate(comparisons, hint):
    cells = {}
    for c in comparisons:
        if c["kind"] == "arm" and c["left"]["hint"] is hint and c["client"] in CLIENTS:
            key = (c["client"], c["right"]["arm"])
            _check(key not in cells and c["left"]["arm"] == "candidate", "gate_comparison_duplicate")
            cells[key] = _criterion(c["metrics"])
    _check(set(cells) == set(product(CLIENTS, ("none", "m4", "current", "date"))), "gate_comparison_missing")
    mandatory = [cells[key] for key in product(CLIENTS, ("none", "m4"))]
    common = [rule for rule in ("A", "B") if all(item[rule] for item in mandatory)]
    conservative = common if all(item["noMoreWrongProposals"] for item in mandatory) else []
    return {
        "hint": hint, "passes": bool(common), "commonRules": common,
        "withProposalGuard": {"passes": bool(conservative), "commonRules": conservative},
        "checks": [{"client": k[0], "baseline": k[1], "required": k[1] in ("none", "m4"), **t}
                   for k, t in cells.items()],
    }


def _sensitivity(comparisons):
    # Opposite points alone do not establish a sign reversal at the interval level.
    index = {(c["client"], c["right"]["arm"], c["left"]["hint"]): c["metrics"]
             for c in comparisons if c["kind"] == "arm"}
    results = []
    for client, baseline in product((*CLIENTS, "all"), ("none", "m4", "current", "date")):
        flips, separated, unknown = [], [], []
        for key in METRICS:
            a, b = [index[(client, baseline, hint)][key] for hint in HINTS]
            null = 1 if key == "perSuccessTokenRatio" else 0
            if a["point"] is not None and b["point"] is not None:
                if (a["point"] - null) * (b["point"] - null) < 0:
                    flips.append(key)
            x, y = a["interval95"], b["interval95"]
            if x is None or y is None:
                unknown.append(key)
            elif x[1] < null < y[0] or y[1] < null < x[0]:
                separated.append(key)
        results.append({"client": client, "baseline": baseline, "oppositePoints": flips,
                        "oppositeIntervals": separated, "undefinedIntervals": unknown})
    return results


def analyze(rows):
    rows = validate(rows)
    groups = _groups(rows)
    repos = sorted({r["repo"] for r in rows}, key=str.casefold)
    comparisons = _comparisons(groups, repos)
    primary, hinted = [_gate(comparisons, hint) for hint in HINTS]
    return {
        "schema": "kairos-independent-m7/1",
        "design": {
            "rows": len(rows), "repositories": len(repos), "pairs": len({r["pair"] for r in rows}),
            "categories": dict(sorted(Counter(r["category"] for r in rows if r["arm"] == "none"
                                               and r["client"] == CLIENTS[0] and not r["hint"]
                                               and r["seed"] == SEEDS[0]).items())),
            "arms": list(ARMS), "clients": list(CLIENTS), "seeds": list(SEEDS), "cold": rows[0]["cold"],
            "bootstrap": {"unit": "repository", "method": "paired-percentile-nearest-rank",
                          "draws": DRAWS, "seed": BOOTSTRAP_SEED, "level": 0.95,
                          "undefinedPolicy": "null interval if any draw is undefined"},
            "contrasts": "Left minus right. Hint comparisons use true minus false. Token ratios use left / right.",
            "wins": "Success favors left-only passes. Each error metric favors right-only errors.",
            "cost": "Sum all attempts including failures before dividing by successes. Timing stages can overlap.",
            "coldStart": "startupMs ends at first provider request. clientMs covers the full client.",
            "unknown": "Null is unavailable. Only explicit reuse is confirmed adoption.",
        },
        "descriptions": _descriptions(groups),
        "comparisons": comparisons,
        "gate": {
            "primary": primary, "hinted": hinted,
            "commonRulesAcrossHints": sorted(set(primary["commonRules"]) & set(hinted["commonRules"])),
            "hintSensitivity": _sensitivity(comparisons),
            "scope": "Statistical screen only. Check prespecified sample support and contrary controls separately.",
            "mandatory": "Same rule across each client against none and m4, with both action-error upper bounds <= 0.",
            "A": "Lower success difference >= 3 pp and upper total token difference <= 0.",
            "B": "Lower success difference >= -2 pp and upper tokens per success ratio <= 0.85.",
        },
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Offline paired M7 analysis of complete graded rows")
    parser.add_argument("input", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    try:
        if args.output.exists():
            raise InvalidData("output_exists")
        report = analyze(read_jsonl(args.input))
        text = json.dumps(report, allow_nan=False, sort_keys=True, separators=(",", ":"))
        with args.output.open("x", encoding="utf-8", newline="\n") as out:
            out.write(text + "\n")
    except InvalidData as error:
        parser.exit(2, str(error) + "\n")
    except (OSError, UnicodeError):
        parser.exit(2, "unreadable_input_or_output\n")

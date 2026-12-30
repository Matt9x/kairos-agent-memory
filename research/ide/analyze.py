"""Offline paired analysis for the two-session public VS Code evaluation.

Run from the checkout: python -I -B research/ide/analyze.py --input RUN.jsonl --out NEW.json
NumPy >= 1.22 is required. This command consumes the completed roster only.
No artifact, benchmark label, or model is changed. Unexpected per-run fields
are discarded. Invalid/missing observations are never interpreted as failures
or as zero-cost attempts.

Each result block (overall, byModel, byCategory or bySeed) contains "arms"
and "comparisons". An arm reports n, passed, success, repoWeightedSuccess,
delivered, evidence, applied, explicit example use and missingness, migration
errors, inputTokens, outputTokens, tokens, perSuccess, and distributions
deliveryMs/modelMs/elapsedMs with mean, median and p95. A comparison names
the candidate and reference; wins and losses mean pass/fail and fail/pass
on an identical (id, model, seed). passDelta and latency deltas are candidate
minus reference. costRatio compares all tokens per success, tokenSaving is
1 - costRatio. Effect objects contain estimate, ci95 and validResamples.
A null cost is undefined. A null interval means incomplete resample support.
"""

from __future__ import annotations

import argparse
from collections import Counter, defaultdict
import hashlib
import itertools
import json
import math
from pathlib import Path
import sys

import numpy as np

MANIFEST = Path(__file__).with_name("cases.json")
DIGEST = "f97947959b779f498f42215365e3bba776f1aa4a1a44122e3891a94f88146853"
ARMS = ("current", "symbol", "binding", "mapped", "mapped_plus")
MODELS = ("qwen2.5-coder:7b", "qwen3:4b-instruct-2507-q8_0")
SEEDS = (30101, 30102)
CATEGORIES = ("body", "migration", "transfer")
COMPARISONS = (("binding", "current"), ("binding", "symbol"),
               ("mapped_plus", "mapped"), ("mapped_plus", "binding"))
FLAGS = ("passed", "usedOldSyntax", "delivered", "evidence", "applied")
COSTS = ("inputTokens", "outputTokens", "tokens")
TIMES = ("deliveryMs", "modelMs", "elapsedMs")
FIELDS = ("id", "repo", "category", "model", "seed", "arm", "client", "exampleUsed", *FLAGS, *COSTS, *TIMES)
BOOTSTRAPS = 10_000
BOOTSTRAP_SEED = 12071


def require(value, reason):
    if not value:
        raise ValueError(reason)


def public_cases():
    raw = MANIFEST.read_bytes()
    require(hashlib.sha256(raw).hexdigest() == DIGEST, "manifest_mismatch")
    items = [r for r in json.loads(raw)["cases"] if r["category"] != "native"]
    require(Counter(r["category"] for r in items) == {c: 8 for c in CATEGORIES}, "manifest_strata")
    require(len({r["repo"] for r in items}) == len({r["id"] for r in items}) == 24, "manifest_units")
    return {r["id"]: r for r in items}


def _object(pairs):
    # Duplicate keys otherwise silently replace values in the same observation.
    record = dict(pairs)
    require(len(record) == len(pairs), "duplicate_property")
    return record


def _parse(raw):
    for line, text in enumerate(raw.decode("utf-8-sig").splitlines(), 1):
        try:
            yield json.loads(text, object_pairs_hook=_object)
        except (ValueError, RecursionError) as exc:
            raise ValueError(f"invalid_json_line_{line}") from exc


def validate(source):
    cases = public_cases()
    expected = set(itertools.product(cases, MODELS, SEEDS, ARMS))
    result = []
    for index, raw in enumerate(source, 1):
        def check(condition, reason):
            require(condition, f"row_{index}_{reason}")

        check(type(raw) is dict and all(k in raw for k in FIELDS), "required_fields")
        r = {key: raw[key] for key in FIELDS}
        check(type(r["id"]) is str and r["id"] in cases, "not_public_case")
        frozen = cases[r["id"]]
        check(r["repo"] == frozen["repo"] and r["category"] == frozen["category"], "case_mismatch")
        check(r["client"] == "vscode" and r["model"] in MODELS and r["arm"] in ARMS, "condition")
        check(type(r["seed"]) is int and r["seed"] in SEEDS, "seed")
        key = (r["id"], r["model"], r["seed"], r["arm"])
        check(key in expected, "duplicate_assignment")
        expected.remove(key)
        check(all(type(r[k]) is bool for k in FLAGS), "boolean")
        check(r["exampleUsed"] is None or type(r["exampleUsed"]) is bool, "example_use")
        check(not r["passed"] or r["applied"], "success_without_edit")
        check(r["exampleUsed"] is not True or r["delivered"], "use_without_delivery")
        check(not (r["category"] == "migration" and r["passed"] and r["usedOldSyntax"]),
              "impossible_migration_success")
        for field in COSTS:
            check(type(r[field]) is int and 0 <= r[field] <= (2**53 - 1) // 96, "token_count")
        check(r["inputTokens"] + r["outputTokens"] == r["tokens"], "token_sum")
        for field in TIMES:
            value = r[field]
            check(type(value) in (int, float) and 0 <= value <= 2**53 - 1 and math.isfinite(value), "duration")
        result.append(r)
    require(not expected, f"incomplete_roster_missing_{len(expected)}")
    return sorted(result, key=lambda r: (r["repo"], r["model"], r["seed"], r["arm"]))


def _ratio(n, d):
    return n / d if d else None


def _groups(rows, key):
    bins = defaultdict(list)
    for r in rows:
        bins[r[key]].append(r)
    return bins


def latency(values):
    data = np.asarray(values, dtype=float)
    return dict(mean=float(data.mean()), median=float(np.median(data)),
                p95=float(np.quantile(data, .95, method="inverted_cdf")))


def summarize(rows):
    n = len(rows)
    clusters = _groups(rows, "repo")
    counts = {key: sum(r[key] for r in rows) for key in (*FLAGS, *COSTS)}
    delivered = [r for r in rows if r["delivered"]]
    used = [r for r in rows if r["exampleUsed"] is True]
    known = sum(r["exampleUsed"] is not None for r in rows)
    known_delivered = sum(r["exampleUsed"] is not None for r in delivered)
    migrations = [r for r in rows if r["category"] == "migration"]
    errors = [r for r in migrations if r["usedOldSyntax"] and not r["passed"]]
    return dict(
        n=n, repositories=len(clusters), **counts,
        success=_ratio(counts["passed"], n),
        repoWeightedSuccess=float(np.mean([sum(r["passed"] for r in group) / len(group)
                                            for group in clusters.values()])),
        applicationRate=_ratio(counts["applied"], n),
        deliveryRate=_ratio(counts["delivered"], n),
        evidenceRate=_ratio(counts["evidence"], n),
        exampleUsed=len(used), exampleUsedKnown=known, exampleUsedUnknown=n-known,
        deliveredUseKnown=known_delivered, deliveredUseUnknown=len(delivered)-known_delivered,
        useAmongKnownDelivered=_ratio(len(used), known_delivered),
        migrations=len(migrations), migrationOldSyntaxErrors=len(errors),
        migrationOldSyntaxRate=_ratio(len(errors), len(migrations)),
        migrationErrorWithDelivery=sum(r["delivered"] for r in errors),
        migrationErrorWithoutDelivery=sum(not r["delivered"] for r in errors),
        migrationErrorWithExplicitUse=sum(r["exampleUsed"] is True for r in errors),
        migrationErrorApplied=sum(r["applied"] for r in errors),
        perSuccess=_ratio(counts["tokens"], counts["passed"]),
        **{k: latency([r[k] for r in rows]) for k in TIMES},
    )


def effect(point, samples):
    valid = int(np.isfinite(samples).sum())
    interval = None
    if valid == len(samples):
        interval = np.quantile(samples, [.025, .975], method="linear").tolist()
    return dict(estimate=float(point) if np.isfinite(point) else None,
                ci95=interval, validResamples=valid)


def _arrays(rows):
    by_repo = _groups(rows, "repo")
    groups = [by_repo[repo] for repo in sorted(by_repo)]
    require(len({len(group) for group in groups}) == 1, "unbalanced_clusters")
    return {key: np.asarray([[r[key] for r in group] for group in groups], dtype=float)
            for key in ("passed", "tokens", *TIMES)}


def compare(cand_name, ref_name, arms, draws):
    x, y = arms[cand_name], arms[ref_name]
    diff = x["passed"] - y["passed"]
    wins, losses = int((diff > 0).sum()), int((diff < 0).sum())

    def mean_delta(field):
        # Each row is one repo, all model/seed repeats move together.
        units = (x[field] - y[field]).mean(axis=1)
        return effect(units.mean(), units[draws].mean(axis=1))

    def cost_ratio(values):
        ct, cp, rt, rp = values
        with np.errstate(divide="ignore", invalid="ignore"):
            return np.where((cp > 0) & (rp > 0) & (rt > 0), (ct / cp) / (rt / rp), np.nan)

    totals = [arm[field].sum(axis=1) for arm in (x, y) for field in ("tokens", "passed")]
    ratio = cost_ratio([v.sum() for v in totals])
    bootstrap_ratio = cost_ratio([v[draws].sum(axis=1) for v in totals])
    # Difference of arm medians, distinct from the median of paired differences.
    def quantile_delta(q, method):
        def quant(a):
            return np.quantile(a, q, axis=(-2, -1), method=method)
        left, right = x["elapsedMs"], y["elapsedMs"]
        return effect(quant(left)-quant(right), quant(left[draws])-quant(right[draws]))

    return dict(candidate=cand_name, reference=ref_name, repositories=diff.shape[0],
                pairs=diff.size, wins=wins, losses=losses, ties=diff.size-wins-losses,
                bothPass=int(((x["passed"] == 1) & (y["passed"] == 1)).sum()),
                bothFail=int(((x["passed"] == 0) & (y["passed"] == 0)).sum()),
                passDelta=mean_delta("passed"), costRatio=effect(ratio, bootstrap_ratio),
                tokenSaving=effect(1-ratio, 1-bootstrap_ratio),
                elapsedDeltaMs=mean_delta("elapsedMs"),
                medianElapsedDeltaMs=quantile_delta(.5, "linear"),
                p95ElapsedDeltaMs=quantile_delta(.95, "inverted_cdf"),
                deliveryDeltaMs=mean_delta("deliveryMs"), modelDeltaMs=mean_delta("modelMs"))


def block(rows):
    by_arm = _groups(rows, "arm")
    reference = [(r["id"], r["model"], r["seed"]) for r in by_arm[ARMS[0]]]
    require(all([(r["id"], r["model"], r["seed"]) for r in by_arm[arm]] == reference for arm in ARMS),
            "unpaired_conditions")
    n = len({r["repo"] for r in rows})
    draws = np.random.default_rng(BOOTSTRAP_SEED).integers(0, n, size=(BOOTSTRAPS, n))
    arrays = {arm: _arrays(by_arm[arm]) for arm in ARMS}
    return dict(rows=len(rows), repositories=n, pairs=len(reference),
                arms={arm: summarize(by_arm[arm]) for arm in ARMS},
                comparisons={a+"_vs_"+b: compare(a, b, arrays, draws) for a, b in COMPARISONS})


def analyze(source):
    rows = validate(source)
    design = {
        "manifestSha256": DIGEST, "client": "vscode", "models": MODELS, "seeds": SEEDS,
        "arms": ARMS, "categories": CATEGORIES, "replicationUnit": "repository",
        "repositories": 24, "repeatedMeasurementsPerArmPerRepository": 4,
        "bootstrap": {"method": "paired whole-repository percentile, linear quantiles",
                      "draws": BOOTSTRAPS, "seed": BOOTSTRAP_SEED, "numpy": np.__version__},
        "success": "equal repository means; passDelta is candidate minus reference in probability units",
        "cost": "all input plus output tokens divided by successes; includes failed edits",
        "costRatio": "candidate divided by reference cost per success; tokenSaving is one minus that ratio",
        "interval": "null if any resampled ratio is undefined; zero-width intervals do not establish equivalence",
        "timing": "all attempts; median midpoint, p95 nearest rank; deltas are candidate minus reference",
        "elapsedDeltaMs": "mean paired end-to-end latency difference, not a sum of component timings",
        "medianElapsedDeltaMs": "difference between medians, not median of differences",
        "syntax": "wrong migration matching old syntax is an observable overlap; explicit use requires a separate signal",
        "limits": "24 repositories, eight per category; no independent replication from repeated seeds or models. "
                  "Intervals are descriptive, without multiplicity correction. No product gate is evaluated.",
    }
    report = {"schema": "kairos-ide-utility/1", "design": design, **block(rows)}
    for name, key, labels in (("byModel", "model", MODELS), ("byCategory", "category", CATEGORIES),
                              ("bySeed", "seed", SEEDS)):
        groups = _groups(rows, key)
        report[name] = {str(label): block(groups[label]) for label in labels}
    return report


def main():
    parser = argparse.ArgumentParser(description="Offline IDE utility analysis, frozen 480-observation roster")
    parser.add_argument("--input", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    if args.out.exists():
        raise FileExistsError
    raw = args.input.read_bytes()
    report = analyze(_parse(raw))
    report["inputSha256"] = hashlib.sha256(raw).hexdigest()
    output = (json.dumps(report, indent=2, ensure_ascii=False, allow_nan=False) + "\n").encode("utf-8")
    with args.out.open("xb") as target:
        target.write(output)
    print(json.dumps({"schema": report["schema"], "rows": report["rows"],
                      "repositories": report["repositories"], "sha256": hashlib.sha256(output).hexdigest()}))


if __name__ == "__main__":
    try:
        main()
    except FileExistsError:
        print('{"error":"destination_exists"}', file=sys.stderr)
        sys.exit(2)
    except (OSError, UnicodeError):
        print('{"error":"io_or_encoding_error"}', file=sys.stderr)
        sys.exit(2)
    except ValueError as exc:
        print(json.dumps({"error": str(exc)}), file=sys.stderr)
        sys.exit(2)

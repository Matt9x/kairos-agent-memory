"""Offline, paired analysis of the follow-up IDE delivery study (standard library).

    python -I -B research/ide/effect_analysis.py --input rows.jsonl --out NEW.json

The upstream collector verifies the signed-off assignment and saved files.
This reader independently checks the complete factorial roster and trial costs.
An observation is one task in one model/seed/arm. A "pair" in the input is an
IDE restart pair; comparisons pair observations on task, model and seed.
"""
import argparse
from collections import Counter, defaultdict
import hashlib
import json
import math
from pathlib import Path
import random
import statistics
import sys

ARMS = ("no_context", "discretionary", "forced", "push", "product")
REFERENCES = ARMS[:3]
MODELS = ("qwen2.5-coder:7b", "qwen3:4b-instruct-2507-q8_0")
SEEDS = (40111, 40112)
CATEGORIES = {"migration": 14, "body": 8, "transfer": 8}
TASKS = sum(CATEGORIES.values())
BLOCKS = len(MODELS) * len(SEEDS) * len(ARMS)
FLAGS = ("passed", "applied", "delivered", "evidence", "inspected", "proposalOld", "usedOldSyntax")
COSTS = ("calls", "tokens", "inputTokens", "outputTokens")
FIELDS = ("id", "repo", "category", "arm", "model", "seed", "pair", "elapsedMs", "reason", *FLAGS, *COSTS)
DRAWS = 10_000
RNG_SEED = 71031


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


def _object(pairs):
    obj = dict(pairs)
    require(len(obj) == len(pairs), "duplicate_field")
    return obj


def parse(raw):
    for i, line in enumerate(raw.decode("utf-8-sig").splitlines(), 1):
        try:
            yield json.loads(line, object_pairs_hook=_object)
        except (ValueError, RecursionError):
            raise ValueError(f"invalid_json_line_{i}") from None


def validate(source):
    meta, groups, seen, rows = {}, {}, set(), []
    for i, raw in enumerate(source, 1):
        def check(ok, reason):
            require(ok, f"row_{i}_{reason}")

        check(type(raw) is dict and all(k in raw for k in FIELDS), "fields")
        r = {k: raw[k] for k in FIELDS}
        for key in ("id", "repo", "category", "arm", "model"):
            value = r[key]
            check(type(value) is str and value and value == value.strip(), "label")
        check(type(r["reason"]) is str, "reason")
        check(r["category"] in CATEGORIES and r["model"] in MODELS and r["arm"] in ARMS, "condition")
        check(type(r["seed"]) is int and r["seed"] in SEEDS, "seed")
        check(type(r["pair"]) is int and 1 <= r["pair"] <= BLOCKS, "pair")
        check(all(type(r[k]) is bool for k in FLAGS), "flag")
        check(all(type(r[k]) is int and 0 <= r[k] <= (2**53-1) // (TASKS*BLOCKS) for k in COSTS), "cost")
        check(r["calls"] > 0 and r["tokens"] == r["inputTokens"] + r["outputTokens"], "usage")
        ms = r["elapsedMs"]
        check(type(ms) in (float, int) and 0 <= ms < 2**53 and math.isfinite(ms), "latency")
        check(r["applied"] or not (r["passed"] or r["usedOldSyntax"]), "no_saved_edit")
        check(not (r["passed"] and r["category"] == "migration" and r["usedOldSyntax"]), "migration_pass")
        arm = r["arm"]
        check(arm == "discretionary" or r["inspected"] == (arm == "forced"), "inspection")
        if arm == "no_context" or (arm == "discretionary" and not r["inspected"]):
            check(not (r["delivered"] or r["evidence"]), "unexpected_context")
        identity = (r["repo"], r["category"])
        check(meta.setdefault(r["id"], identity) == identity, "task_metadata")
        block = (r["model"], r["seed"], arm)
        check(groups.setdefault(r["pair"], block) == block, "mixed_session")
        slot = (r["id"], *block)
        check(slot not in seen, "duplicate_observation")
        seen.add(slot)
        rows.append(r)

    # 30 distinct tasks × 20 possible blocks, each slot unique. A bijection
    # from restart pairs to blocks implies 30 distinct tasks in every pair.
    require(Counter(c for _, c in meta.values()) == CATEGORIES, "task_roster")
    require(len(rows) == TASKS * BLOCKS, "incomplete_roster")
    require(len(groups) == len(set(groups.values())) == BLOCKS, "restart_pairs")
    return sorted(rows, key=lambda r: (r["repo"], r["id"], r["model"], r["seed"], r["arm"]))


def groups(rows, key):
    result = defaultdict(list)
    for r in rows:
        result[r[key]].append(r)
    return result


def ratio(a, b):
    return a / b if b else None


def summarize(rows):
    n = len(rows)
    repo = groups(rows, "repo")
    counts = {k: sum(r[k] for r in rows) for k in (*FLAGS, *COSTS)}
    migration = [r for r in rows if r["category"] == "migration"]
    stale = sum(r["usedOldSyntax"] for r in migration)
    times = [r["elapsedMs"] for r in rows]
    return dict(
        n=n, repositories=len(repo), **counts,
        success=counts["passed"] / n,
        repoWeightedSuccess=statistics.fmean(sum(r["passed"] for r in rr) / len(rr) for rr in repo.values()),
        perSuccess=ratio(counts["tokens"], counts["passed"]),
        elapsedMs=dict(mean=statistics.fmean(times), median=statistics.median(times)),
        rejected=n-counts["applied"], appliedErrors=counts["applied"]-counts["passed"],
        inspectedRate=counts["inspected"] / n, deliveryRate=counts["delivered"] / n,
        evidenceRate=counts["evidence"] / n,
        migrations=len(migration), migrationOldSyntaxErrors=stale,
        migrationOldSyntaxRate=ratio(stale, len(migration)),
        migrationOldProposals=sum(r["proposalOld"] for r in migration),
        migrationExampleDeliveries=sum(r["delivered"] for r in migration),
    )


def effect(point, values):
    valid = sorted(v for v in values if v is not None)
    interval = None
    if len(valid) == len(values):
        interval = []
        for q in (.025, .975):
            pos = q * (len(valid)-1)
            lo = int(pos)
            interval.append(valid[lo] + (valid[math.ceil(pos)] - valid[lo]) * (pos-lo))
    return dict(estimate=point, ci95=interval, validResamples=len(valid))


def draws(n):
    rng = random.Random(RNG_SEED)
    for _ in range(DRAWS):
        yield [rng.randrange(n) for _ in range(n)]


def compare(candidate, reference):
    # Validated, sorted rows guarantee matching (repo, task, model, seed).
    score = [int(a["passed"]) - int(b["passed"]) for a, b in zip(candidate, reference, strict=True)]
    a, b = groups(candidate, "repo"), groups(reference, "repo")
    clusters = []
    for repo in sorted(a):
        left, right = a[repo], b[repo]
        n = len(left)
        ap, bp, at, bt = (sum(r[k] for r in rr) for k in ("passed", "tokens") for rr in (left, right))
        delay = math.fsum(x["elapsedMs"]-y["elapsedMs"] for x, y in zip(left, right, strict=True))
        clusters.append((n, ap, bp, at, bt, delay, (ap-bp)/n))

    def estimates(sample):
        n, ap, bp, at, bt, delay, equal = map(sum, zip(*sample))
        # Repeated repositories contain unequal task counts. Express each
        # resampled token difference at the original number of attempts.
        token_delta = at - bt if n == len(score) else (at-bt) * len(score) / n
        return dict(passDelta=equal/len(sample), rawPassDelta=(ap-bp)/n, totalTokenDelta=token_delta,
                    costRatio=ratio(at*bp, bt*ap) if bp else None, elapsedDeltaMs=delay/n)

    point = estimates(clusters)
    samples = {k: [] for k in point}
    for indices in draws(len(clusters)):
        for key, value in estimates([clusters[i] for i in indices]).items():
            samples[key].append(value)
    return dict(
        candidate=candidate[0]["arm"], reference=reference[0]["arm"],
        repositories=len(clusters), pairs=len(score),
        wins=score.count(1), losses=score.count(-1), ties=score.count(0),
        bothPass=sum(x["passed"] and y["passed"] for x, y in zip(candidate, reference)),
        bothFail=sum(not x["passed"] and not y["passed"] for x, y in zip(candidate, reference)),
        **{k: effect(v, samples[k]) for k, v in point.items()},
    )


def block(rows, contrasts=False):
    arms = groups(rows, "arm")
    report = dict(rows=len(rows), repositories=len(groups(rows, "repo")), tasks=len(groups(rows, "id")),
                  pairs=len(arms["push"]), arms={k: summarize(arms[k]) for k in ARMS})
    if contrasts:
        report["comparisons"] = {"push_vs_" + k: compare(arms["push"], arms[k]) for k in REFERENCES}
    return report


def analyze(source):
    rows = validate(source)
    category, model = groups(rows, "category"), groups(rows, "model")
    design = dict(
        models=MODELS, seeds=SEEDS, arms=ARMS, tasks=CATEGORIES, restartPairs=BLOCKS,
        pairing="task, model, seed; wins and losses are observation counts",
        bootstrap=dict(method="paired whole repositories, sorted by name, random.Random.randrange",
                       draws=DRAWS, seed=RNG_SEED, ci95="descriptive linear percentile, no multiplicity adjustment"),
        passDelta="push minus reference, probability units, equal weight per repository",
        rawPassDelta="push minus reference, probability units, equal weight per observation",
        totalTokenDelta="push minus reference including failures, standardized to original trial count",
        costRatio="push / reference for all tokens per success; null for undefined ratios or incomplete intervals",
        elapsedDeltaMs="mean paired difference over observations, including rejected responses",
        rejected="no applied edit; appliedErrors are saved edits that failed",
        migration="old proposal and saved syntax overlap are separate. Neither establishes the reason for reuse.",
        limits="Product is descriptive only. No causal claim about human effort or generalization.",
    )
    return {
        "schema": "kairos-ide-effects/1", "design": design, **block(rows, True),
        "reusable": block([r for r in rows if r["category"] != "migration"], True),
        "byCategory": {k: block(category[k], k == "migration") for k in CATEGORIES},
        "byModel": {k: block(model[k]) for k in MODELS},
    }


def main():
    ap = argparse.ArgumentParser(description="Offline paired IDE delivery analysis")
    ap.add_argument("--input", required=True, type=Path)
    ap.add_argument("--out", required=True, type=Path)
    args = ap.parse_args()
    if args.out.exists():
        raise FileExistsError
    raw = args.input.read_bytes()
    result = analyze(parse(raw))
    result["inputSha256"] = hashlib.sha256(raw).hexdigest()
    payload = (json.dumps(result, ensure_ascii=False, allow_nan=False, indent=2) + "\n").encode()
    with args.out.open("xb") as output:
        output.write(payload)
    print(json.dumps(dict(schema=result["schema"], rows=result["rows"], repositories=result["repositories"],
                          sha256=hashlib.sha256(payload).hexdigest())))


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

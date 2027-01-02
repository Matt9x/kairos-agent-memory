"""Render the Kairos IDE delivery follow-up as a self-contained, offline HTML file.

    python -I -B render.py --input <collected_directory> --out <new_file.html>

Requires only Python 3.10+ and the two local delivery.* template files.
The four inputs are the collector's rows, saved adapters, sessions and the
analysis summary. When available, the pinned experiment order in the parent
source directory adds human-readable API names. This reader verifies joins
and point estimates. It does not execute submitted Python, run a model, or
fit confidence intervals.
"""
from __future__ import annotations

import argparse
import base64
from collections import Counter, defaultdict
import hashlib
import html
import json
import math
from pathlib import Path
import statistics

HERE = Path(__file__).resolve().parent
ARMS = ("no_context", "discretionary", "forced", "push", "product")
MODELS = ("qwen2.5-coder:7b", "qwen3:4b-instruct-2507-q8_0")
SEEDS = (40111, 40112)
STRATA = {"migration": 14, "body": 8, "transfer": 8}
EFFECTS = ("passDelta", "rawPassDelta", "totalTokenDelta", "costRatio", "elapsedDeltaMs")
FLAGS = ("passed", "applied", "inspected", "delivered", "evidence", "proposalOld", "usedOldSyntax")
COUNTS = (*FLAGS, "inputTokens", "outputTokens", "tokens", "calls")


def check(test, message):
    if not test:
        raise ValueError(message)


def sha(data):
    return hashlib.sha256(data).hexdigest()


def read_json(raw):
    def unique(pairs):
        obj = dict(pairs)
        check(len(obj) == len(pairs), "duplicate JSON key")
        return obj
    return json.loads(raw, object_pairs_hook=unique)


def check_block(report, rows):
    """Reconcile totals in each published slice with its matching observations."""
    groups = {k: {} for k in ARMS}
    for r in rows:
        key = (r["id"], r["model"], r["seed"])
        arm = groups[r["arm"]]
        check(key not in arm, "duplicate assignment")
        arm[key] = r
    keys = groups["push"].keys()
    n = len(keys)
    repos = {r["repo"] for r in rows}
    check(n == report["pairs"] and len(rows) == report["rows"] and
          len(repos) == report["repositories"], "wrong block size")
    for name, arm in groups.items():
        a = report["arms"][name]
        check(arm.keys() == keys and a["n"] == n, "incomplete roster")
        for k in COUNTS:
            check(a[k] == sum(r[k] for r in arm.values()), "arm total mismatch")
        times = [r["elapsedMs"] for r in arm.values()]
        check(a["elapsedMs"]["median"] == statistics.median(times) and
              math.isclose(a["elapsedMs"]["mean"], statistics.fmean(times)), "latency mismatch")
        changed = [r for r in arm.values() if r["category"] == "migration"]
        check(a["migrationOldProposals"] == sum(r["proposalOld"] for r in changed) and
              a["migrationOldSyntaxErrors"] == sum(r["usedOldSyntax"] for r in changed),
              "old syntax mismatch")
    return groups


def compare_block(report, rows):
    groups = check_block(report, rows)
    result = {}
    for reference in ARMS[:3]:
        a, b = groups["push"], groups[reference]
        c = report["comparisons"]["push_vs_" + reference]
        diffs = [int(a[k]["passed"]) - int(b[k]["passed"]) for k in a]
        grouped = defaultdict(list)
        for k, diff in zip(a, diffs):
            grouped[a[k]["repo"]].append(diff)
            if reference == "forced" or (reference == "discretionary" and b[k]["inspected"]):
                check(a[k]["lastHash"] == b[k]["lastHash"], "unexpected final prompt")
        check(c["candidate"] == "push" and c["reference"] == reference and
              c["pairs"] == len(diffs) and c["wins"] == diffs.count(1) and
              c["losses"] == diffs.count(-1), "pair mismatch")
        ta, tb = (sum(r["tokens"] for r in arm.values()) for arm in (a, b))
        pa, pb = (sum(r["passed"] for r in arm.values()) for arm in (a, b))
        values = {
            "rawPassDelta": statistics.fmean(diffs),
            "passDelta": statistics.fmean(statistics.fmean(v) for v in grouped.values()),
            "totalTokenDelta": ta - tb,
            "costRatio": (ta * pb) / (tb * pa) if pa and pb and tb else None,
            "elapsedDeltaMs": statistics.fmean(a[k]["elapsedMs"] - b[k]["elapsedMs"] for k in a),
        }
        result[reference] = {}
        for key in EFFECTS:
            estimate, interval = c[key]["estimate"], c[key]["ci95"]
            expected = values[key]
            check(estimate is expected if expected is None
                  else math.isclose(estimate, expected, abs_tol=1e-9), "effect mismatch")
            check((interval is None and c[key]["validResamples"] < 10000) or
                  (interval is not None and c[key]["validResamples"] == 10000 and
                   len(interval) == 2 and interval[0] <= interval[1]), "invalid interval")
            result[reference][key] = interval
    return result


def collect(root, assignment=None):
    name = "summary.json" if (root / "summary.json").is_file() else "analysis.json"
    files = {key: (root / key).read_bytes() for key in ("rows.jsonl", "submissions.jsonl", "sessions.json", name)}
    hashes = {key: sha(raw) for key, raw in files.items()}
    report = read_json(files[name])
    check(report["schema"] == "kairos-ide-effects/1" and report["inputSha256"] == hashes["rows.jsonl"],
          "unexpected summary or row hash")
    design = report["design"]
    check(design["bootstrap"]["draws"] == 10000 and design["bootstrap"]["seed"] == 71031,
          "unexpected analysis design")
    session = read_json(files["sessions.json"])
    runs = {s["pair"]: s for s in session["entries"]}
    check(len(session["entries"]) == 20 and set(runs) == set(range(1, 21)) and
          session["versions"]["pilot"] is False, "not a complete main roster")
    for s in runs.values():
        check(s["newApp"] and s["newExtensionHost"] and s["installedVsix"] and
              s["editor"] == "Visual Studio Code" and s["registrations"] == 30 and
              s["completedBeforeNextStart"], "restart evidence missing")
        auto = s["arm"] not in ("discretionary", "forced")
        check(s["automatic"] == auto and (s["publications"] >= 30 if auto else s["publications"] == 0),
              "delivery mode mismatch")
    hashes["VSIX"] = session["versions"]["vsix"]
    hashes["effect-order.json"] = session["versions"]["assignment"]
    submissions = {}
    for line in files["submissions.jsonl"].splitlines():
        sub = read_json(line)
        key = (sub["pair"], sub["id"])
        check(key not in submissions and sha(sub["adapter"].encode("utf8")) == sub["sha256"],
              "duplicate or corrupt submission")
        submissions[key] = sub
    rows, tasks, blocks = [], {}, {}
    for line in files["rows.jsonl"].splitlines():
        r = read_json(line)
        arm, key = r["arm"], r["id"]
        check(arm in ARMS and r["model"] in MODELS and r["seed"] in SEEDS and
              r["category"] in STRATA and all(type(r[k]) is bool for k in FLAGS), "assignment")
        meta = (r["repo"], r["category"])
        block = (r["model"], r["seed"], arm)
        check(tasks.setdefault(key, meta) == meta and blocks.setdefault(r["pair"], block) == block
              and runs[r["pair"]]["arm"] == arm, "mixed session")
        sub = submissions.pop((r["pair"], key))
        check(r["fileDigest"] == sub["sha256"] and
              (not r["passed"] or (r["applied"] and r["checks"] == 3)), "unverified save")
        changed = r["category"] == "migration"
        check(r["status"] == ("changed" if changed else "eligible") and
              r["packetExample"] == (not changed) and (not changed or r["packetSignature"]),
              "bad fallback packet")
        read = r["inspected"]
        context = read or arm in ("push", "product")
        check((arm == "discretionary" or read == (arm == "forced")) and
              r["evidence"] == (context and r["packetSignature"]) and
              r["delivered"] == (context and r["packetExample"]), "actor context mismatch")
        steps = r["steps"]
        check(len(steps) == r["calls"] == 1 + int(arm == "discretionary" and read), "round count")
        check(all(sum(step[k] for step in steps) == r[k] for k in ("inputTokens", "outputTokens")) and
              r["inputTokens"] + r["outputTokens"] == r["tokens"] and
              all(len(s["requestHash"]) == 64 for s in steps), "usage accounting")
        # Never embed prompt contents, local paths or arbitrary receipt fields.
        wanted = ("pair", "id", "repo", "model", "seed", "arm", "category", "reason",
                  "elapsedMs", "fileDigest", *COUNTS)
        rows.append({**{k: r[k] for k in wanted}, "adapter": sub["adapter"],
                     "lastHash": steps[-1]["requestHash"]})
    check(not submissions and len(rows) == 600 and len(set(blocks.values())) == len(blocks) == 20
          and Counter(c for _, c in tasks.values()) == STRATA, "incomplete study")
    intervals = {"all": compare_block(report, rows)}
    for category in STRATA:
        chunk = [r for r in rows if r["category"] == category]
        summary = report["byCategory"][category]
        if category == "migration":
            intervals[category] = compare_block(summary, chunk)
        else:
            check_block(summary, chunk)
    intervals["reusable"] = compare_block(report["reusable"], [r for r in rows if r["category"] != "migration"])
    for model in MODELS:
        check_block(report["byModel"][model], [r for r in rows if r["model"] == model])
    symbols = {}
    if assignment is not None:
        raw = assignment.read_bytes()
        check(sha(raw) == hashes["effect-order.json"], "unmatched assignment")
        order = read_json(raw)
        check({r["id"]: (r["repo"], r["category"]) for r in order["cases"]} == tasks and
              {r["pair"]: (r["model"], r["seed"], r["arm"]) for r in order["pairs"]} == blocks,
              "assignment mismatch")
        symbols = {r["id"]: r["symbol"] for r in order["cases"]}
    return {"rows": rows, "intervals": intervals, "hashes": hashes, "symbols": symbols,
            "versions": sorted({s["version"] for s in runs.values()}),
            "seconds": [statistics.median(s[key] for s in runs.values())/1000
                        for key in ("firstSessionMs", "gapMs", "secondSessionMs")]}


def narrative(data):
    """Only the migration slice contributes to the fixed opening paragraph."""
    rows = [r for r in data["rows"] if r["category"] == "migration"]
    passed = {name: sum(r["passed"] for r in rows if r["arm"] == name) for name in ARMS}
    n = len(rows) // len(ARMS)
    net = passed["push"] - passed["no_context"]

    def change(amount):
        if not amount:
            return "通过次数相同"
        return ("多" if amount > 0 else "少") + f"通过 {abs(amount)} 次"

    headline = change(net)
    message = (f"在同一批迁移题上，自动补证与自由取证相比{change(passed['push'] - passed['discretionary'])}，"
               f"与固定取证相比{change(passed['push'] - passed['forced'])}。固定取证和自动补证给模型的最终输入相同，"
               "输出仍可能波动。")
    return {"LEAD": "比仅阻断" if net else "与仅阻断", "HEADLINE": headline,
            "MESSAGE": message, "DIRECT": str(passed["push"]),
            "WITHHELD": str(passed["no_context"]), "N": str(n)}


def render(root, assignment=None):
    data = collect(root, assignment)
    payload = json.dumps(data, ensure_ascii=True, separators=(",", ":"), allow_nan=False)
    for char in "<>&":
        payload = payload.replace(char, "\\u%04x" % ord(char))
    code = (HERE / "delivery.js").read_text("utf8")
    check("</script" not in code.lower(), "script terminator")
    digest = base64.b64encode(hashlib.sha256(code.encode("utf8")).digest()).decode("ascii")
    markup = (HERE / "delivery.html.in").read_text("utf8")
    symbols = {k: html.escape(v) for k, v in narrative(data).items()}
    for key, value in {**symbols, "HASH": digest, "SCRIPT": code, "PAYLOAD": payload}.items():
        token = f"%%{key}%%"
        check(token in markup, "missing template marker")
        markup = markup.replace(token, value)
    return markup.encode("utf8")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", required=True, type=Path)
    parser.add_argument("--out", required=True, type=Path)
    parser.add_argument("--assignment", type=Path,
                        help="Optional frozen effect-order.json for API labels (default: adjacent to viewer folder)")
    args = parser.parse_args()
    local_order = HERE.parent / "effect-order.json"
    assignment = args.assignment or (local_order if local_order.is_file() else None)
    raw = render(args.input, assignment)
    with args.out.open("xb") as file:
        file.write(raw)
    print(f"30 tasks, 20 restart pairs, 600 receipts, {len(raw)} bytes")
    print(f"sha256 {sha(raw)}")


if __name__ == "__main__":
    main()

"""Build a standalone Chinese reader for the frozen Kairos VS Code main trial.

Run from the task root:
python -I -B work/ide-ui/render.py --input work/ide-validation/vscode --out report.html
The output file must be new. Python 3.10+ and the two local viewer assets suffice.
"""
from __future__ import annotations

import argparse
import base64
import hashlib
import json
import math
from collections import Counter, defaultdict
from pathlib import Path
from statistics import median

HERE = Path(__file__).resolve().parent
ARMS = ("current", "symbol", "binding", "mapped", "mapped_plus")
MODELS = ("qwen2.5-coder:7b", "qwen3:4b-instruct-2507-q8_0")
SEEDS = (30101, 30102)
CATEGORIES = ("body", "migration", "transfer")
CONTRASTS = (("mapped_plus", "mapped"), ("binding", "current"),
             ("binding", "symbol"), ("mapped_plus", "binding"))
TIMES = ("deliveryMs", "modelMs", "elapsedMs")


def expect(condition, label):
    if not condition:
        raise ValueError(label)


def sha(blob):
    return hashlib.sha256(blob).hexdigest()


def parse(raw):
    def unique(pairs):
        obj = dict(pairs)
        expect(len(obj) == len(pairs), "duplicate JSON property")
        return obj
    return json.loads(raw, object_pairs_hook=unique)


def inspect_block(block, rows):
    """Check the published point estimates against row-level receipts.

    Confidence intervals come directly from the supplied analysis, never
    from treating model repeats as independent cases.
    """
    groups = {arm: {} for arm in ARMS}
    for row in rows:
        key = row["id"], row["model"], row["seed"]
        expect(key not in groups[row["arm"]], "duplicate measurement")
        groups[row["arm"]][key] = row
    keys = groups["current"].keys()
    n = len(keys)
    expect(n and block["pairs"] == n and block["rows"] == len(rows), "block size")
    expect(block["repositories"] == len({r["repo"] for r in rows}), "cluster count")
    for arm, measurements in groups.items():
        expect(measurements.keys() == keys, "incomplete comparison")
        a = block["arms"][arm]
        expect(a["n"] == n, "arm size")
        for k in ("passed", "tokens", "delivered", "evidence", "applied", "inputTokens", "outputTokens"):
            expect(a[k] == sum(r[k] for r in measurements.values()), "arm total")
        for k in TIMES:
            values = sorted(r[k] for r in measurements.values())
            expect(a[k]["median"] == median(values) and
                   a[k]["p95"] == values[math.ceil(.95 * n) - 1], "latency mismatch")
    intervals = {}
    for cand, ref in CONTRASTS:
        name = f"{cand}_vs_{ref}"
        comp = block["comparisons"][name]
        wins = sum(groups[cand][k]["passed"] and not groups[ref][k]["passed"] for k in keys)
        losses = sum(groups[ref][k]["passed"] and not groups[cand][k]["passed"] for k in keys)
        expect(comp["wins"] == wins and comp["losses"] == losses and comp["pairs"] == n,
               "paired counts")
        expect(math.isclose(comp["passDelta"]["estimate"], (wins - losses)/n), "paired delta")
        intervals[name] = {k: comp[k]["ci95"] for k in ("passDelta", "tokenSaving")}
    return intervals


def prepare(root):
    names = ("rows.jsonl", "submissions.jsonl", "sessions.json", "summary.json")
    data = {name: (root / name).read_bytes() for name in names}
    hashes = {name: sha(raw) for name, raw in data.items()}
    report = parse(data["summary.json"])
    expect(report["schema"] == "kairos-ide-utility/1" and
           report["inputSha256"] == hashes["rows.jsonl"], "report/rows mismatch")
    sessions = parse(data["sessions.json"])
    runs = sessions["entries"]
    expect(len(runs) == 20 and {e["pair"] for e in runs} == set(range(1, 21)), "restart pairs")
    expect(all(e["editor"] == "Visual Studio Code" and e["version"] == "1.150.0"
               and e["registrations"] == 24 and e["installedVsix"] and e["newApp"]
               and e["newExtensionHost"] and e["completedBeforeNextStart"] for e in runs),
           "restart evidence missing")
    design = report["design"]
    expect(design["bootstrap"]["draws"] == 10000 and design["bootstrap"]["seed"] == 12071,
           "unexpected analysis")
    expect(sessions["versions"]["manifest"] == design["manifestSha256"], "manifest mismatch")
    hashes["VSIX"] = sessions["versions"]["vsix"]
    hashes["cases.json"] = design["manifestSha256"]
    hashes["order.json"] = sessions["versions"]["order"]
    submissions = {}
    for line in data["submissions.jsonl"].splitlines():
        sub = parse(line)
        key = sub["pair"], sub["id"]
        expect(key not in submissions, "duplicate submission")
        expect(sha(sub["adapter"].encode("utf8")) == sub["sha256"], "submission digest mismatch")
        submissions[key] = sub
    rows, cases, schedule = [], {}, defaultdict(set)
    for line in data["rows.jsonl"].splitlines():
        row = parse(line)
        expect(row["client"] == "vscode" and row["lens"] and row["arm"] in ARMS and
               row["category"] in CATEGORIES and row["model"] in MODELS and row["seed"] in SEEDS,
               "unexpected observation")
        case = row["repo"], row["category"]
        expect(cases.setdefault(row["id"], case) == case, "inconsistent case")
        schedule[row["pair"]].add((row["model"], row["seed"]))
        sub = submissions.pop((row["pair"], row["id"]))
        expect(row["fileDigest"] == sub["sha256"], "saved file mismatch")
        expect(row["inputTokens"] + row["outputTokens"] == row["tokens"], "token mismatch")
        expect(not row["passed"] or (row["applied"] and row["checks"] == 3), "unverified success")
        expect(row["status"] != "changed" or (row["evidence"] and not row["delivered"]),
               "missing fallback")
        # Only fields displayed by the reader go into the distributable file.
        keys = ("id", "repo", "category", "arm", "pair", "model", "seed", "status", "delivered",
                "evidence", "exampleUsed", "applied", "passed", "usedOldSyntax", "reason", "action",
                "inputTokens", "outputTokens", "tokens", "fileDigest", *TIMES)
        rows.append({**{k: row[k] for k in keys}, "adapter": sub["adapter"]})
    expect(len(rows) == 480 and not submissions and len(cases) == 24 and
           len({repo for repo, _ in cases.values()}) == 24, "incomplete experiment")
    expect(Counter(c for _, c in cases.values()) == {k: 8 for k in CATEGORIES}, "stratum imbalance")
    expect(set(schedule) == set(range(1, 21)) and all(len(v) == 1 for v in schedule.values()),
           "unexpected schedule")
    intervals = {"all": inspect_block(report, rows)}
    for name, field in (("byModel", "model"), ("bySeed", "seed"), ("byCategory", "category")):
        for v in sorted({r[field] for r in rows}):
            intervals[str(v)] = inspect_block(report[name][str(v)], [r for r in rows if r[field] == v])
    # The opening paragraph is intentionally specific to this experiment.
    # Do not attach those words to a different set of observations.
    a, b = report["arms"]["mapped_plus"], report["arms"]["mapped"]
    expect((a["passed"], b["passed"], a["tokens"], b["tokens"]) ==
           (94, 92, 18775, 17844), "opening results changed")
    failed = {(r["repo"], r["model"], r["seed"], r["arm"]) for r in rows if
              r["arm"] in ("mapped_plus", "mapped") and not r["passed"]}
    expected = {(repo, MODELS[1], seed, arm) for seed in SEEDS for repo, arm in (
        ("fastapi/fastapi", "mapped"), ("fastapi/fastapi", "mapped_plus"), ("aio-libs/aiohttp", "mapped"))}
    expect(failed == expected, "opening comparison changed")
    return {"rows": rows, "intervals": intervals, "hashes": hashes,
            "durations": [median(e[k] for e in runs) for k in
                          ("firstSessionMs", "gapMs", "secondSessionMs")]}


def render(root):
    payload = json.dumps(prepare(root), ensure_ascii=True, allow_nan=False, separators=(",", ":"))
    # No submitted source crosses the HTML parser as markup or executable JS.
    for char in "<>&":
        payload = payload.replace(char, "\\u%04x" % ord(char))
    code = (HERE / "study.js").read_text("utf8")
    expect("</script" not in code.lower(), "unexpected script terminator")
    digest = base64.b64encode(hashlib.sha256(code.encode("utf8")).digest()).decode("ascii")
    template = (HERE / "study.html.in").read_text("utf8")
    for token, value in (("%%HASH%%", digest), ("%%SCRIPT%%", code), ("%%PAYLOAD%%", payload)):
        expect(template.count(token) == 1, "template token")
        template = template.replace(token, value)
    return template.encode("utf8")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", required=True, type=Path)
    parser.add_argument("--out", required=True, type=Path)
    args = parser.parse_args()
    html = render(args.input)
    with args.out.open("xb") as file:
        file.write(html)
    print(f"24 repositories / 20 restart pairs / 480 attempts / {len(html)} bytes")
    print(f"sha256 {sha(html)}")


if __name__ == "__main__":
    main()

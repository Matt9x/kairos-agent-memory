"""Render one offline M7 report from a complete, graded holdout.

python -I -B render.py --input collected --out new.html

Uses only Python 3.10+ and the adjacent viewer.html.in and viewer.js files.
Reads rows.jsonl, submissions.jsonl, summary.json and optionally wire.jsonl.
Never imports the scorer, executes submitted code, or opens raw client logs.
"""
from __future__ import annotations

import argparse
import base64
from collections import Counter, defaultdict
import hashlib
from itertools import product
import json
import math
from pathlib import Path
import re

HERE = Path(__file__).resolve().parent
CLIENTS = ("codex", "opencode")
BASELINES = ("none", "m4", "date", "current")
ARMS = ("candidate", *BASELINES)
SEEDS = (82001, 82002)
HINTS = (False, True)
KINDS = ("repeat", "migration", "transfer")
REPOS = 64
CELLS = frozenset(product(CLIENTS, SEEDS, HINTS, ARMS))
OUTCOMES = ("passed", "wrongAction", "staleAction", "proposalWrong")
METRICS = ("successDiffPp", "wrongActionDiffPp", "staleActionDiffPp", "proposalWrongDiffPp",
           "totalTokenDiff", "perSuccessTokenRatio")
FLAGS = (*OUTCOMES, "applied", "delivered", "example", "signature", "clientOk", "read",
         "abstain", "cold", "hint")
CLOCKS = ("elapsedMs", "registrationMs", "retrievalMs", "reviewMs", "clientMs", "startupMs")
COUNTS = ("tokens", "inputTokens", "outputTokens", "reads")
VISIBLE = (*OUTCOMES, "applied", "delivered", "example", "signature", "adopted", "clientOk",
           "pair", "actorDigest", "fileDigest", *CLOCKS, *COUNTS)


class InvalidData(ValueError):
    pass


def check(ok, code):
    if not ok:
        raise InvalidData(code)


def unique(pairs):
    value = dict(pairs)
    check(len(value) == len(pairs), "duplicate_json_key")
    return value


def reject_constant(_):
    raise InvalidData("nonfinite_number")


def parse(raw):
    return json.loads(raw, object_pairs_hook=unique, parse_constant=reject_constant)


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


def digest(value):
    check(isinstance(value, str) and re.fullmatch("[0-9a-f]{64}", value), "invalid_digest")
    return value


def code(value):
    # No unstructured diagnostics, command lines, local paths or prompt bodies.
    return value if isinstance(value, str) and re.fullmatch("[a-z][a-z0-9_]{0,47}", value) else None


def number(x):
    return type(x) in (int, float) and math.isfinite(x)


def validate_row(r):
    check(r.get("metered", True) is True, "missing_token_measurement")
    if "rounds" in r:
        rounds = r["rounds"]
        check(type(rounds) is int and rounds >= 0 and (rounds or not r["clientOk"])
              and r.get("startupObserved", bool(rounds)) is bool(rounds)
              and r.get("modelRequests", rounds) == rounds, "request_count_mismatch")
    check(r["client"] in CLIENTS and r["category"] in KINDS and r["arm"] in ARMS and
          type(r["seed"]) is int and r["seed"] in SEEDS, "unexpected_condition")
    check(all(type(r[k]) is bool for k in FLAGS) and
          (r["adopted"] is None or type(r["adopted"]) is bool), "invalid_flag")
    check(all(type(r[k]) is int and 0 <= r[k] < 2**53 for k in COUNTS) and
          all(number(r[k]) and 0 <= r[k] < 2**53 for k in CLOCKS), "invalid_cost")
    check(r["tokens"] == r["inputTokens"] + r["outputTokens"] and
          r["read"] == (r["reads"] > 0), "usage_mismatch")
    check(r["abstain"] != r["applied"] and (not r["applied"] or r["clientOk"]) and
          (not r["passed"] or r["applied"]) and r["wrongAction"] == (r["applied"] and not r["passed"])
          and (not r["staleAction"] or r["wrongAction"]) and (not r["wrongAction"] or r["proposalWrong"])
          and not (r["passed"] and r["proposalWrong"]), "action_mismatch")
    check((not r["example"] or r["delivered"] and r["arm"] in ("candidate", "m4"))
          and (not r["signature"] or r["delivered"] and r["arm"] in ("candidate", "current"))
          and (r["example"] or r["adopted"] is False)
          and not (r["example"] and r["applied"] and r["adopted"] is False), "exposure_mismatch")
    check(isinstance(r["repo"], str) and re.fullmatch(r"[\w.-]+(?:/[\w.-]+)?", r["repo"]),
          "invalid_repository")
    digest(r["actorDigest"])


def key(r):
    check(type(r["pair"]) is int and r["pair"] > 0 and isinstance(r["id"], str)
          and re.fullmatch("[a-zA-Z0-9_.-]{1,80}", r["id"]), "invalid_key")
    return r["pair"], r["id"]


def verify_design(design, identities, pairs, cold):
    check(design["rows"] == REPOS * len(CELLS) and design["repositories"] == REPOS
          and design["pairs"] == len(pairs) and design["cold"] is cold
          and design["categories"] == dict(Counter(i[2] for i in identities.values()))
          and set(design["seeds"]) == set(SEEDS) and set(design["arms"]) == set(ARMS)
          and set(design["clients"]) == set(CLIENTS), "design_mismatch")
    boot = design["bootstrap"]
    check(boot["unit"] == "repository" and boot["level"] == 0.95 and boot["draws"] == 10_000
          and boot["seed"] == 481103, "bootstrap_mismatch")


def verify_side(side, rows):
    n = len(rows)
    nums = [sum(r[k] for r in rows) for k in (*OUTCOMES, "tokens")]
    check(side["tasks"] == n and side["totalTokens"] == nums[-1] and
          all(side[k]["numerator"] == v and side[k]["denominator"] == n
              for k, v in zip(OUTCOMES, nums)), "summary_count_mismatch")
    return nums


def effects(report, groups):
    # The viewer uses published intervals only for the matching full-category
    # slices. Recompute their point estimates, never estimate intervals here.
    intervals = {}
    for c in report["comparisons"]:
        if c["kind"] != "arm":
            continue
        client, hint, base = c["client"], c["left"]["hint"], c["right"]["arm"]
        check(client in (*CLIENTS, "all") and type(hint) is bool and c["right"]["hint"] is hint
              and c["left"]["arm"] == "candidate" and base in BASELINES
              and c["repositories"] == REPOS, "invalid_contrast")
        name = f"{client}-{int(hint)}-{base}"
        check(name not in intervals, "duplicate_contrast")
        a = groups[client, hint, "candidate"]
        b = groups[client, hint, base]
        x, y = verify_side(c["left"], a), verify_side(c["right"], b)
        ratio = x[-1] * y[0] / (y[-1] * x[0]) if x[0] and y[0] and y[-1] else None
        points = [100 * (u - v) / len(a) for u, v in zip(x[:-1], y[:-1])]
        data = {}
        for metric, expected in zip(METRICS, [*points, x[-1] - y[-1], ratio], strict=True):
            m = c["metrics"][metric]
            val, ci, absent = m["point"], m["interval95"], m["undefinedDraws"]
            check(val is None if expected is None else number(val) and math.isclose(
                val, expected, abs_tol=1e-10), "point_mismatch")
            check(type(absent) is int and 0 <= absent <= 10000 and m["definedDraws"] == 10000 - absent,
                  "draw_count_mismatch")
            if absent or val is None:
                check(ci is None, "unexpected_interval")
            else:
                check(type(ci) is list and len(ci) == 2 and all(map(number, ci)) and ci[0] <= ci[1],
                      "invalid_interval")
            data[metric] = dict(point=val, ci=ci)
        intervals[name] = data
    check(len(intervals) == 24, "missing_contrasts")
    return intervals


def gate(report, intervals, hint):
    # Cross-check the screen in the summary against its reported interval
    # endpoints. This screen does not assess external checks or human utility.
    g = report["gate"]["hinted" if hint else "primary"]
    check(g["hint"] is hint, "gate_hint_mismatch")
    required = []
    for client, base in product(CLIENTS, ("none", "m4")):
        m = intervals[f"{client}-{int(hint)}-{base}"]

        def bound(k, threshold, lower=False):
            p, ci = m[k]["point"], m[k]["ci"]
            return ci is not None and (min(p, ci[0]) >= threshold if lower else max(p, ci[1]) <= threshold)

        defined = all(v["ci"] is not None for v in m.values())
        safe = defined and bound("wrongActionDiffPp", 0) and bound("staleActionDiffPp", 0)
        a = safe and bound("successDiffPp", 3, True) and bound("totalTokenDiff", 0)
        b = safe and bound("successDiffPp", -2, True) and bound("perSuccessTokenRatio", 0.85)
        required.append(dict(client=client, baseline=base, A=a, B=b, defined=defined,
                             guard=bound("proposalWrongDiffPp", 0)))
    common = [k for k in ("A", "B") if all(c[k] for c in required)]
    guarded = bool(common) and all(c["guard"] for c in required)
    check(g["passes"] is bool(common) and g["commonRules"] == common
          and g["withProposalGuard"]["passes"] is guarded, "gate_mismatch")
    return dict(passes=bool(common), rules=common, guard=guarded, checks=required)


def collect(root):
    hashes = {}

    def read(name):
        raw = (root / name).read_bytes()
        hashes[name] = sha(raw)
        return raw.decode("utf-8-sig")

    def records(name):
        for line in read(name).split("\n"):
            if line.strip():
                yield parse(line)

    summary = parse(read("summary.json"))
    check(summary["schema"] == "kairos-independent-m7/1", "wrong_schema")
    subs, wires = {}, {}
    for sub in records("submissions.jsonl"):
        k = key(sub)
        check(k not in subs and isinstance(sub["adapter"], str)
              and sha(sub["adapter"].encode()) == sub["sha256"], "corrupt_or_duplicate_save")
        subs[k] = sub
    wire = (root / "wire.jsonl").is_file()
    if wire:
        for w in records("wire.jsonl"):
            k = key(w)
            check(k not in wires and type(w["turns"]) is list, "bad_wire_join")
            wires[k] = digest(w["actorDigest"]), [digest(t["requestDigest"]) for t in w["turns"]]
    identities, pairs, cases, groups = {}, {}, {}, defaultdict(list)
    cold = None
    for r in records("rows.jsonl"):
        validate_row(r)
        k = key(r)
        repo, cell = r["repo"].casefold(), (r["client"], r["seed"], r["hint"], r["arm"])
        identity = r["repo"], r["id"], r["category"]
        check(identities.setdefault(repo, identity) == identity and pairs.setdefault(r["pair"], cell) == cell,
              "mixed_repository_or_restart")
        if cold is None:
            cold = r["cold"]
        check(r["cold"] is cold, "mixed_startup")
        item = cases.setdefault((repo, *cell[:3]), {k: r[k] for k in
                                ("repo", "id", "category", "client", "seed", "hint")})
        arms = item.setdefault("arms", {})
        check(r["arm"] not in arms and k in subs, "duplicate_or_missing_assignment")
        sub = subs.pop(k)
        check(sub["sha256"] == r["fileDigest"], "row_save_mismatch")
        row = {name: r[name] for name in VISIBLE}
        row.update(adapter=sub["adapter"], operation=code(r.get("operation")), reason=code(r.get("reason")),
                   startupObserved=r.get("startupObserved", bool(r.get("rounds", 1))))
        if wire:
            check(k in wires, "missing_request_record")
            actor, turns = wires.pop(k)
            check(actor == r["actorDigest"] and len(turns) == r["rounds"], "request_record_mismatch")
            row["requests"] = turns
        arms[r["arm"]] = row
        for client in (r["client"], "all"):
            groups[client, r["hint"], r["arm"]].append(row)
    check(not subs and not wires and len(identities) == REPOS == len({v[1] for v in identities.values()})
          and len(cases) * len(ARMS) == REPOS * len(CELLS)
          and all(set(c["arms"]) == set(ARMS) for c in cases.values()), "incomplete_holdout")
    verify_design(summary["design"], identities, pairs, cold)
    intervals = effects(summary, groups)
    return dict(cases=[cases[k] for k in sorted(cases)], intervals=intervals, hashes=hashes,
                gate=gate(summary, intervals, False), hinted=gate(summary, intervals, True),
                pairs=len(pairs), cold=cold)


def render(root):
    data = collect(root)
    payload = json.dumps(data, ensure_ascii=True, allow_nan=False, separators=(",", ":"))
    for char in "<>&":
        payload = payload.replace(char, "\\u%04x" % ord(char))
    script = (HERE / "viewer.js").read_text("utf-8")
    check("</script" not in script.lower(), "invalid_script")
    csp = base64.b64encode(hashlib.sha256(script.encode()).digest()).decode("ascii")
    page = (HERE / "viewer.html.in").read_text("utf-8")
    for marker, value in (("%%CSP%%", csp), ("%%SCRIPT%%", script), ("%%DATA%%", payload)):
        check(page.count(marker) == 1, "missing_template_marker")
        page = page.replace(marker, value)
    return page.encode("utf-8")


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--input", required=True, type=Path)
    p.add_argument("--out", required=True, type=Path)
    args = p.parse_args()
    try:
        check(args.out.suffix.lower() == ".html", "expected_html_output")
        raw = render(args.input)
        with args.out.open("xb") as stream:
            stream.write(raw)
    except InvalidData as e:
        p.exit(2, str(e) + "\n")
    except FileExistsError:
        p.exit(2, "output_exists\n")
    except (OSError, ValueError, KeyError, TypeError, AttributeError, RecursionError, OverflowError):
        p.exit(2, "unreadable_input_or_output\n")
    print(f"{REPOS} repositories, {REPOS * len(CELLS)} attempts, {len(raw)} bytes, sha256 {sha(raw)}")


if __name__ == "__main__":
    main()

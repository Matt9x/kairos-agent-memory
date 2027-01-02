"""Build a standalone Chinese report from the four redacted replication ledgers.

Recompute the displayed contrasts with the locked local statistics functions.
No external modules, live study directory, model, IDE, roster or source checkout.
"""
from __future__ import annotations

import argparse
import base64
from collections import Counter
import hashlib
import json
import keyword
import math
from pathlib import Path
import re
import sys

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
import statistics_rep as stats

GUARD = {"ROLE_CONFLICT", "NO_EVIDENCE", "UNBINDABLE_CALL", "INVALID_CALL"}
REASONS = GUARD | {"ok", "binding_mismatch", "missing_inputs", "invalid_expression", "invalid_action",
                   "empty", "not_offered", "unbound", "no_action", "abstain", "client_failure"}
COUNTS = ("pair", "tokens", "inputTokens", "outputTokens", "rounds", "reads", "coldAttempts")
RESULTS = ("passed", "applied", "proposalWrong", "wrongAction", "staleAction", "guardDeclined",
           "conflict", "fallback", "clientOk", "delivered", "example", "signature", "reuseSaved",
           "matchedPrior", "staleProposal", "staleExposure", "sourceRead", "lens")
TIMINGS = ("elapsedMs", "registrationMs", "retrievalMs", "reviewMs", "clientMs")
WRAPPER = re.compile(r"# kairos: (k[0-9a-f]{10})\ndef adapt\(api, ([A-Za-z0-9_, ]+)\):\n    return ([^\r\n]+)\n")


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


class InvalidData(ValueError):
    pass


def require(ok, reason):
    if not ok:
        raise InvalidData(reason)


def parse(raw):
    return json.loads(raw, object_pairs_hook=stats.core._object, parse_constant=stats.core._constant)


def indexed(raw):
    table = {}
    for line in raw.splitlines():
        r = parse(line)
        key = r["pair"], r["id"]
        require(type(key[0]) is int and key[0] > 0 and re.fullmatch("k[0-9a-f]{10}", key[1]) and
                key not in table, "bad_or_duplicate_key")
        table[key] = r
    return table


def identifier(v):
    return v.isascii() and v.isidentifier() and not keyword.iskeyword(v) and v != "__debug__"


def allow_call(code, variables):
    """Only api(name, option=other) with each declared input exactly once."""
    require(type(code) is str and len(code) <= 2048, "invalid_call")
    m = re.fullmatch(r"api[ \t]*\(([A-Za-z0-9_,= \t]*)\)", code)
    require(m, "invalid_call")
    terms = m.group(1).strip().split(",")
    if not terms[-1]:
        terms.pop()
    values, keys = [], set()
    for term in terms:
        parts = [p.strip() for p in term.split("=")]
        require(len(parts) in (1, 2) and all(map(identifier, parts)), "invalid_term")
        if len(parts) == 2:
            require(parts[0] not in keys, "duplicate_keyword")
            keys.add(parts[0])
        else:
            require(not keys, "invalid_position")
        values.append(parts[-1])
    require(sorted(values) == sorted(variables), "wrong_inputs")
    return code


def expression(r, sub, wire):
    raw = sub["adapter"]
    require(type(raw) is str and len(raw) <= 8192 and sha(raw.encode()) == sub["sha256"] == r["fileDigest"],
            "save_mismatch")
    m = WRAPPER.fullmatch(raw)
    require(m and m[1] == r["id"] and (m[3] != "...") == r["applied"], "unexpected_adapter")
    variables = m[2].split(", ")
    require(all(map(identifier, variables)) and len(variables) == len(set(variables)) and "api" not in variables,
            "unexpected_variables")
    declined = wire["declinedCall"]
    require((declined is not None) == r["guardDeclined"], "missing_or_unexpected_decline")
    code = m[3] if r["applied"] else declined
    if code is not None:
        code = allow_call(code, variables)
    require(wire["proposedDigest"] == (sha(code.encode()) if code else None), "proposal_mismatch")
    return code


def project(r, sub, wire):
    # No unstructured fields from rows, wire or submissions reach the page.
    require(r["metered"] is True and r["cold"] is True and all(type(r[k]) is bool for k in stats.FLAGS),
            "invalid_flag_or_unmetered")
    require(all(type(r[k]) is int and 0 <= r[k] < 2**53 for k in COUNTS) and
            all(type(r[k]) in (float, int) and math.isfinite(r[k]) and 0 <= r[k] < 2**53 for k in TIMINGS),
            "invalid_cost")
    require(r["operation"] in ("write", "reuse", "invalid", "abstain", "absent") and
            (type(r["adopted"]) is bool or r["adopted"] is None) and
            ((r["adopted"] is False) == (not r["example"] or r["operation"] == "abstain")) and
            (not r["adopted"] or r["operation"] == "reuse") and
            r["reuseSaved"] == (r["applied"] and r["adopted"] is True), "bad_operation_or_adoption")
    require(r["example"] == (r["delivered"] and r["initialExample"]) and
            r["signature"] == (r["delivered"] and r["initialSignature"]) and
            (not r["initialExample"] or r["arm"] in ("guarded", "candidate", "m4")) and
            (not r["initialSignature"] or r["arm"] in ("guarded", "candidate", "current")) and
            r["reads"] == int(r["read"]), "unexpected_evidence")
    require(r["wrongAction"] == (r["applied"] and not r["passed"]) and
            (not r["applied"] or r["clientOk"] and r["proposalWrong"] == r["wrongAction"]) and
            (not r["passed"] or r["applied"]) and
            r["staleAction"] == (r["wrongAction"] and r["staleProposal"]) and
            r["staleProposal"] == (r["matchedPrior"] and r["category"] == "migration"), "bad_outcome")
    reason = r["guardReason"]
    require((reason in GUARD if r["guardDeclined"] else reason is None) and
            r["conflict"] == (reason == "ROLE_CONFLICT") and
            (not r["fallback"] or (r["initialSignature"] and not r["initialExample"] and r["anchor"] != "changed")) and
            (not r["guardDeclined"] or (not r["applied"] and r["operation"] in ("write", "reuse"))) and
            (r["arm"] == "guarded" or not (r["guardDeclined"] or r["fallback"])), "bad_gate")
    turns = wire["turns"]
    require(wire["actorDigest"] == r["actorDigest"] and re.fullmatch("[0-9a-f]{64}", r["actorDigest"])
            and len(turns) == r["rounds"] == r["modelRequests"] <= 5
            and r["tokens"] == r["inputTokens"] + r["outputTokens"]
            and all(r[k] == sum(t[k] for t in turns) for k in ("inputTokens", "outputTokens")), "bad_wire")
    return {**{k: r[k] for k in (*RESULTS, *COUNTS, *TIMINGS, "operation", "adopted")},
            "reason": reason or (r["reason"] if r["reason"] in REASONS else None),
            "state": stats.disposition(r), "changed": r["anchor"] == "changed", "call": expression(r, sub, wire)}


def check_summary(report, rows, projects):
    design = report["design"]
    require(report["schema"] == "kairos-replication/1" and report["noPolicyChange"] is True
            and design["rows"] == len(rows) and design["repositories"] == len(projects)
            and design["pairs"] == len({r["pair"] for r in rows}) and design["seeds"] == list(stats.SEEDS)
            and design["arms"] == list(stats.ARMS) and design["clients"] == list(stats.CLIENTS)
            and design["categories"] == dict(Counter(c for _, c in projects.values()))
            and design["bootstrap"] == dict(unit="owner", draws=10000, seed=481103, level=.95,
                                             method="paired-percentile-nearest-rank"), "design_mismatch")
    repos = sorted(projects, key=str.casefold)
    rows.sort(key=lambda r: (r["repo"].casefold(), r["client"], r["seed"], r["arm"], r["hint"]))
    contrasts = stats.comparisons(stats.core._groups(rows), repos, [projects[k][0] for k in repos])
    require(report["comparisons"] == contrasts, "contrasts_mismatch")
    primary, hinted = [stats.gate(contrasts, h) for h in stats.HINTS]
    reasons, warnings, missing = stats.restrictions(rows, contrasts, primary, hinted)
    require(report["gate"]["primary"] == primary and report["gate"]["hinted"] == hinted and
            report["adversePoints"] == warnings and report["undefinedIntervals"] == missing and
            report["restrictions"] == reasons and
            report["decision"] == ("hold" if reasons else "numerical_support_only"), "decision_mismatch")
    effects = {}
    for c in contrasts:
        if c["kind"] != "arm":
            continue
        key = f"{c['client']}-{int(c['left']['hint'])}-{c['right']['arm']}"
        effects[key] = dict(metrics=c["metrics"], support=c["ownerSupport"], paired=c["paired"],
                            stable=c["leaveOneOwnerOut"]["allPointRules"])
    return dict(owners=len(repos), rows=len(rows), pairs=design["pairs"], effects=effects, restrictions=reasons,
                primary=primary, hinted=hinted)


def collect(folder):
    hashes = {}

    def load(name):
        path = folder / name
        require(not path.is_symlink() and path.is_file(), "missing_or_linked_file")
        raw = path.read_bytes()
        hashes[name] = sha(raw)
        return raw

    rows, subs, wires = [indexed(load(name + ".jsonl")) for name in ("rows", "submissions", "wire")]
    require(rows.keys() == subs.keys() == wires.keys(), "missing_or_extra_record")
    groups, projects, pairs = {}, {}, {}
    for key, r in rows.items():
        cell = r["client"], r["arm"], r["hint"], r["seed"]
        require(type(r["hint"]) is bool and type(r["seed"]) is int and cell in stats.CELLS and
                pairs.setdefault(r["pair"], cell) == cell and r["category"] in stats.core.CATEGORIES and
                re.fullmatch(r"[-A-Za-z0-9_.]{1,100}/[-A-Za-z0-9_.]{1,100}", r["repo"]), "bad_cell")
        identity = r["id"], r["category"]
        require(projects.setdefault(r["repo"], identity) == identity, "changed_task")
        subject = r["repo"], r["client"], r["hint"], r["seed"]
        g = groups.setdefault(subject, {k: r[k] for k in ("repo", "client", "hint", "seed", "category")})
        arms = g.setdefault("arms", {})
        require(r["arm"] not in arms, "duplicate_arm")
        arms[r["arm"]] = project(r, subs[key], wires[key])
    owners = {repo.split("/")[0].casefold() for repo in projects}
    require(0 < len(projects) == len(owners) == len({r[0] for r in projects.values()}) <= 32 and
            len(rows) == len(owners)*len(stats.CELLS) and all(set(g["arms"]) == set(stats.ARMS)
                                                             for g in groups.values()), "incomplete_matrix")
    summary = check_summary(parse(load("summary.json")), list(rows.values()), projects)
    return dict(**summary, hashes=hashes, cases=[groups[k] for k in sorted(groups)],
                synthetic=all(owner.startswith("synthetic-only-") for owner in owners))


def render(folder):
    data = collect(folder)
    payload = json.dumps(data, ensure_ascii=True, allow_nan=False, separators=(",", ":"))
    for c in "<>&":
        payload = payload.replace(c, "\\u%04x" % ord(c))
    script = (HERE / "viewer.js").read_text("utf-8")
    require("</script" not in script.lower(), "bad_script")
    digest = base64.b64encode(hashlib.sha256(script.encode()).digest()).decode("ascii")
    page = (HERE / "page.html.in").read_text("utf-8")
    for marker, value in (("%%CSP%%", digest), ("%%SCRIPT%%", script), ("%%DATA%%", payload)):
        require(page.count(marker) == 1, "bad_template")
        page = page.replace(marker, value)
    return page.encode("utf-8")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", required=True, type=Path)
    parser.add_argument("--out", required=True, type=Path)
    a = parser.parse_args()
    try:
        require(a.out.suffix.lower() == ".html" and not a.out.exists(), "expected_new_html")
        page = render(a.input)
        with a.out.open("xb") as f:
            f.write(page)
    except InvalidData as error:
        parser.exit(2, str(error) + "\n")
    except (OSError, ValueError, KeyError, TypeError, AttributeError, OverflowError, RecursionError):
        parser.exit(2, "invalid_input_or_output\n")
    print("Rendered", len(page), "bytes. SHA-256", sha(page))


if __name__ == "__main__":
    main()

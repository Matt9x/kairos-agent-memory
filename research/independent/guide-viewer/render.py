"""Build the offline two-cohort M6 viewer for the five published summaries.

    python -I -B -S render.py --root <research> --out NEW.html

Python 3.10+, standard library. Reads no source, responses or raw observations.
The narratives are specific to these snapshots. Fail closed on changed inputs.
"""
from __future__ import annotations

import argparse
import base64
import hashlib
import json
import math
from pathlib import Path

HERE = Path(__file__).resolve().parent
ARMS = ("file", "symbol", "builtin", "compiler", "reference", "directed")
METRICS = {"stale": "symbol", "extra": "file"}
PINS = {
    "new-probes/evidence/holdout/summary.json":
        "43b7c27d355932cba8245035f389f09b13860b4674e87a048ba0816f02b1f365",
    "new-semantic/evidence/summary.json":
        "0b76b71475706d38cbf7dbde879005b7c81cec82647405378d3087bfaf40f999",
    "new-semantic/evidence/diagnostics.json":
        "2c9092a46734d2d7cc97ad26a686a50d53e76c368772bff4d16e3b357e5bcf7d",
    "new-regression/evidence/summary.json":
        "30cd15d2541af56284936fda6c313fbc3ad5718162774daba1a69fe0a3a08a8d",
    "new-integrated/evidence/summary.json":
        "4e495a1ac80d38691c80de41c806ada4cdb7a0bf0770525179fd6cb19bb89c79",
}


def check(ok, message):
    if not ok:
        raise ValueError(message)


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


def read_snapshot(path, expected):
    raw = path.read_bytes().replace(b"\r\n", b"\n")
    check(sha(raw) == expected, "snapshot_mismatch")
    return json.loads(raw)


def interval(ci, scale=1):
    if not ci:
        return None
    if "defined" in ci:
        n, lo, hi = ci["defined"], ci["low"], ci["high"]
        check(n + ci["undefined"] == 10000, "replicate_mismatch")
    else:
        n, lo, hi = ci["valid"], ci["lo"], ci["hi"]
    check(0 <= n <= 10000, "replicate_range")
    if n == 0:
        check(lo is None and hi is None, "undefined_interval")
        return dict(range=None, valid=0)
    check(math.isfinite(lo) and math.isfinite(hi) and lo <= hi, "invalid_interval")
    return dict(range=[lo * scale, hi * scale], valid=n)


def estimate(n, errors, baseline, values, first=False):
    check(all(type(v) is int and 0 <= v <= n for v in (errors, baseline)), "incorrect_denominator")
    relative = (baseline - errors) / baseline if baseline else None
    absolute = 100 * (baseline - errors) / n if n else None
    rel_ci = abs_ci = None
    if values is not None:
        rel = values["relativeReduction"]
        if first:
            check((values["denominator"], values["candidateErrors"], values["baselineErrors"])
                  == (n, errors, baseline), "contrast_count_mismatch")
            absolute_input = values["absoluteReduction"]
            pp = 100 * absolute_input if absolute_input is not None else None
            rel_ci = interval(values["relativeInterval"])
            abs_ci = interval(values["absoluteInterval"], 100)
        else:
            pp = values["absoluteGainPP"]
            rel_ci = interval(values["ci"]["relativeReduction"])
            abs_ci = interval(values["ci"]["absoluteGainPP"])
        for x, y in ((rel, relative), (pp, absolute)):
            check(x is None if y is None else x is not None and math.isclose(x, y, abs_tol=1e-6),
                  "contrast_estimate_mismatch")
        check(baseline or rel_ci["valid"] == 0, "zero_baseline")
    return dict(errors=errors, relative=relative, absolute=absolute, relCI=rel_ci, absCI=abs_ci)


def shape_group(block):
    group = dict(n=block["paired"], owners=block["pairedRepositories"])
    check(group["n"] + sum(block["exclusions"].values()) == block["original"], "shape_coverage")
    for k, ref in METRICS.items():
        base = block["rates"][ref][k]
        n = base["denominator"]
        records = block["perRepository"]
        count = sum(r[k] > 0 for r in records)
        check(n == sum(r[k] for r in records) and count == base["equalRepository"]["repositories"],
              "shape_denominators")
        arms = {}
        for name in ARMS[:-1]:
            value = block["rates"][name][k]
            errors = value["numerator"]
            check(value["denominator"] == n and errors == sum(r["errors"][name][k] for r in records),
                  "shape_numerators")
            obs = block["contrasts"].get(name, {}).get(k)
            check(obs is None or obs["comparator"] == ref, "wrong_baseline")
            arms[name] = estimate(n, errors, base["numerator"], obs, first=True)
        group[k] = dict(n=n, owners=count, arms=arms)
    check(group["stale"]["n"] + group["extra"]["n"] == group["n"], "shape_partition")
    return group


def facts_group(block, counts=None):
    group = dict(n=block["n"], owners=block["owners"])
    for k, ref in METRICS.items():
        values = block["metrics"][k]
        n, owners = values["denominator"], values["owners"]
        arms = values["arms"]
        if counts is not None:
            check(n == sum(r["denominator"][k] for r in counts)
                  and owners == sum(r["denominator"][k] > 0 for r in counts)
                  and all(sum(r["errors"][k][a] for r in counts) == arms[a]["errors"] for a in ARMS),
                  "fact_repository_totals")
        group[k] = dict(n=n, owners=owners, arms={
            name: estimate(n, arms[name]["errors"], arms[ref]["errors"], arms[name]) for name in ARMS})
    check(group["stale"]["n"] + group["extra"]["n"] == group["n"], "fact_partition")
    return group


def check_regressions(shape, facts, prior, integrated):
    # Historical replays are separate checks. Never insert them as new arms
    # in a holdout or increase the denominator with repeated observations.
    for key, layer in shape.items():
        old = prior["primary" if key == "main" else key]
        check(old["retainedUnits"] == layer["n"] and not any(old["changedDecisions"].values()),
              "changed_first_regression")
        for k in METRICS:
            check(all(layer[k]["arms"][a]["errors"] == old["revised"][a][k]["numerator"]
                      for a in ARMS[:-1]), "changed_first_counts")
    for key in ("main", "unchangedCaller", "byEdge", "includingDeletion", "neighbor", "behavior"):
        layer, record = facts[key], integrated["groups"][key]
        current = record["current"]
        check(record["old"] == current and layer["n"] == current["paired"]
              and layer["owners"] == current["owners"], "changed_second_regression")
        for k in METRICS:
            check(current[k] == [layer[k]["arms"][a]["errors"] for a in ARMS], "changed_second_counts")
    check(not integrated["changedOwners"] and not integrated["changedUnitIds"], "changed_assignments")


def collect(root):
    a, b, diag, prior, integrated = [read_snapshot(root / name, pin) for name, pin in PINS.items()]
    check(a["split"] == "holdout" and a["humanGap"] is None and a["humanSelection"] is None,
          "not_the_holdout")
    check(a["bootstrap"]["replicates"] == b["bootstrap"]["replicates"] == 10000, "bootstrap_design")
    check(not diag["preRegistered"] and diag["summarySha256"] == PINS["new-semantic/evidence/summary.json"],
          "diagnostic_binding")
    shape = {key: shape_group(a["primary" if key == "main" else key]) for key in ("main", "caller", "neighbor")}
    facts = {key: facts_group(b[key], b["ownerCounts"] if key == "main" else None)
             for key in ("main", "unchangedCaller", "byEdge", "includingDeletion", "neighbor", "behavior")}
    facts.update({key: facts_group(b["byType"][key]) for key in ("member", "call", "guard", "return")})
    check_regressions(shape, facts, prior, integrated)
    check(facts["behavior"]["n"] == 0 and b["coverage"]["lexical"]["unpaired"] ==
          diag["sharedFailureScenario"]["omitted"], "diagnostic_population")
    cb = facts["main"]["stale"]["arms"]
    errors, caught = cb["symbol"]["errors"], cb["symbol"]["errors"] - cb["directed"]["errors"]
    threshold = diag["sharedFailureScenario"]["minAdditionalSharedFailures"]
    check(caught / (errors + threshold) < .3 <= caught / (errors + threshold - 1), "sensitivity_threshold")
    check(math.isclose(caught / (errors + diag["sharedFailureScenario"]["omitted"]),
                       diag["sharedFailureScenario"]["adverseRelativeReduction"]), "sensitivity_bound")
    return dict(shape=shape, facts=facts, hashes=PINS,
                scenario=dict(caught=caught, limit=threshold, total=errors + threshold,
                              omitted=diag["sharedFailureScenario"]["omitted"],
                              loo={k: diag["estimates"][k]["leaveOneOwnerOut"] for k in ("directed", "compiler")}))


def encode(data, script, template):
    payload = json.dumps(data, ensure_ascii=True, allow_nan=False, separators=(",", ":"))
    for char in "<>&":
        payload = payload.replace(char, "\\u%04x" % ord(char))
    check("</script" not in script.lower(), "script_terminator")
    csp = base64.b64encode(hashlib.sha256(script.encode()).digest()).decode("ascii")
    for key, value in (("%%CSP%%", csp), ("%%SCRIPT%%", script), ("%%DATA%%", payload)):
        check(template.count(key) == 1, "template_mismatch")
        template = template.replace(key, value)
    return template.encode("utf-8")


def render(root):
    return encode(collect(root), (HERE / "guide.js").read_text("utf-8"),
                  (HERE / "guide.html.in").read_text("utf-8"))


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--root", type=Path, required=True)
    p.add_argument("--out", type=Path, required=True)
    args = p.parse_args()
    try:
        check(args.out.suffix.lower() == ".html", "expected_html")
        page = render(args.root)
        with args.out.open("xb") as stream:
            stream.write(page)
    except FileExistsError:
        p.exit(2, "output_exists\n")
    except ValueError as exc:
        p.exit(2, str(exc) + "\n")
    except (OSError, KeyError, TypeError):
        p.exit(2, "invalid_input_or_output\n")
    print(f"M6 | two independent cohorts | {len(page)} bytes | sha256 {sha(page)}")


if __name__ == "__main__":
    main()

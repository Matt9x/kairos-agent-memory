"""Build small IDE call contracts, or verify two JSONL files using the contracts alone.

The verify path uses only Python's standard library. It never opens the repository,
loads cases.py, imports upstream modules, or evaluates a submitted expression.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import keyword
import re
import sys
from pathlib import Path

SCHEMA = "kairos-ide-bindings/1"
CONTRACT_SHA256 = "f8e3182c958ba4e2c8e00409ca8924969b6fae649e9ac1958504d41b613a5ede"
PLACEHOLDER = "..."


class Invalid(ValueError):
    """Fixed error code, never a path, a submitted expression or a parser message."""


def require(condition, code):
    if not condition:
        raise Invalid(code)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def canonical(value):
    return (json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=True) + "\n").encode()


def identifier(s):
    return (isinstance(s, str) and s.isascii() and s.isidentifier()
            and not keyword.iskeyword(s) and s != "__debug__")


def parse_call(code, variables):
    """Recognize exactly the host's one-line grammar; no Python execution."""
    require(isinstance(code, str) and len(code) <= 2048, "invalid_call")
    match = re.fullmatch(r"api[ \t]*\(([A-Za-z_0-9,= \t]*)\)", code)
    require(match, "invalid_call")
    pieces = match.group(1).strip()
    terms = pieces.split(",") if pieces else []
    if terms and not terms[-1].strip():
        terms.pop()
    positions, named = [], {}
    for term in terms:
        parts = [p.strip() for p in term.split("=")]
        require(len(parts) in (1, 2) and all(map(identifier, parts)), "invalid_argument")
        if len(parts) == 1:
            require(not named, "positional_after_keyword")
            positions.append(parts[0])
        else:
            key, value = parts
            require(key not in named, "duplicate_keyword")
            named[key] = value
    values = positions + list(named.values())
    require(len(set(values)) == len(values) and set(values) == set(variables), "variable_mismatch")
    return positions, named


def destinations(code, variables, params):
    """An invalid binding returns None. Omitted optional parameters are never evaluated."""
    positional, named = parse_call(code, variables)
    regular = [p for p, kind, _ in params if kind in ("pos", "both")]
    kwargs = {p for p, kind, _ in params if kind in ("both", "kw")}
    required = {p for p, _, mandatory in params if mandatory}
    variadic = next((p for p, kind, _ in params if kind == "args"), None)
    bound = {}
    for i, value in enumerate(positional):
        if i < len(regular):
            bound[regular[i]] = value
        elif variadic is not None:
            # Variable input order is significant inside *args.
            bound[f"{variadic}[{i - len(regular)}]"] = value
        else:
            return None
    for key, value in named.items():
        if key not in kwargs or key in bound:
            return None
        bound[key] = value
    return bound if required <= bound.keys() else None


def parameters(fn, symbol):
    """Build-only projection. Retain names, binding kinds and required bits."""
    args = fn.args
    require(args.kwarg is None, "unsupported_variadic_keywords")
    static = any(getattr(d, "id", getattr(d, "attr", "")) == "staticmethod" for d in fn.decorator_list)
    positional = args.posonlyargs + args.args
    skip = int("." in symbol and not static)
    require(not skip or (positional and positional[0].arg in ("self", "cls")), "invalid_receiver")
    result = [[arg.arg, "pos" if i < len(args.posonlyargs) else "both", i < len(positional) - len(args.defaults)]
              for i, arg in enumerate(positional) if i >= skip]
    if args.vararg:
        result.append([args.vararg.arg, "args", False])
    result.extend([arg.arg, "kw", default is None] for arg, default in zip(args.kwonlyargs, args.kw_defaults))
    names = [p for p, _, _ in result]
    require(all(map(identifier, names)) and len(names) == len(set(names)), "invalid_parameter")
    return result


def build(cache):
    # The separate offline verifier does not import any of these modules.
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    import cases

    catalog = cases.catalog()
    rows = [r for r in catalog.values() if r["category"] != "native"]
    require(len(rows) == 24, "wrong_roster")
    seen = {r["parent"] for r in rows}
    for task in cases.TASKS.values():
        name = task["id"]
        if name in seen or name in cases.CUE_CASES or task["control"]:
            continue
        candidate = dict(id=cases.identifier("migration", name), category="migration",
                         parent=name, repo=task["repo"], symbol=task["symbol"])
        item = cases.material(candidate, cache)
        params = parameters(cases.locate(item["new"], task["symbol"]), task["symbol"])
        if (destinations(task["oldCall"], task["variables"], params)
                != destinations(task["newCall"], task["variables"], params)):
            rows.append(candidate)
    require(len(rows) == 30 and len({r["id"] for r in rows}) == 30, "wrong_roster")
    contracts = {}
    for row in rows:
        item = cases.material(row, cache)
        target = item["target"]
        source = item["new"]
        arguments = target["variables"]
        params = parameters(cases.locate(source, row["symbol"]), row["symbol"])
        expected = destinations(target["newCall"], arguments, params)
        require(expected is not None, "unbound_reference")
        prefix, suffix = item["current"].decode("utf-8").split(PLACEHOLDER)
        contracts[row["id"]] = dict(sourceSha256=digest(source), prefix=prefix, suffix=suffix,
                                    variables=arguments, params=params, expected=expected)
    return {"schema": SCHEMA, "cases": contracts}


def unique(values):
    obj = dict(values)
    require(len(obj) == len(values), "duplicate_field")
    return obj


def decode(raw):
    def invalid_number(_):
        raise Invalid("invalid_json")
    return json.loads(raw.decode("utf-8"), object_pairs_hook=unique, parse_constant=invalid_number)


def read_contracts(path):
    envelope = decode(path.read_bytes())
    require(digest(canonical(envelope)) == CONTRACT_SHA256, "contract_mismatch")
    return envelope["cases"]


def records(path):
    table = {}
    with path.open("rb") as stream:
        for raw in stream:
            row = decode(raw)
            require(type(row) is dict and type(row.get("pair")) is int and row["pair"] >= 0
                    and type(row.get("id")) is str, "invalid_pair")
            key = (row["pair"], row["id"])
            require(key not in table, "duplicate_pair_id")
            table[key] = row
    require(table, "empty_input")
    return table


def check_submission(contract, row, submission):
    text = submission.get("adapter")
    require(type(text) is str, "missing_adapter")
    actual = digest(text.encode("utf-8"))
    require(actual == submission.get("sha256") == row.get("fileDigest"), "adapter_digest")
    prefix, suffix = contract["prefix"], contract["suffix"]
    require(text.startswith(prefix) and text.endswith(suffix), "adapter_boundary")
    expression = text[len(prefix):len(text) - len(suffix)]
    applied = expression != PLACEHOLDER
    passed = applied and destinations(expression, contract["variables"], contract["params"]) == contract["expected"]
    require(row.get("applied") is applied, "applied_mismatch")
    require(row.get("passed") is passed, "passed_mismatch")
    return applied, passed


def verify(contracts, rows, submissions):
    require(rows.keys() == submissions.keys(), "roster_mismatch")
    applied = passed = 0
    for key, row in rows.items():
        require(key[1] in contracts, "unknown_case")
        a, p = check_submission(contracts[key[1]], row, submissions[key])
        applied += a
        passed += p
    return dict(ok=True, contracts=len(contracts), rows=len(rows), pairs=len({n for n, _ in rows}),
                applied=applied, passed=passed)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)
    make = sub.add_parser("build")
    make.add_argument("--cache", required=True, type=Path)
    make.add_argument("--out", required=True, type=Path)
    check = sub.add_parser("verify")
    for name in ("contracts", "rows", "submissions"):
        check.add_argument("--" + name, required=True, type=Path)
    check.add_argument("--expected-rows", type=int)
    check.add_argument("--expected-pairs", type=int)
    args = parser.parse_args()
    if args.command == "build":
        envelope = build(args.cache)
        payload = canonical(envelope)
        require(digest(payload) == CONTRACT_SHA256, "contract_mismatch")
        with args.out.open("xb") as file:
            file.write(payload)
        report = dict(ok=True, contracts=len(envelope["cases"]), sha256=digest(payload))
    else:
        report = verify(read_contracts(args.contracts), records(args.rows), records(args.submissions))
        require(args.expected_rows is None or report["rows"] == args.expected_rows, "row_count")
        require(args.expected_pairs is None or report["pairs"] == args.expected_pairs, "pair_count")
    print(json.dumps(report, sort_keys=True))


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        code = str(exc) if isinstance(exc, Invalid) else "output_exists" if isinstance(exc, FileExistsError) else "invalid_input"
        print(json.dumps({"ok": False, "code": code}), file=sys.stderr)
        sys.exit(1)

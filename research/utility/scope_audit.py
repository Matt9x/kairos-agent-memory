"""Audit omitted defaults and other declaration signals without reading model outputs.

Run with Python 3.14, e.g. python -I -B scope_audit.py --cache CACHE --output scope.json.
Only verified project helpers are imported. Public upstream files are parsed as text.
"""
from __future__ import annotations

import argparse
import ast
from collections import Counter
import hashlib
import importlib.util
import inspect
import json
import math
from pathlib import Path
import re
import sys
import warnings


PINS = {
    "data/tasks.json": "769a74ae75f30214674cff8dd4c0f5f6ce65fc1109c2dbb9e2c528f11ae00d46",
    "binding.py": "aa6269912b0e24cd71e3ccb97505957798b92932914a53afe5632701709977d2",
    "utility_oracle.py": "17b839b9fa4ed3af5877028800a0ca1a61ebb9bc502689742d90f1b23f6a4628",
}
PROTOCOL = "fcf22adc3b7eb3e5421ca6d820a86f3188dd25bad391b878bc7e64c7297563c1"
HERE = Path(__file__).resolve().parent
P = inspect.Parameter
DEPRECATION = re.compile(r"\bdeprecat(?:ed|ion|ing|es|e)\b", re.I)


def check(condition, message):
    if not condition:
        raise ValueError(message)


def pinned(base, key):
    raw = (base / key).read_bytes()
    check(hashlib.sha256(raw).hexdigest() == PINS[key], "Unexpected input: " + key)
    return raw


def load_helper(base, name):
    filename = name + ".py"
    pinned(base, filename)
    spec = importlib.util.spec_from_file_location(name, base / filename)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def syntax(node):
    return None if node is None else ast.dump(node, include_attributes=False)


def leaf(node):
    while isinstance(node, ast.Call):
        node = node.func
    return getattr(node, "id", getattr(node, "attr", ""))


def locate(text, symbol):
    obj = ast.parse(text)
    for segment in symbol.split("."):
        candidates = [n for n in obj.body if isinstance(n, (ast.ClassDef, ast.FunctionDef, ast.AsyncFunctionDef))
                      and n.name == segment]
        check(len(candidates) == 1, "Ambiguous declaration")
        obj = candidates[0]
    check(isinstance(obj, (ast.FunctionDef, ast.AsyncFunctionDef)), "Not a function")
    return obj


def body_info(fn):
    body = fn.body
    if ast.get_docstring(fn, clean=False) is not None:
        body = body[1:]
    return tuple(syntax(stmt) for stmt in body)


def warnings_in(fn):
    # A mention identifies a cue, not whether the warning is active for a given call.
    names = {"DeprecationWarning", "PendingDeprecationWarning", "FutureWarning"}
    return {
        "doc": bool(DEPRECATION.search(ast.get_docstring(fn, clean=False) or "")),
        "warningName": any(isinstance(node, (ast.Name, ast.Attribute)) and leaf(node) in names
                           for stmt in fn.body for node in ast.walk(stmt)),
        "decorator": any("deprecat" in leaf(d).lower() for d in fn.decorator_list),
    }


def omitted(fn, call, symbol):
    """Reconstruct argument presence without evaluating a single upstream expression."""
    a = fn.args
    positions = a.posonlyargs + a.args
    defaults = [None] * (len(positions) - len(a.defaults)) + list(a.defaults)
    definitions = {}
    params = []
    skip = int("." in symbol and not any(leaf(d) == "staticmethod" for d in fn.decorator_list))

    def define(node, kind, default):
        if default is not None:
            definitions[node.arg] = default
        params.append(P(node.arg, kind, default=P.empty if default is None else object()))

    for i, (node, default) in enumerate(zip(positions, defaults)):
        if i >= skip:
            define(node, P.POSITIONAL_ONLY if i < len(a.posonlyargs) else P.POSITIONAL_OR_KEYWORD, default)
    if a.vararg:
        define(a.vararg, P.VAR_POSITIONAL, None)
    for node, default in zip(a.kwonlyargs, a.kw_defaults):
        define(node, P.KEYWORD_ONLY, default)
    check(a.kwarg is None, "Unsupported variadic keywords")
    expr = ast.parse(call, mode="eval").body
    check(isinstance(expr, ast.Call) and isinstance(expr.func, ast.Name) and expr.func.id == "api",
          "Unsupported call shape")
    check(all(k.arg for k in expr.keywords), "Keyword expansion")
    bound = inspect.Signature(params).bind(*[object() for _ in expr.args],
                                           **{k.arg: object() for k in expr.keywords})
    return ({name: default for name, default in definitions.items() if name not in bound.arguments},
            set(bound.arguments))


def describe(node):
    """Include only short scalar metadata or the AST category, never source text."""
    result = {"line": node.lineno, "form": type(node).__name__}
    if isinstance(node, ast.Constant):
        x = node.value
        result["type"] = type(x).__name__
        if (type(x) in (int, bool, type(None)) or (type(x) is float and math.isfinite(x))
                or (isinstance(x, str) and len(x) <= 30 and re.fullmatch(r"[A-Za-z_0-9.: /+-]*", x))):
            result["value"] = x
    return result


def compare_defaults(before, after, before_bound, after_bound):
    result = []
    for name in sorted(before.keys() | after.keys()):
        first, second = before.get(name), after.get(name)
        if syntax(first) == syntax(second):
            continue
        if first is None:
            kind = "becameOmitted" if name in before_bound else "added"
        elif second is None:
            kind = "becameSupplied" if name in after_bound else "removed"
        elif isinstance(first, ast.Constant) and isinstance(second, ast.Constant):
            kind = "constant"
        else:
            kind = "expression"
        result.append({"parameter": name, "kind": kind,
                       "old": describe(first) if first else None,
                       "new": describe(second) if second else None})
    return result


def analysis(task, cache, binding, oracle):
    files, nodes, project, forms = {}, {}, {}, {}
    for era in ["old", "new"]:
        spec = task[era]
        binding.load_pinned(cache, spec, license_file=True)
        source = binding.load_pinned(cache, spec).decode("utf-8-sig")
        check(oracle.verify(task, source, task[era+"Call"], era=era)["passed"], "Failed reference")
        fn = locate(source, task["symbol"])
        project[era] = binding.project(source, task["symbol"], task["oldCall"])
        forms[era] = binding.signature(binding.declared(source, task["symbol"]))
        links = {"line": fn.lineno, "path": spec["path"], "tag": spec["tag"], "commit": spec["sha"]}
        links["url"] = "https://github.com/" + task["repo"] + "/blob/" + spec["sha"] + "/" + spec["path"]
        files[era], nodes[era] = links, fn
        if era == "new":
            old_ok = oracle.verify(task, source, task["oldCall"])["passed"]
    old, new = nodes["old"], nodes["new"]
    old_cues, new_cues = warnings_in(old), warnings_in(new)
    compatible = project["old"] is not None and project["old"] == project["new"]
    changed = body_info(old) != body_info(new)
    group = ("migration" if not old_ok else "stableControl" if task["control"] else
             "changedBody" if changed else "other")
    row = {
        "id": task["id"], "repo": task["repo"], "symbol": task["symbol"], "split": task["split"],
        "old": files["old"], "new": files["new"], "oldCallBindsAsExpected": old_ok,
        "projectedReusable": compatible, "bodyChanged": changed, "group": group,
        "displayShapeChanged": forms["old"] != forms["new"],
        "decoratorsChanged": list(map(syntax, old.decorator_list)) != list(map(syntax, new.decorator_list)),
        "returnAnnotationChanged": syntax(old.returns) != syntax(new.returns),
        "newDeprecationCues": [k for k in old_cues if not old_cues[k] and new_cues[k]],
        "omissions": None,
    }
    if old_ok:
        a, a_bound = omitted(old, task["oldCall"], task["symbol"])
        b, b_bound = omitted(new, task["oldCall"], task["symbol"])
        row["omissions"] = compare_defaults(a, b, a_bound, b_bound)
    return row


def summary(rows):
    counts = Counter()
    any_common = []
    for r in rows:
        kinds = [change["kind"] for change in r["omissions"] or []]
        common = bool({"constant","expression"} & set(kinds))
        if common:
            any_common.append(r)
        for key in ["displayShapeChanged","decoratorsChanged","returnAnnotationChanged"]:
            counts[key] += bool(r[key])
        counts["newDeprecationCues"] += bool(r["newDeprecationCues"])
        counts["changedDefaultInvisibleInShape"] += common and not r["displayShapeChanged"]
        counts["anyOmittedParameterDelta"] += bool(kinds)
        counts["anySignal"] += bool(kinds or r["decoratorsChanged"] or r["returnAnnotationChanged"]
                                    or r["newDeprecationCues"])
        for kind in ["constant","expression","added","removed","becameSupplied","becameOmitted"]:
            counts[kind+"Tasks"] += kind in kinds
            counts[kind+"Params"] += kinds.count(kind)
    return dict(tasks=len(rows), repos=len({r["repo"] for r in rows}), changedDefaultTasks=len(any_common),
                changedDefaultRepos=len({r["repo"] for r in any_common}), **counts)


def run(library, cache):
    check(hashlib.sha256((HERE/"scope-protocol.md").read_bytes()).hexdigest() == PROTOCOL,
          "Unexpected scope protocol")
    binding = load_helper(library, "binding")
    oracle = load_helper(library, "utility_oracle")
    tasks = json.loads(pinned(library,"data/tasks.json"))
    check(len(tasks) == len({t["id"] for t in tasks}) == 87, "Invalid task roster")
    rows = []
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", SyntaxWarning)
        for task in tasks:
            try:
                rows.append(analysis(task, cache, binding, oracle))
            except Exception as exc:
                raise ValueError("Scope audit stopped at " + task["id"] + ": " + type(exc).__name__) from None
    groups = {}
    for part in ["development","test","all"]:
        group = [r for r in rows if part == "all" or r["split"] == part]
        core = [r for r in group if r["group"] == "changedBody"]
        groups[part] = {
            "groups": {k: sum(r["group"] == k for r in group)
                       for k in ["migration","changedBody","stableControl","other"]},
            "stableControl": summary([r for r in group if r["group"] == "stableControl"]),
            "changedBody": summary(core),
            "reusedChangedBody": summary([r for r in core if r["projectedReusable"]]),
            "reusedAll": summary([r for r in group if r["projectedReusable"]]),
        }
    return {"schema":"kairos-omitted-defaults/1","inputs":PINS,"protocolSha256":PROTOCOL,
            "staticOnly":True, "runtimeSemantics":"unknown", "summary":groups, "rows":rows}


if __name__=="__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("--library", type=Path, default=HERE)
    parser.add_argument("--cache", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    opts=parser.parse_args()
    data=run(opts.library, opts.cache)
    encoded=(json.dumps(data, ensure_ascii=False, sort_keys=True, indent=2)+"\n").encode()
    if opts.output.exists():
        check(opts.output.read_bytes()==encoded, "Existing report differs")
    else:
        with opts.output.open("xb") as f: f.write(encoded)
    print("scope",len(data["rows"]), "sha256",hashlib.sha256(encoded).hexdigest())
    for part in ["development","test","all"]:
        print(part,data["summary"][part]["groups"])
        print("changed, reused",data["summary"][part]["reusedChangedBody"])

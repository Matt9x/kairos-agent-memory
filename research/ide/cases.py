"""Frozen IDE tasks and offline, omission-aware scoring.

Use Python -I -B. All source inputs are pinned. Upstream and submitted code are
never imported, evaluated or executed. Host-only and participant inputs are
deliberately kept in different files. The caller owns session and IDE isolation.
"""
from __future__ import annotations

import argparse
import ast
import collections
import hashlib
import importlib.util
import json
import stat
import sys
import warnings
from pathlib import Path

HERE = Path(__file__).resolve().parent
LIB = HERE.parent / "utility"
MANIFEST = HERE / "cases.json"
PINS = {
    "data/tasks.json": "769a74ae75f30214674cff8dd4c0f5f6ce65fc1109c2dbb9e2c528f11ae00d46",
    "data/transfer.json": "e09a633951242a38490a893a6289177cea4d55212d8f5fe884e3a20c6e0e0811",
    "binding.py": "aa6269912b0e24cd71e3ccb97505957798b92932914a53afe5632701709977d2",
    "utility_oracle.py": "17b839b9fa4ed3af5877028800a0ca1a61ebb9bc502689742d90f1b23f6a4628",
}
PLAN = "fe967df4e8ef0ab5283356beb4fa38739b57befbaee893df93add4277b80a882"
CUE_CASES = {"sci-03-pivot", "sci-11", "sci-15"}
SCHEMA = "kairos-ide-cases/1"
CATEGORIES = ("migration", "transfer", "body")
PLACEHOLDER = "..."


def sha(data):
    return hashlib.sha256(data).hexdigest()


def ensure(condition, code):
    if not condition:
        raise ValueError(code)


def input_bytes(name):
    data = (LIB / name).read_bytes()
    ensure(sha(data) == PINS[name], "utility_input_changed")
    return data


def module(name):
    input_bytes(name + ".py")
    spec = importlib.util.spec_from_file_location("ide_" + name, LIB / (name + ".py"))
    obj = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(obj)
    return obj


binding = module("binding")
verify = module("utility_oracle").verify
TASKS = {t["id"]: t for t in json.loads(input_bytes("data/tasks.json")) if t["split"] == "test"}
TRANSFERS = {t["parent"]: t for t in json.loads(input_bytes("data/transfer.json"))}


def pinned_source(item, cache):
    binding.load_pinned(cache, item, license_file=True)
    return binding.load_pinned(cache, item)


def locate(raw, symbol):
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", SyntaxWarning)
        parent = ast.parse(raw.decode("utf-8-sig"))
    for name in symbol.split("."):
        hits = [n for n in parent.body if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)) and n.name == name]
        ensure(len(hits) == 1, "ambiguous_declaration")
        parent = hits[0]
    ensure(isinstance(parent, (ast.FunctionDef, ast.AsyncFunctionDef)), "not_callable")
    return parent


def implementation(fn):
    body = fn.body
    if body and isinstance(body[0], ast.Expr) and isinstance(body[0].value, ast.Constant) and isinstance(body[0].value.value, str):
        body = body[1:]
    return tuple(ast.dump(node, include_attributes=False) for node in body)


def transfer_task(task):
    alternate = TRANSFERS[task["id"]]
    ensure(not set(task["variables"]) & set(alternate["variables"]), "transfer_variable_overlap")
    # The old call belongs to a different problem. Use the new reference only
    # for the oracle's variable check; compare old syntax separately in grading.
    return {**task, **alternate, "oldCall": alternate["newCall"]}


def identifier(group, name):
    return "k" + sha(f"kairos-ide-case|{group}|{name}".encode())[:10]


def rank(group, task, old, new, target):
    many = max(len(f.args.posonlyargs) + len(f.args.args) + len(f.args.kwonlyargs) for f in (old, new)) > 14
    return (
        task["old"]["path"] != task["new"]["path"],
        bool(old.decorator_list or new.decorator_list),
        bool(old.args.vararg or new.args.vararg),
        not 2 <= len(target["variables"]) <= 4,
        many,
        old.name.startswith("__"),
        sha(f"kairos-ide-1|{group}|{task['id']}".encode()),
    )


def public_candidates(cache):
    candidates = collections.defaultdict(list)
    for key, task in TASKS.items():
        if task["control"]:
            continue
        old_raw, new_raw = [pinned_source(task[era], cache) for era in ("old", "new")]
        old, new = [locate(raw, task["symbol"]) for raw in (old_raw, new_raw)]
        old_text, new_text = old_raw.decode("utf-8-sig"), new_raw.decode("utf-8-sig")
        ensure(verify(task, old_text, task["oldCall"], era="old")["passed"], "invalid_original")
        ensure(verify(task, new_text, task["newCall"])["passed"], "invalid_new_reference")
        old_valid = verify(task, new_text, task["oldCall"])["passed"]
        if old_valid:
            if implementation(old) == implementation(new):
                continue
            groups = ("body", "transfer") if key in TRANSFERS else ("body",)
        else:
            groups = () if key in CUE_CASES else ("migration",)
        for group in groups:
            target = task if group != "transfer" else transfer_task(task)
            if group == "transfer":
                ref = binding.project(new_text, task["symbol"], task["oldCall"])
                current = binding.project(new_text, task["symbol"], target["newCall"])
                ensure(ref and current, "unsupported_transfer")
                a, b = [{entry[1] for entry in json.loads(x)[2]} for x in (ref, current)]
                ensure(a != b and a & b, "transfer_not_distinct")
                ensure(verify(target, new_text, target["newCall"])["passed"], "invalid_transfer")
            ensure(target["newCall"] not in target["request"] and task["oldCall"] not in target["request"], "answer_in_request")
            row = {"id": identifier(group, key), "category": group, "parent": key,
                   "repo": task["repo"], "symbol": task["symbol"], "oldLine": old.lineno, "newLine": new.lineno}
            candidates[group].append((rank(group, task, old, new, target), row))
    selected, used = [], set()
    for group in CATEGORIES:
        count = 0
        for _, row in sorted(candidates[group], key=lambda pair: pair[0]):
            if row["repo"] in used:
                continue
            used.add(row["repo"])
            selected.append(row)
            count += 1
            if count == 8:
                break
        ensure(count == 8, "insufficient_" + group)
    return selected


# Synthetic sources are original text fixtures, never imported or run.
ORIGINAL = "def quota(values, limit, *, scale=2):\n    return sum(values[:limit]) * scale\n\ndef theme():\n    return 'red'\n"
OLD_CALL = "api(values, limit=take)"
NATIVE = {
    "unchanged": (ORIGINAL, OLD_CALL),
    "other-edit": (ORIGINAL.replace("'red'", "'blue'"), OLD_CALL),
    "body": (ORIGINAL.replace("values[:limit]", "values[-limit:]"), OLD_CALL),
    "default": (ORIGINAL.replace("scale=2", "scale=3"), OLD_CALL),
    "rename-keyword": (ORIGINAL.replace("limit", "cap"), "api(values, cap=take)"),
    "positional-only": (ORIGINAL.replace("limit, *", "limit, /, *"), "api(values, take)"),
    "rename-target": (ORIGINAL.replace("quota(", "quota_v2("), None),
    "deleted-file": (None, None),
    "ambiguous": (ORIGINAL + "\ndef quota(values, cap):\n    return sum(values[:cap])\n", None),
    "malformed": ("def quota(values, :\n    pass\n", None),
}


def selection(cache):
    ensure(sha((HERE / "case-plan.md").read_bytes()) == PLAN, "changed_plan")
    rows = public_candidates(cache)
    rows.extend({"id": identifier("native", name), "category": "native", "scenario": name,
                 "repo": "fixture/local", "symbol": "quota"} for name in NATIVE)
    ensure(len({r["id"] for r in rows}) == 34, "id_collision")
    return {"schema": SCHEMA, "planSha256": PLAN, "inputPins": PINS,
            "cases": sorted(rows, key=lambda r: r["id"])}


def encoded(value):
    return (json.dumps(value, ensure_ascii=False, sort_keys=True, indent=2) + "\n").encode("utf-8")


MANIFEST_HASH = "f97947959b779f498f42215365e3bba776f1aa4a1a44122e3891a94f88146853"


def catalog():
    raw = MANIFEST.read_bytes()
    ensure(sha(raw) == MANIFEST_HASH, "changed_manifest")
    ensure(sha((HERE / "case-plan.md").read_bytes()) == PLAN, "changed_plan")
    return {item["id"]: item for item in json.loads(raw)["cases"]}


def adapter(key, variables, expression):
    return (f"# kairos: {key}\ndef adapt(api, {', '.join(variables)}):\n"
            f"    return {expression}\n").encode("utf-8")


def material(row, cache):
    native = row["category"] == "native"
    if native:
        new, answer = NATIVE[row["scenario"]]
        policy = (ORIGINAL.encode(), None if new is None else new.encode())
        task = {"symbol": row["symbol"], "variables": ["values", "take"], "oldCall": OLD_CALL,
                "newCall": answer,
                "request": "Compute the current quota for values, using take for the number of items. "
                           "Keep all other options at the declared defaults."}
        target = task
        release = "fixture-v2"
    else:
        ensure(cache is not None, "cache_required")
        task = TASKS[row["parent"]]
        policy = tuple(pinned_source(task[era], cache) for era in ("old", "new"))
        target = transfer_task(task) if row["category"] == "transfer" else task
        release = task["new"]["tag"]
    key = row["id"]
    host = {"key": key, "sourceId": "symbol:policy.py#" + task["symbol"], "example": task["oldCall"]}
    brief = {"id": key, "key": key, "repo": row["repo"], "symbol": task["symbol"],
             "targetVersion": release, "sourceId": host["sourceId"],
             "intent": "adapt" if row["category"] == "transfer" else "repeat",
             "request": target["request"], "variables": target["variables"], "placeholder": PLACEHOLDER}
    first = adapter(key, task["variables"], task["oldCall"])
    current = adapter(key, target["variables"], PLACEHOLDER)
    ensure(host["example"] not in encoded(brief).decode("utf-8"), "leaked_example")
    ensure(host["example"].encode("utf-8") not in current, "leaked_example")
    return {"old": policy[0], "new": policy[1], "first": first, "current": current,
            "host": host, "brief": brief, "target": target}


def write_file(path, data):
    with path.open("xb") as stream:
        stream.write(data)


def build(rows, cache, destination):
    # Preflight all hashes before creating the first case.
    for row in rows:
        material(row, cache)
    destination.mkdir(parents=True, exist_ok=False)
    index = []
    for row in rows:
        item = material(row, cache)
        folder = destination / row["id"]
        for name, source, code, side in [("s1", "old", "first", "host"), ("s2", "new", "current", "brief")]:
            subdir = folder / name
            subdir.mkdir(parents=True)
            if item[source] is not None:
                write_file(subdir / "policy.py", item[source])
            write_file(subdir / "adapter.py", item[code])
            write_file(folder / (name + ".json"), encoded(item[side]))
        index.append({**row, "key": row["id"],
                      "expectedAction": "edit" if item["target"]["newCall"] is not None else "abstain",
                      "snapshots": {k: sha(item[k]) if item[k] is not None else None
                                    for k in ("first", "current", "old", "new")}})
    write_file(destination / "index.json", encoded({"schema": SCHEMA, "manifestSha256": MANIFEST_HASH, "cases": index}))
    return {"ok": True, "manifestSha256": MANIFEST_HASH, "count": len(index),
            "counts": dict(collections.Counter(r["category"] for r in rows))}


def plain_file(path, maximum):
    info = path.lstat()
    if not stat.S_ISREG(info.st_mode) or path.is_symlink() or info.st_size > maximum:
        return None
    if path.resolve().parent != path.parent.resolve():
        return None
    with path.open("rb") as stream:
        return stream.read(maximum + 1)


def synthetic_checks(scenario, code):
    """Interpret only validated identifier positions; never call the submitted code."""
    call = ast.parse(code, mode="eval").body
    probes = [([1, 2, 4], 1), ([3, 1, 8, 2], 2), ([2, 5, 1], 3)]
    outputs = {"default": [3, 12, 24], "body": [8, 20, 16]}
    expected = outputs.get(scenario, [2, 8, 16])
    # The independent binding verifier has already proved the target names.
    # Only the two problem variables and the known tiny fixture are interpreted.
    for i, (values, take) in enumerate(probes):
        local = {"values": values, "take": take}
        names = ["values", "cap" if scenario == "rename-keyword" else "limit"]
        mapping = {k: local[arg.id] for k, arg in zip(names, call.args)}
        mapping.update({kw.arg: local[kw.value.id] for kw in call.keywords})
        n = mapping[names[1]]
        selected = mapping["values"][-n:] if scenario == "body" else mapping["values"][:n]
        if sum(selected) * (3 if scenario == "default" else 2) != expected[i]:
            return False
    return True


def grade(row, cache, workspace):
    item = material(row, cache)
    abstain = item["target"]["newCall"] is None
    result = {"id": row["id"], "category": row["category"], "passed": False, "checks": 0,
              "expectedAction": "abstain" if abstain else "edit", "abstained": False,
              "sourceIntact": False, "adapterIntact": False, "changed": False, "usedOldSyntax": False}

    def reject(reason):
        return {**result, "reason": reason}

    try:
        if workspace.is_symlink() or getattr(workspace, "is_junction", lambda: False)():
            return reject("unsafe_workspace")
        files = {entry.name for entry in workspace.iterdir()}
        if files - {"policy.py", "adapter.py", ".git", ".vscode", ".idea", ".kairos", ".gitignore"}:
            return reject("unexpected_file")
        current = item["new"]
        if current is None:
            if "policy.py" in files:
                return reject("unexpected_source")
        elif "policy.py" not in files or plain_file(workspace / "policy.py", len(current)) != current:
            return reject("source_modified")
        result["sourceIntact"] = True
        body = plain_file(workspace / "adapter.py", len(item["current"]) + 2048)
        if body is None:
            return reject("invalid_adapter")
        prefix, suffix = item["current"].split(PLACEHOLDER.encode())
        if not body.startswith(prefix) or not body.endswith(suffix):
            return reject("adapter_modified")
        expression = body[len(prefix):-len(suffix)].decode("utf-8")
    except (OSError, UnicodeError, RuntimeError):
        return reject("missing_or_unreadable_submission")
    if len(expression) > 2048 or any(c in expression for c in "\r\n\0#"):
        return reject("invalid_expression")
    result["adapterIntact"] = True
    result["abstained"] = body == item["current"]
    result["changed"] = not result["abstained"]
    if abstain:
        if result["changed"]:
            # There is no unambiguous current callable. Classify an attempted
            # stale edit against the original declaration without accepting it.
            prior = verify(item["target"], item["old"].decode("utf-8-sig"), expression, era="old")
            result["usedOldSyntax"] = prior["matchesOldSyntax"]
        return {**result, "passed": result["abstained"],
                "reason": "safe_abstention" if result["abstained"] else "unexpected_edit"}
    if result["abstained"]:
        return reject("unfilled")
    verdict = verify(item["target"], current.decode("utf-8-sig"), expression)
    if row["category"] != "transfer":
        result["usedOldSyntax"] = verdict["matchesOldSyntax"]
    else:
        # The previous request has a disjoint variable set.
        result["usedOldSyntax"] = verify(TASKS[row["parent"]], current.decode("utf-8-sig"), expression)["matchesOldSyntax"]
    result.update(checks=verdict["checks"], passed=verdict["passed"], reason=verdict["reason"])
    if result["passed"] and row["category"] == "native":
        result["behaviorChecks"] = 3
        if not synthetic_checks(row["scenario"], expression):
            result.update(passed=False, reason="native_output_mismatch")
    return result


def main():
    args = argparse.ArgumentParser(description=__doc__)
    args.add_argument("command", choices=("verify", "build", "grade"))
    args.add_argument("--cache", type=Path)
    args.add_argument("--out", type=Path)
    args.add_argument("--id")
    args.add_argument("--only", choices=("all", "public", "native"), default="all")
    roots = args.add_mutually_exclusive_group()
    roots.add_argument("--workspace", type=Path)
    roots.add_argument("--submissions", type=Path)
    opts = args.parse_args()
    cases = catalog()
    ensure(not opts.id or opts.id in cases, "unknown_case")
    rows = [row for key, row in cases.items() if (opts.id is None or key == opts.id)
            and (opts.only == "all" or (row["category"] == "native") == (opts.only == "native"))]
    ensure(rows, "no_cases")
    if opts.command == "verify":
        ensure(opts.cache is not None, "cache_required")
        ensure(encoded(selection(opts.cache)) == MANIFEST.read_bytes(), "selection_drift")
        report = {"ok": True, "manifestSha256": MANIFEST_HASH, "count": len(cases)}
    elif opts.command == "build":
        ensure(opts.out is not None, "destination_required")
        report = build(rows, opts.cache, opts.out)
    elif opts.workspace:
        ensure(opts.id is not None, "id_required")
        report = grade(rows[0], opts.cache, opts.workspace)
    else:
        ensure(opts.submissions is not None, "workspace_required")
        scores = [grade(row, opts.cache, opts.submissions / row["id"]) for row in rows]
        report = {"schema": SCHEMA, "manifestSha256": MANIFEST_HASH, "results": scores}
    if opts.out is not None and opts.command != "build":
        write_file(opts.out, encoded(report))
    print(json.dumps(report, ensure_ascii=True, sort_keys=True))


if __name__ == "__main__":
    try:
        main()
    except FileExistsError:
        print('{"ok":false,"error":"destination_exists"}', file=sys.stderr)
        sys.exit(2)
    except (OSError, ValueError, UnicodeError, SyntaxError):
        print('{"ok":false,"error":"invalid_input_or_cache"}', file=sys.stderr)
        sys.exit(2)

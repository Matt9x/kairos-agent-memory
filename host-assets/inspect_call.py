"""Isolated, read-only Python declaration inspection. No application imports or evaluation."""
from __future__ import annotations

import ast
import hashlib
import json
import keyword
import sys
import warnings

MAX_SOURCE = 2 * 1024 * 1024
MAX_REQUEST = 8 * 1024 * 1024
MAX_CALL = 2048
MAX_ARGS = 256
MAX_NAME = 128
MAX_SIGNATURE = 4096
FUNCTIONS = (ast.FunctionDef, ast.AsyncFunctionDef)
DEFINITIONS = FUNCTIONS + (ast.ClassDef,)
WARNING_CATEGORIES = {"DeprecationWarning", "PendingDeprecationWarning", "FutureWarning"}


class Rejected(Exception):
    """Only fixed codes are public."""


def require(condition, code):
    if not condition:
        raise Rejected(code)


def identifier(name):
    return (type(name) is str and 0 < len(name) <= MAX_NAME and name.isascii()
            and name.isidentifier() and not keyword.iskeyword(name) and name != "__debug__")


def digest(value):
    payload = json.dumps(value, separators=(",", ":"), ensure_ascii=True)
    return hashlib.sha256(payload.encode("ascii")).hexdigest()


def leaf(node):
    while isinstance(node, ast.Call):
        node = node.func
    return getattr(node, "id", getattr(node, "attr", ""))


def decorators(node):
    return {leaf(item) for item in node.decorator_list}


def select(scope, name):
    """Accept a single direct declaration, never an overload set or conditional definition."""
    direct = [n for n in scope.body if isinstance(n, DEFINITIONS) and n.name == name]
    require(direct, "SYMBOL_NOT_FOUND")
    require(len(direct) == 1, "AMBIGUOUS_SYMBOL")
    target = direct[0]
    stack = list(scope.body)
    while stack:
        node = stack.pop()
        if isinstance(node, DEFINITIONS):
            if node is not target and node.name == name:
                raise Rejected("AMBIGUOUS_SYMBOL")
            # Definition headers execute in the surrounding scope. A named
            # expression in a default, decorator or base can replace a binding.
            stack.extend(node.decorator_list)
            if isinstance(node, ast.ClassDef):
                stack.extend(node.bases)
                stack.extend(node.keywords)
            else:
                stack.append(node.args)
                if node.returns is not None:
                    stack.append(node.returns)
            continue
        if isinstance(node, ast.Lambda):
            stack.append(node.args)
            continue
        if isinstance(node, ast.comprehension):
            # Iteration targets are local, walrus targets in filters are not.
            stack.append(node.iter)
            stack.extend(node.ifs)
            continue
        # Pattern captures and exception targets store identifiers as strings.
        if isinstance(node, (ast.MatchAs, ast.MatchStar, ast.ExceptHandler)) and node.name == name:
            raise Rejected("AMBIGUOUS_SYMBOL")
        if isinstance(node, ast.MatchMapping) and node.rest == name:
            raise Rejected("AMBIGUOUS_SYMBOL")
        if isinstance(node, ast.Name) and isinstance(node.ctx, (ast.Store, ast.Del)) and node.id == name:
            raise Rejected("AMBIGUOUS_SYMBOL")
        if isinstance(node, ast.alias) and (node.asname or node.name.split(".")[0]) == name:
            raise Rejected("AMBIGUOUS_SYMBOL")
        stack.extend(ast.iter_child_nodes(node))
    return target


def locate(text, parts):
    require(type(text) is str and text.strip(), "INVALID_SOURCE")
    require(len(text.encode("utf-8")) <= MAX_SOURCE, "LIMIT_EXCEEDED")
    try:
        root = ast.parse(text.removeprefix("\ufeff"))
    except (SyntaxError, ValueError, OverflowError):
        raise Rejected("INVALID_SOURCE") from None
    target = select(root, parts[0])
    owner = None
    if len(parts) == 2:
        require(isinstance(target, ast.ClassDef), "UNSUPPORTED_SYMBOL")
        owner = target
        target = select(owner, parts[1])
    require(isinstance(target, FUNCTIONS), "UNSUPPORTED_SYMBOL")
    tags = decorators(target)
    require(not tags.intersection({"overload", "property", "cached_property", "setter", "deleter"}),
            "UNSUPPORTED_SYMBOL")
    require(not {"classmethod", "staticmethod"}.issubset(tags), "UNSUPPORTED_SYMBOL")
    return target, owner


def warning_flags(target, owner):
    """Report syntactic cues, not whether a particular branch or warning will run."""
    flags = set()
    tags = decorators(target)
    if owner:
        tags |= decorators(owner)
    if tags:
        flags.add("decorated")
    if "deprecated" in tags:
        flags.add("deprecated")
    if isinstance(target, ast.AsyncFunctionDef):
        flags.add("async")
    if target.args.kwarg:
        flags.add("variadic-keywords")
    for stmt in target.body:
        stack = [stmt]
        while stack:
            node = stack.pop()
            if isinstance(node, DEFINITIONS + (ast.Lambda,)):
                continue
            if isinstance(node, ast.Call) and leaf(node.func) in {"warn", "warn_explicit", "warn_deprecated"}:
                category = node.args[1] if len(node.args) > 1 else None
                for kw in node.keywords:
                    if kw.arg == "category":
                        category = kw.value
                if leaf(category) in WARNING_CATEGORIES or leaf(node.func) == "warn_deprecated":
                    direct = isinstance(stmt, ast.Expr) and stmt.value is node
                    flags.add("deprecated" if direct else "deprecation-guarded")
            stack.extend(ast.iter_child_nodes(node))
    return sorted(flags)


def declaration(fn, owner):
    args = fn.args
    positional = args.posonlyargs + args.args
    defaults = [None] * (len(positional) - len(args.defaults)) + args.defaults
    fields = [(item.arg, "pos" if i < len(args.posonlyargs) else "both", defaults[i])
              for i, item in enumerate(positional)]
    if args.vararg:
        fields.append((args.vararg.arg, "args", None))
    fields.extend((item.arg, "kw", default) for item, default in zip(args.kwonlyargs, args.kw_defaults))
    if args.kwarg:
        fields.append((args.kwarg.arg, "kwargs", None))
    require(len(fields) <= MAX_ARGS, "LIMIT_EXCEEDED")
    names = [item[0] for item in fields]
    require(len(names) == len(set(names)), "INVALID_SOURCE")
    require(all(identifier(n) for n in names), "UNSUPPORTED_SYMBOL")
    if owner:
        # Private method parameters can be name-mangled at class construction.
        require(not any(n.startswith("__") and not n.endswith("__") for n in names),
                "UNSUPPORTED_SYMBOL")
        if "staticmethod" not in decorators(fn):
            require(positional and positional[0].arg in {"cls", "self"}, "UNSUPPORTED_SYMBOL")
            fields.pop(0)
    return fields


def signature(fields):
    names = []
    keyword_mode = False
    for index, (name, kind, default) in enumerate(fields):
        if kind == "kw" and not keyword_mode:
            names.append("*")
            keyword_mode = True
        if kind in ("args", "kwargs"):
            names.append(("*" if kind == "args" else "**") + name)
            keyword_mode = True
        else:
            names.append(name + ("=..." if default is not None else ""))
        if kind == "pos" and (index + 1 == len(fields) or fields[index + 1][1] != "pos"):
            names.append("/")
    result = "api(" + ", ".join(names) + ")"
    require(len(result) <= MAX_SIGNATURE, "LIMIT_EXCEEDED")
    return result


def validate_plan(plan):
    require(type(plan) is dict and set(plan) == {"positional", "keywords"}, "INVALID_PLAN")
    n, keys = plan["positional"], plan["keywords"]
    require(type(n) is int and n >= 0 and type(keys) is list, "INVALID_PLAN")
    require(n + len(keys) <= MAX_ARGS, "LIMIT_EXCEEDED")
    require(all(identifier(k) for k in keys) and len(keys) == len(set(keys)), "INVALID_PLAN")
    # A caller-supplied plan must fit the same reply budget as a saved example.
    require(sum(len(k) + 1 for k in keys) <= MAX_CALL, "LIMIT_EXCEEDED")
    return {"positional": n, "keywords": sorted(keys)}


def example_plan(example, parts):
    require(type(example) is str and example.isascii() and not any(c in example for c in "\r\n\0#"),
            "INVALID_EXAMPLE")
    require(len(example) <= MAX_CALL, "LIMIT_EXCEEDED")
    try:
        expr = ast.parse(example.strip(), mode="eval").body
    except (SyntaxError, ValueError, OverflowError):
        raise Rejected("INVALID_EXAMPLE") from None
    allowed = {"api", parts[-1]}
    if len(parts) == 2 and parts[-1] == "__init__":
        allowed.add(parts[0])
    require(isinstance(expr, ast.Call) and isinstance(expr.func, ast.Name)
            and expr.func.id in allowed, "INVALID_EXAMPLE")
    values = expr.args + [kw.value for kw in expr.keywords]
    keys = [kw.arg for kw in expr.keywords]
    require(all(isinstance(v, ast.Name) and identifier(v.id) for v in values), "INVALID_EXAMPLE")
    require(len({v.id for v in values}) == len(values)
            and all(identifier(k) for k in keys) and len(set(keys)) == len(keys), "INVALID_EXAMPLE")
    return validate_plan({"positional": len(expr.args), "keywords": keys})


def descriptor(fn, owner):
    if owner is None:
        return "function"
    tags = decorators(fn)
    if "staticmethod" in tags:
        return "static"
    return "class" if "classmethod" in tags else "instance"


def project(symbol, fields, plan, fn, owner):
    """Only explicit destinations matter. Unknown keywords cannot be authorized by **kwargs."""
    positions = [n for n, kind, _ in fields if kind in ("pos", "both")]
    named = {n for n, kind, _ in fields if kind in ("kw", "both")}
    var = next((n for n, kind, _ in fields if kind == "args"), None)
    required = {n for n, kind, default in fields if default is None and kind not in ("args", "kwargs")}
    n = plan["positional"]
    supplied = set(positions[:n])
    keys = set(plan["keywords"])
    if (n > len(positions) and not var) or not keys <= named or keys & supplied:
        return None, set()
    supplied |= keys
    if not required <= supplied:
        return None, set()
    overflow = [var, n - len(positions)] if n > len(positions) else None
    shape = ["kairos-python-binding/1", symbol, descriptor(fn, owner), isinstance(fn, ast.AsyncFunctionDef),
             positions[:n], overflow, plan["keywords"]]
    return "py-call-v1-" + digest(shape), supplied


def inspect_call(data):
    require(type(data) is dict and set(data) <= {"text", "symbol", "example", "plan"}
            and {"symbol", "text"} <= set(data) and not ("plan" in data and "example" in data),
            "INVALID_REQUEST")
    symbol = data["symbol"]
    require(type(symbol) is str, "INVALID_SYMBOL")
    parts = symbol.split(".")
    require(len(parts) in (1, 2) and all(identifier(name) for name in parts), "INVALID_SYMBOL")
    plan = None
    if "example" in data:
        plan = example_plan(data["example"], parts)
    if "plan" in data:
        plan = validate_plan(data["plan"])
    fn, owner = locate(data["text"], parts)
    fields = declaration(fn, owner)
    result = {"ok": True, "signature": signature(fields), "projection": None, "flags": warning_flags(fn, owner)}
    supplied = set()
    if plan is not None:
        result["plan"] = plan
        result["projection"], supplied = project(symbol, fields, plan, fn, owner)
    omitted = sorted((name, ast.dump(default, include_attributes=False))
                     for name, _, default in fields if default is not None and name not in supplied)
    result["defaultsId"] = digest(["kairos-python-defaults/1", omitted])
    return result


def unique_object(items):
    result = dict(items)
    require(len(result) == len(items), "INVALID_REQUEST")
    return result


def handle(raw):
    try:
        require(len(raw) <= MAX_REQUEST, "LIMIT_EXCEEDED")
        with warnings.catch_warnings():
            warnings.simplefilter("ignore")
            data = json.loads(raw.decode("utf-8"), object_pairs_hook=unique_object)
            return inspect_call(data)
    except Rejected as error:
        return {"ok": False, "code": error.args[0]}
    except (RecursionError, MemoryError, OverflowError):
        return {"ok": False, "code": "LIMIT_EXCEEDED"}
    except (ValueError, TypeError):
        return {"ok": False, "code": "INVALID_REQUEST"}
    except Exception:
        # Never reflect parser or application text to the caller.
        return {"ok": False, "code": "INVALID_SOURCE"}


def main():
    stream = sys.stdin.buffer
    resident = sys.argv[1:] == ["--stdio"]
    while True:
        raw = stream.readline(MAX_REQUEST + 1) if resident else stream.read(MAX_REQUEST + 1)
        if resident and not raw:
            break
        if resident and len(raw) > MAX_REQUEST:
            # Drain through the delimiter without retaining an unbounded line.
            while raw and not raw.endswith(b"\n"):
                raw = stream.readline(65536)
            result = {"ok": False, "code": "LIMIT_EXCEEDED"}
        else:
            result = handle(raw)
        print(json.dumps(result, separators=(",", ":"), ensure_ascii=True), flush=True)
        if not resident:
            break


if __name__ == "__main__":
    main()

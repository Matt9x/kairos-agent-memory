"""Offline call oracle for Kairos M6–M7. Standard library only.

No foreign module is imported and no source fragment or submitted code is
executed. Only a clean function compiled from a fixed grammar receives three
sets of inert sentinels. The oracle measures Python argument binding, without
assuming anything about return values, side effects or runtime decorators.
"""
import ast
import inspect
import keyword
import types
import warnings
from functools import lru_cache

P = inspect.Parameter
MAX_CALL_CHARS = 2048
MAX_ARGUMENTS = 256


def _name(value):
    return type(value) is str and value.isascii() and value.isidentifier() and not keyword.iskeyword(value)


def _parse(task, code):
    """Return an order-preserving inert representation of a direct api(...) call."""
    if type(code) is not str or not code or len(code) > MAX_CALL_CHARS:
        return None, "invalid_length"
    code = code.strip(" \t\r\n")
    if not code.isascii() or any(c in code for c in "\n\r\0#"):
        return None, "invalid_syntax"
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("ignore")
            expr = ast.parse(code, mode="eval").body
    except (SyntaxError, ValueError, TypeError, OverflowError, RecursionError, MemoryError):
        return None, "invalid_syntax"
    if not isinstance(expr, ast.Call) or not isinstance(expr.func, ast.Name) or expr.func.id != "api":
        return None, "invalid_callee"
    keys = tuple(kw.arg for kw in expr.keywords)
    if any(key is None for key in keys) or len(set(keys)) != len(keys):
        return None, "invalid_keywords"
    values = expr.args + [kw.value for kw in expr.keywords]
    if not all(isinstance(arg, ast.Name) for arg in values):
        return None, "invalid_expression"
    if sorted(arg.id for arg in values) != sorted(task["variables"]):
        return None, "invalid_variables"
    return (tuple(arg.id for arg in expr.args), tuple((kw.arg, kw.value.id) for kw in expr.keywords)), None


def _decorator_name(node):
    while isinstance(node, ast.Call):
        node = node.func
    if isinstance(node, ast.Name):
        return node.id
    return node.attr if isinstance(node, ast.Attribute) else None


def _declaration(text, symbol):
    if type(symbol) is not str or not all(_name(p) for p in symbol.split(".")):
        raise ValueError("invalid_symbol")
    if type(text) is not str:
        raise ValueError("invalid_source")
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("ignore")
            scope = ast.parse(text.removeprefix("\ufeff")).body
    except (SyntaxError, ValueError, TypeError, OverflowError, RecursionError, MemoryError):
        raise ValueError("invalid_source") from None
    parts = symbol.split(".")
    for i, name in enumerate(parts):
        matched = [n for n in scope if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)) and n.name == name]
        if not matched:
            raise ValueError("missing_definition")
        if len(matched) != 1:
            raise ValueError("ambiguous_definition")
        fn = matched[0]
        if i < len(parts) - 1:
            if not isinstance(fn, ast.ClassDef):
                raise ValueError("unsupported_scope")
            scope = fn.body
    if not isinstance(fn, (ast.FunctionDef, ast.AsyncFunctionDef)):
        raise ValueError("not_callable")
    decorators = {_decorator_name(node) for node in fn.decorator_list}
    if "overload" in decorators:
        raise ValueError("ambiguous_definition")
    if "property" in decorators:
        raise ValueError("not_callable")
    args = fn.args
    if args.kwarg is not None:
        raise ValueError("ambiguous_kwargs")
    positionals = args.posonlyargs + args.args
    skip = int(len(parts) > 1 and "staticmethod" not in decorators)
    if skip and (not positionals or positionals[0].arg not in ("self", "cls")):
        raise ValueError("unsupported_receiver")
    fields = []
    for i, node in enumerate(positionals):
        if i < skip:
            continue
        kind = P.POSITIONAL_ONLY if i < len(args.posonlyargs) else P.POSITIONAL_OR_KEYWORD
        fields.append((node.arg, kind, i >= len(positionals) - len(args.defaults)))
    if args.vararg is not None:
        fields.append((args.vararg.arg, P.VAR_POSITIONAL, False))
    fields.extend((node.arg, P.KEYWORD_ONLY, default is not None)
                  for node, default in zip(args.kwonlyargs, args.kw_defaults))
    names = [f[0] for f in fields]
    if len(fields) > MAX_ARGUMENTS or len(names) != len(set(names)) or not all(_name(n) for n in names):
        raise ValueError("invalid_signature")
    return tuple(fields)


@lru_cache(maxsize=64)
def _stub(text, symbol):
    """Construct *only* synthetic argument identifiers from numeric positions."""
    fields = _declaration(text, symbol)
    mapping = {name: "p" + str(i) for i, (name, _, _) in enumerate(fields)}
    params, posonly, regular, kwonly, defaults, kw_defaults = [], [], [], [], [], []
    vararg = None
    fallback = {}
    for i, (name, kind, optional) in enumerate(fields):
        default = object() if optional else P.empty
        params.append(P(name, kind, default=default))
        clean = ast.arg(arg=mapping[name])
        if optional:
            fallback[mapping[name]] = default
        if kind == P.VAR_POSITIONAL:
            vararg = clean
        elif kind == P.KEYWORD_ONLY:
            kwonly.append(clean)
            kw_defaults.append(ast.Constant(value=None) if optional else None)
        else:
            (posonly if kind == P.POSITIONAL_ONLY else regular).append(clean)
            if optional:
                defaults.append(ast.Constant(value=None))
    # No nodes, names or literal defaults from the original source enter this AST.
    arguments = ast.arguments(posonlyargs=posonly, args=regular, vararg=vararg,
                              kwonlyargs=kwonly, kw_defaults=kw_defaults, kwarg=None, defaults=defaults)
    body = ast.Tuple(elts=[ast.Name(id=key, ctx=ast.Load()) for key in mapping.values()], ctx=ast.Load())
    clean_tree = ast.fix_missing_locations(ast.Expression(body=ast.Lambda(args=arguments, body=body)))
    try:
        code = compile(clean_tree, "<synthetic-binding-stub>", "eval", dont_inherit=True)
        [lambda_code] = [v for v in code.co_consts if isinstance(v, types.CodeType)]
        func = types.FunctionType(lambda_code, {"__builtins__": {}})
        func.__defaults__ = tuple(fallback[n.arg] for n in posonly + regular if n.arg in fallback)
        func.__kwdefaults__ = {n.arg: fallback[n.arg] for n in kwonly if n.arg in fallback}
        reference = inspect.Signature(params)
    except (TypeError, SyntaxError, ValueError):
        raise ValueError("invalid_signature") from None
    return func, reference, mapping


def _invoke(stub, submitted, probes):
    func, signature, mapping = stub
    positional, keywords = submitted
    args = tuple(probes[v] for v in positional)
    kwargs = {name: probes[v] for name, v in keywords}
    clean_kwargs = {mapping.get(name, "unexpected" + str(i)): value
                    for i, (name, value) in enumerate(kwargs.items())}
    try:
        runtime = func(*args, **clean_kwargs)
    except TypeError:
        runtime = None
    try:
        check = signature.bind(*args, **kwargs)
        check.apply_defaults()
        expected = tuple(check.arguments[name] for name in mapping)
    except TypeError:
        expected = None
    if runtime != expected:
        raise ValueError("oracle_disagreement")
    return runtime


def verify(task: dict, text: str, code: str, *, era="new") -> dict:
    """Reject malformed upstream/reference inputs via ValueError. Never echo a model answer."""
    if era not in ("old", "new") or type(task) is not dict:
        raise ValueError("invalid_task")
    names = task.get("variables")
    if not isinstance(names, (list, tuple)) or len(names) > MAX_ARGUMENTS or any(
        not _name(n) or n == "api" for n in names
    ) or len(names) != len(set(names)):
        raise ValueError("invalid_variables")
    symbol = task.get("symbol")
    if type(text) is not str or type(symbol) is not str:
        raise ValueError("invalid_source")
    stub = _stub(text, symbol)
    old, error = _parse(task, task.get("oldCall"))
    if error:
        raise ValueError("invalid_reference")
    target, error = _parse(task, task.get(era + "Call"))
    if error:
        raise ValueError("invalid_reference")
    submitted, error = _parse(task, code)
    probes = [
        {name: object() for name in names},
        {name: -17 * (i + 1) for i, name in enumerate(names)},
        {name: ("probe", i, bytes([i])) for i, name in enumerate(names)},
    ]
    expected = [_invoke(stub, target, trial) for trial in probes]
    if any(result is None for result in expected):
        raise ValueError("unbound_reference")
    if error:
        return {"passed": False, "reason": error, "checks": 0, "matchesOldSyntax": False}
    results = [_invoke(stub, submitted, trial) for trial in probes]
    passed = results == expected
    reason = "ok" if passed else "binding_rejected" if any(row is None for row in results) else "binding_mismatch"
    return {"passed": passed, "reason": reason, "checks": len(results), "matchesOldSyntax": submitted == old}

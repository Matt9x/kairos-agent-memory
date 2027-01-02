"""Fixed, in-memory behavioral checks for six public Python APIs."""


ALLOWED = {
    28: ["seq", "key", "value"],
    29: ["validator", "version", "format_checker"],
    35: ["patterns_spec", "ignore_patterns_spec", "separator"],
    37: ["paths", "path2", "exists"],
    39: ["node", "previsit", "postvisit"],
    45: ["nb", "from_version", "from_minor"],
}


def _check(condition, description):
    if not condition:
        raise AssertionError(description)


def _checked_case(probe):
    def run(invoke):
        try:
            return probe(invoke)
        except (AssertionError, ImportError):
            raise
        except Exception as error:
            raise AssertionError(f"{probe.__name__}: {type(error).__name__}") from error

    return run


@_checked_case
def _groups(invoke):
    from operator import itemgetter

    from lark.utils import classify

    cases = (
        ([("ops", "retry"), ("ui", "label"), ("ops", "quota")],
         {"ops": ["retry", "quota"], "ui": ["label"]}),
        ([("ux", "layout"), ("ux", "layout")], {"ux": ["layout", "layout"]}),
        ([("red", "one"), ("blue", "two"), ("green", "one")],
         {"red": ["one"], "blue": ["two"], "green": ["one"]}),
    )
    for rows, expected in cases:
        actual = invoke(classify, tickets=rows, team_for=itemgetter(0),
                        summary_for=itemgetter(1))
        _check(actual == expected, "group membership, projection or order")
    return len(cases)


@_checked_case
def _schemas(invoke):
    from jsonschema import Draft202012Validator, FormatChecker, validators
    from jsonschema.exceptions import SchemaError

    cases = (
        ("alpha", "AlphaValidator", "ipv4", "192.0.2.8", "300.0.0.1"),
        ("beta", "BetaValidator", "ipv6", "2001:db8::1", "2001:::e"),
        ("gamma", "GammaValidator", "uuid",
         "00000000-0000-4000-8000-000000000003", "abc"),
    )
    for label, class_name, fmt, good, bad in cases:
        uri = "urn:probe:format:" + label
        base = validators.create(
            meta_schema={
                "$id": uri,
                "type": "object",
                "properties": {"sample": {"type": "string", "format": fmt}},
            },
            validators=Draft202012Validator.VALIDATORS,
            format_checker=FormatChecker(formats=[]),
        )
        rules = FormatChecker(formats=[fmt])
        # extend(version=...) registers both the version and its meta-schema.
        # Restore just these two entries even when the invocation fails.
        registries = ((validators._VALIDATORS, label), (validators._META_SCHEMAS, uri))
        missing = object()
        previous = [(mapping, key, mapping.get(key, missing)) for mapping, key in registries]
        try:
            cls = invoke(validators.extend, base_cls=base, dialect=label,
                         format_rules=rules)
            _check(cls is not base and cls.__name__ == class_name, "derived class label")
            _check(cls.FORMAT_CHECKER is rules, "format checker selection")
            _check(cls.META_SCHEMA == base.META_SCHEMA and
                   cls.VALIDATORS == base.VALIDATORS and
                   cls.TYPE_CHECKER is base.TYPE_CHECKER, "inherited schema behavior")
            # check_schema uses the class checker by default. Passing it again
            # to an instance would hide a missing checker on the new class.
            cls.check_schema({"sample": good})
            try:
                cls.check_schema({"sample": bad})
            except SchemaError as error:
                _check(error.validator == "format" and error.validator_value == fmt,
                       "the designated format must reject the invalid sample")
            else:
                raise AssertionError("invalid format accepted")
        finally:
            for mapping, key, old in previous:
                if old is missing:
                    mapping.pop(key, None)
                else:
                    mapping[key] = old
    return len(cases)


@_checked_case
def _patterns(invoke):
    import logging

    # watchmedo calls basicConfig on import. Keep host logging unchanged.
    root = logging.getLogger()
    guard = logging.NullHandler()
    root.addHandler(guard)
    try:
        from watchdog.watchmedo import parse_patterns
    finally:
        root.removeHandler(guard)
        guard.close()

    cases = (
        ("*.py|*.pyi", "test_*|vendor/*", "|",
         (["*.py", "*.pyi"], ["test_*", "vendor/*"])),
        ("*.txt,*.csv", "", ",", (["*.txt", "*.csv"], [])),
        ("*.a;*.b::*.c", "scratch::*~", "::",
         (["*.a;*.b", "*.c"], ["scratch", "*~"])),
    )
    for keep, drop, separator, expected in cases:
        actual = invoke(parse_patterns, keep_globs=keep, drop_globs=drop, divider=separator)
        _check(actual == expected, "include and ignore pattern lists")
    return len(cases)


@_checked_case
def _destinations(invoke):
    from fsspec.utils import other_paths

    cases = (
        (["/a/pkg/one", "/a/pkg/sub/two"], "/b/", True,
         ["/b/pkg/one", "/b/pkg/sub/two"]),
        (["/a/pkg/one", "/a/pkg/sub/two"], "/b/", False,
         ["/b/one", "/b/sub/two"]),
        (["in/sets/red/x", "in/sets/blue/x"], "out", True,
         ["out/sets/red/x", "out/sets/blue/x"]),
        (["left/file", "right/file"], "copy", False,
         ["copy/left/file", "copy/right/file"]),
    )
    for paths, target, ready, expected in cases:
        actual = invoke(other_paths, source_files=paths, destination=target,
                        folder_ready=ready)
        _check(actual == expected, "copy destination hierarchy")
    return len(cases)


@_checked_case
def _walks(invoke):
    import ast

    from asttokens.util import visit_tree

    cases = (
        (ast.Name(id="leaf", ctx=ast.Load()), ["+leaf", "-leaf"]),
        (ast.Tuple(elts=[ast.Name(id="a", ctx=ast.Load()),
                         ast.Name(id="b", ctx=ast.Load())], ctx=ast.Load()),
         ["+Tuple", "+a", "-a", "+b", "-b", "-Tuple"]),
        (ast.Expression(body=ast.Call(func=ast.Name(id="run", ctx=ast.Load()),
                                      args=[ast.Constant(value=7)], keywords=[])),
         ["+Expression", "+Call", "+run", "-run", "+Constant", "-Constant",
          "-Call", "-Expression"]),
    )
    for tree, expected in cases:
        events = []
        stack = []

        def enter(node, parent):
            _check(parent is (stack[-1] if stack else None), "previsit parent")
            events.append("+" + getattr(node, "id", type(node).__name__))
            stack.append(node)
            return node, node

        def leave(node, parent, value):
            _check(stack and stack.pop() is node and value is node, "postvisit node")
            _check(parent is (stack[-1] if stack else None), "postvisit parent")
            events.append("-" + getattr(node, "id", type(node).__name__))

        invoke(visit_tree, tree_root=tree, on_enter=enter, on_leave=leave)
        _check(not stack and events == expected, "depth-first entry and exit order")
    return len(cases)


@_checked_case
def _notebooks(invoke):
    from nbformat import from_dict
    from nbformat.v3.convert import upgrade

    cases = (
        (2, 0, [{"cell_type": "code", "input": "x", "outputs": [{"png": b"QQ=="}]}],
         [{"cell_type": "code", "input": "x", "outputs": [{"png": "QQ=="}],
           "metadata": {}}], {"orig_nbformat": 2}),
        (2, 0, [{"cell_type": "markdown", "source": "note", "metadata": {"tag": "keep"}}],
         [{"cell_type": "markdown", "source": "note", "metadata": {"tag": "keep"}}],
         {"orig_nbformat": 2}),
        (3, 0, [], [], {}),
        # Synthetic nonzero minor exercises the v3 minor-handling branch.
        # This does not assert that v3.4 exists as a published format.
        (3, 4, [{"cell_type": "raw", "source": "line", "metadata": {}}],
         [{"cell_type": "raw", "source": "line", "metadata": {}}],
         {"orig_nbformat_minor": 4}),
    )
    for major, minor, before, after, extra in cases:
        doc = from_dict({"nbformat": major, "nbformat_minor": minor,
                         "metadata": {"name": "fixture"}, "worksheets": [{"cells": before}]})
        actual = invoke(upgrade, notebook_doc=doc, source_major=major, source_minor=minor)
        expected = {"nbformat": 3, "nbformat_minor": 0, "metadata": {"name": "fixture"},
                    "worksheets": [{"cells": after}], **extra}
        _check(actual == expected, "converted notebook content and version metadata")
    return len(cases)


CASES = {
    28: _groups,
    29: _schemas,
    35: _patterns,
    37: _destinations,
    39: _walks,
    45: _notebooks,
}

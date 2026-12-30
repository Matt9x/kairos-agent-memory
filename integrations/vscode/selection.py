"""Check a single VS Code selection. Only a boolean ever leaves this process."""
import ast
import json
import keyword
import re
import sys
import warnings

MAX_SOURCE = 2 * 1024 * 1024
MAX_WIRE = MAX_SOURCE * 6 + 65536
FIELDS = {"text", "symbol", "selected", "line", "startByte", "allowPlaceholder"}
DEFINITIONS = (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)
STRINGS = (ast.JoinedStr,) + ((ast.TemplateStr,) if hasattr(ast, "TemplateStr") else ())


def identifier(value):
    return (value.isascii() and value.isidentifier() and len(value) <= 128
            and not keyword.iskeyword(value) and value != "__debug__")


def simple_call(node, names):
    if not isinstance(node.func, ast.Name) or node.func.id not in names:
        return False
    keys = [kw.arg for kw in node.keywords]
    args = node.args + [kw.value for kw in node.keywords]
    return (len(args) <= 256 and all(k and identifier(k) for k in keys)
            and len(set(keys)) == len(keys)
            and all(isinstance(arg, ast.Name) and identifier(arg.id) for arg in args)
            and len({arg.id for arg in args}) == len(args))


def valid(data):
    if type(data) is not dict or set(data) != FIELDS:
        return False
    text, symbol, selected = data["text"], data["symbol"], data["selected"]
    line, col, allow = data["line"], data["startByte"], data["allowPlaceholder"]
    if not all(type(s) is str for s in (text, symbol, selected)):
        return False
    if (type(line) is not int or line < 1 or type(col) is not int or col < 0
            or type(allow) is not bool or len(selected) > 2048 or len(text.encode("utf-8")) > MAX_SOURCE):
        return False
    parts = symbol.split(".")
    if len(parts) not in (1, 2) or not all(identifier(s) for s in parts):
        return False
    names = {"api", parts[-1]}
    if len(parts) == 2 and parts[1] == "__init__":
        names.add(parts[0])
    placeholder = allow and selected == "..."
    if not placeholder and not re.fullmatch(r"[a-zA-Z_]\w*[ \t]*\([\w=, \t]*\)", selected, re.ASCII):
        return False

    # AST columns are UTF-8 byte offsets. Match the exact buffer slice as well
    # as the AST range so a second same-length call cannot stand in for it.
    end = col + len(selected)
    stack = [(ast.parse(text), False)]
    while stack:
        node, in_function = stack.pop()
        if isinstance(node, STRINGS):
            continue
        if isinstance(node, DEFINITIONS):
            # Declaration headers, decorators and defaults are not call sites.
            stack.extend((s, not isinstance(node, ast.ClassDef)) for s in node.body)
            continue
        if isinstance(node, ast.AnnAssign):
            if node.value is not None:
                stack.append((node.value, in_function))
            continue
        if (getattr(node, "lineno", None) == line and node.end_lineno == line
                and node.end_col_offset == end):
            if placeholder and in_function and isinstance(node, ast.Return):
                expr = node.value
                if (isinstance(expr, ast.Constant) and expr.value is Ellipsis and expr.col_offset == col
                        and re.fullmatch(r"return[ \t]+\.\.\.", ast.get_source_segment(text, node))):
                    return True
            if not placeholder and isinstance(node, ast.Call) and node.col_offset == col:
                return ast.get_source_segment(text, node) == selected and simple_call(node, names)
        stack.extend((child, in_function) for child in ast.iter_child_nodes(node))
    return False


def unique(pairs):
    data = dict(pairs)
    if len(pairs) != len(data):
        raise ValueError()
    return data


if __name__ == "__main__":
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("ignore")
            raw = sys.stdin.buffer.read(MAX_WIRE + 1)
            ok = (len(raw) <= MAX_WIRE and b"\n" not in raw.rstrip(b"\r\n")
                  and valid(json.loads(raw.decode("utf-8"), object_pairs_hook=unique)))
    except Exception:
        ok = False
    print('{"ok":true}' if ok else '{"ok":false}')

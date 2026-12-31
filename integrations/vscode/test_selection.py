"""Offline selection guards at the exact installed-interpreter boundary."""
import json
from pathlib import Path
import subprocess
import sys
import unittest

CHECK = [sys.executable, "-I", "-B", "-S", "-X", "utf8", str(Path(__file__).with_name("selection.py"))]


def payload(text, selected="api(x)", symbol="quota", allow=False):
    prefix = text[:text.index(selected)].replace("\r\n", "\n").replace("\r", "\n")
    return dict(text=text, symbol=symbol, selected=selected, line=prefix.count("\n") + 1,
                startByte=len(prefix.rsplit("\n", 1)[-1].encode()), allowPlaceholder=allow)


class SelectionTest(unittest.TestCase):
    def owner(self, text, choice):
        data = payload(text, choice, allow=choice == "...")
        p = subprocess.run(CHECK + ["--owner"], input=json.dumps(data).encode()+b"\n",
                           capture_output=True, timeout=10, check=True)
        self.assertEqual(p.stderr, b"")
        result = json.loads(p.stdout)
        self.assertEqual(set(result), {"ok", "owner"})
        self.assertTrue(result["ok"])
        if result["owner"] is not None:
            self.assertRegex(result["owner"], "^[a-f0-9]{64}$")
        return result["owner"]

    def test_owner_is_the_single_top_level_return_not_a_textual_guess(self):
        header = "# local\ndef run(api,x):\n    return "
        old = self.owner(header+"api(x)\n", "api(x)")
        self.assertIsNotNone(old)
        self.assertEqual(old, self.owner((header+"...\n").replace("\n", "\r\n"), "..."))
        self.assertNotEqual(old, self.owner(header.replace("run", "other")+"...\n", "..."))
        for source in [
            "def prior(): pass\nresult=api(x)",
            "def f(api,x):\n    return api(x) if x else None",
            "def f(api,x):\n    return api(x)\n    return x",
            "def f(api):\n    return api(x)",
            "def f(api,x=1):\n    return api(x)",
            "def f(\n api,x\n):\n    return api(x)",
            "def f(api,x):\n    return (lambda: api(x))()",
            "async def f(api,x):\n    return api(x)",
            "def f(api,x):\n    def inner(api,x):\n        return api(x)",
        ]:
            self.assertIsNone(self.owner(source,"api(x)"))

    def check(self, expected, data):
        raw = data if isinstance(data, bytes) else json.dumps(data, ensure_ascii=False).encode()
        proc = subprocess.run(CHECK, input=raw + b"\n", capture_output=True, timeout=10)
        self.assertEqual(proc.returncode, 0)
        self.assertEqual(proc.stderr, b"")
        self.assertEqual(proc.stdout.splitlines(), [b'{"ok":true}' if expected else b'{"ok":false}'])

    def test_utf8_columns_and_crlf(self):
        text = "# 昨天\r\ndef run(x):\r\n    名字 = '🌿'; return api(x)\r\n"
        data = payload(text)
        self.check(True, data)
        for delta in [-5, -1, 1]:
            self.check(False, {**data, "startByte": data["startByte"] + delta})
        self.check(False, {**data, "line": 2})
        self.check(True, payload("def run(x):\n\treturn quota(x, size=cap)\n", "quota(x, size=cap)"))

    def test_only_the_requested_function(self):
        for call, symbol in [("api()", "K.f"), ("f(x)", "K.f"), ("Widget(x)", "Widget.__init__"),
                             ("__init__(x)", "Widget.__init__"), ("quota (x)", "quota")]:
            self.check(True, payload(call, call, symbol))
        self.check(False, payload("Widget(x)", "Widget(x)", "Widget.load"))
        self.check(False, payload("other(x)", "other(x)"))

    def test_no_text_matching_shortcuts(self):
        for text in ["fakeapi(x)", "obj.api(x)", "def api(x): pass", "# api(x)", "'api(x)'",
                     'f"{api(x)}"', "def f(arg=api(x)): pass", "@api(x)\ndef f(): pass",
                     "def bad(:\n    api(x)\n", "v: api(x)"]:
            with self.subTest(text=text):
                self.check(False, payload(text))
        self.check(False, {**payload("api(x); api(y)"), "startByte": 8})
        self.check(False, {**payload("api(x)"), "selected": "api(y)"})
        self.check(False, payload("# api(x)\napi(x)"))
        self.check(True, {**payload("# api(x)\napi(x)"), "line": 2, "startByte": 0})

    def test_simple_distinct_names_only(self):
        for arg in ["*xs", "**kw", "x, x", "x, item=x", "a=x, a=y", "x.attr", "make(x)", "'private'",
                    "x[0]", "None", "7", "x or y", "x,\n y", "x, # comment\n y"]:
            call = "api(" + arg + ")"
            with self.subTest(arg=arg):
                self.check(False, payload(call, call))

    def test_ellipsis_must_be_a_direct_return_value(self):
        data = payload("async def f():\r\n    return ...\r\n", "...", allow=True)
        self.check(True, data)
        self.check(True, payload("def f(): return ...  # placeholder\n", "...", allow=True))
        for flag in [False, None, 1, "true"]:
            self.check(False, {**data, "allowPlaceholder": flag})
        for body in ["...", "pass  # return ...", "return '...'", "return (...)", "return a[...]",
                     "return ...,", "return ... if x else y", "return other(...)"]:
            with self.subTest(body=body):
                self.check(False, payload("def f():\n    " + body + "\n", "...", allow=True))
        self.check(False, payload("return ...", "...", allow=True))

    def test_malformed_and_oversized_input_has_no_diagnostics(self):
        for raw in [b"\xff", b'{"private":', b'{"private":1,"private":2}', b'{"x":1}\n{"x":2}']:
            self.check(False, raw)
        valid = payload("api(x)")
        for change in [dict(line=True), dict(startByte=False), dict(line=0), dict(startByte=-1),
                       dict(symbol="a.b.c"), dict(selected=42), dict(other="private")]:
            self.check(False, {**valid, **change})
        self.check(False, payload("#" + "中" * 700000 + "\napi(x)"))
        too_long = "api(x" + " " * 2043 + ")"
        self.check(False, payload(too_long, too_long))
        exact = "api(x" + " " * 2042 + ")"
        self.check(True, payload(exact, exact))

    def test_no_user_code_or_imports_run(self):
        self.check(True, payload("import foreign_missing\nraise Exception('private')\napi(x)\n"))


if __name__ == "__main__":
    unittest.main()

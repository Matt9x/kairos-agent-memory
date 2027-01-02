"""Public protocol tests for the isolated Python helper, with optional pinned corpus checks."""
import hashlib
import json
from collections import Counter
from pathlib import Path
import subprocess
import sys
import unittest

ROOT = Path(__file__).resolve().parents[2]
EXEC = [sys.executable, "-I", "-B", "-S", str(ROOT / "host-assets" / "inspect_call.py")]
LIMIT = 8 * 1024 * 1024
CACHE = None


def encode(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode()


def inspect(*requests, resident=False):
    raw = b"\n".join(r if isinstance(r, bytes) else encode(r) for r in requests)
    cmd = list(EXEC)
    if resident or len(requests) > 1:
        raw += b"\n"
        cmd += ["--stdio"]
    result = subprocess.run(cmd, input=raw, capture_output=True, timeout=20)
    if result.returncode or result.stderr:
        raise AssertionError("unexpected process status or diagnostics")
    lines = result.stdout.splitlines()
    if len(lines) != len(requests):
        raise AssertionError("exactly one reply required per request")
    return [json.loads(line) for line in lines]


def request(text="def load(a, b=2): pass", symbol="load", **kwargs):
    return dict(text=text, symbol=symbol, **kwargs)


def old_and_new(before, after, example, symbol="load"):
    left, = inspect(request(before, symbol, example=example))
    if not left.get("projection"):
        raise AssertionError("expected bound old example")
    right, = inspect(request(after, symbol, plan=left["plan"]))
    return left, right


class EvidenceTests(unittest.TestCase):
    def test_no_execution_or_payload_disclosure(self):
        text = '''import nonexistent_module
@wrap(runtime("private-decorator"))
def load(
    item: annotation("private-type"),
    /, count=explode("private-default"), *,
    color="private-literal",
):
    raise RuntimeError("private-body")
'''
        r = request(text, example="load(local_value, color=selected)")
        single, = inspect(r)
        batch, = inspect(r, resident=True)
        self.assertEqual(single, batch)
        self.assertEqual(set(single), {"ok", "signature", "flags", "defaultsId", "plan", "projection"})
        self.assertTrue(single["ok"])
        self.assertEqual(single["signature"], "api(item, /, count=..., *, color=...)")
        self.assertEqual(single["plan"], {"positional": 1, "keywords": ["color"]})
        self.assertEqual(single["flags"], ["decorated"])
        self.assertRegex(single["projection"], r"^py-call-v1-[0-9a-f]{64}$")
        self.assertRegex(single["defaultsId"], r"^[0-9a-f]{64}$")
        self.assertNotRegex(json.dumps(single), "private-|selected|local_value|nonexistent|wrap|explode")

    def test_default_fingerprints_are_independent_of_binding(self):
        old = "def load(a, b=2, *, c=3): return a"
        proposed = [
            "def load(a, b=2, *, c=3): raise Exception()",
            "def load(a, b=5, *, c=3): pass",
            "def load(a, b=2, *, c=4): pass",
            "def load(a, b=2, *, c=3, d=None): pass",
        ]
        first, body, omitted, explicit, additional = inspect(
            *[request(s, example="api(v, c=other)") for s in [old, *proposed]])
        for item in [body, omitted, explicit, additional]:
            self.assertEqual(first["projection"], item["projection"])
        self.assertEqual(first["defaultsId"], body["defaultsId"])
        self.assertEqual(first["defaultsId"], explicit["defaultsId"])
        self.assertNotEqual(first["defaultsId"], omitted["defaultsId"])
        self.assertNotEqual(first["defaultsId"], additional["defaultsId"])

    def test_changed_signature_replies_only_with_fresh_shape(self):
        previous = "def load(a, separated=False): return 1"
        revised = "def load(a, *, dense=False): return 2"
        left, right = old_and_new(previous, revised, "api(input_value, separated=setting)")
        self.assertEqual(left["plan"], right["plan"])
        self.assertIsNone(right["projection"])
        self.assertEqual(right["signature"], "api(a, *, dense=...)")
        self.assertNotRegex(json.dumps(right), "input_value|setting|return")
        for code in ["def load(a, *, mode, separated=False): pass", "def load(separated, b=1): pass",
                     "def load(a, separated, /): pass", "def load(a, **options): pass"]:
            fresh, = inspect(request(code, plan=left["plan"]))
            self.assertTrue(fresh["ok"])
            self.assertIsNone(fresh["projection"])

    def test_bound_methods_receivers_and_variadics(self):
        cases = [
            ("class K:\n    def __init__(self, x): pass", "K.__init__", "K(data)", "api(x)"),
            ("class K:\n    @staticmethod\n    def load(x): pass", "K.load", "api(data)", "api(x)"),
            ("class K:\n    @classmethod\n    def load(cls, /, x): pass", "K.load", "load(data)", "api(x)"),
            ("class K:\n    def load(self, /, x, *xs, n, **kw): pass", "K.load", "api(a,b,d,n=c)",
             "api(x, *xs, n, **kw)"),
            ("def load(): return 0", "load", "api()", "api()"),
        ]
        for case, out in zip(cases, inspect(*[request(src, name, example=ex) for src, name, ex, _ in cases])):
            self.assertTrue(out["projection"])
            self.assertEqual(out["signature"], case[-1])
        a, b = old_and_new("def load(a, *items): pass", "def load(a, b, *items): pass", "api(x, y)")
        self.assertNotEqual(a["projection"], b["projection"])

    def test_binding_changes_for_async_and_descriptor_changes(self):
        original = "class K:\n    def load(self, x): pass"
        variants = [
            "class K:\n    async def load(self, x): pass",
            "class K:\n    @classmethod\n    def load(cls, x): pass",
            "class K:\n    @staticmethod\n    def load(x): pass",
        ]
        views = inspect(*[request(t, "K.load", example="api(v)") for t in [original, *variants]])
        self.assertEqual(len({r["projection"] for r in views}), 4)
        self.assertIn("async", views[1]["flags"])

    def test_keyword_order_and_local_variable_renaming(self):
        a, b, c = inspect(request(example="load(b=width, a=data)"),
                          request(example="api(a=x, b=y)"),
                          request(plan={"positional": 0, "keywords": ["b", "a"]}))
        self.assertEqual(a, b)
        self.assertEqual(b, c)
        self.assertEqual(c["plan"]["keywords"], ["a", "b"])
        left, right = old_and_new("def load(a,b=2): pass", "def load(b,a): pass", "api(x,y)")
        self.assertNotEqual(left["projection"], right["projection"])

    def test_warning_direct_guarded_and_nested(self):
        signal = "warnings.warn('private message', category=DeprecationWarning)"
        body = [
            f"def load(x): {signal}",
            f"def load(x):\n    if x: {signal}",
            f"def load(x):\n    def other(): {signal}",
            "@deprecated('old')\ndef load(x): pass",
            "def load(x): warnings.warn('ignore', UserWarning)",
        ]
        views = inspect(*[request(s) for s in body])
        self.assertEqual([r["flags"] for r in views], [
            ["deprecated"], ["deprecation-guarded"], [], ["decorated", "deprecated"], []])
        for item in views:
            self.assertIsNone(item["projection"])
            self.assertNotIn("plan", item)
            self.assertNotIn("private", json.dumps(item))

    def test_malformed_examples_are_rejected_before_disclosure(self):
        examples = ["wrong(v)", "api(x, x)", "api(a=v, a=w)", "api(*v)", "api(**kw)",
                    "api(x=1)", "api(x())", "api(x.attr)", "api(xx)\n", "api(a) # note",
                    "api((lambda: f())())", "x.api(v)", "api(x[0])", "api(v); other()", 3, None]
        for value in inspect(*[request(example=ex) for ex in examples]):
            self.assertEqual(value, {"ok": False, "code": "INVALID_EXAMPLE"})

    def test_malformed_plans_cannot_lose_or_forge_parameters(self):
        plans = [None, [], {}, {"positional": True, "keywords": []}, {"positional": -1, "keywords": []},
                 {"positional": 1, "keywords": ["a", "a"]}, {"positional": 1, "keywords": ["if"]},
                 {"positional": 0, "keywords": [], "value": "private"}, {"positional": 0, "keywords": [{}]}]
        for value in inspect(*[request(plan=p) for p in plans]):
            self.assertEqual(value, {"ok": False, "code": "INVALID_PLAN"})

    def test_current_scope_captures_and_header_expressions_replace_names(self):
        prefix = "def load(x): return x\n"
        changes = [
            "match 42:\n    case load: pass",
            "match [1]:\n    case [*load]: pass",
            "match {}:\n    case {**load}: pass",
            "try: raise ValueError()\nexcept ValueError as load: pass",
            "def configure(y=(load := 42)): pass",
            "handler = lambda v=(load := 42): v",
            "class Derived((load := object)): pass",
            "@(load := identity)\ndef another(): pass",
            "values = [v for v in [1] if (load := v)]",
        ]
        cases = [request(prefix + change, example="api(data)") for change in changes]
        cases.append(request("class K:\n    def load(self, x): pass\n    match 1:\n        case load: pass",
                             "K.load", example="api(data)"))
        for result in inspect(*cases):
            self.assertEqual(result, {"ok": False, "code": "AMBIGUOUS_SYMBOL"})

    def test_unrelated_local_bindings_leave_the_declaration_unambiguous(self):
        text = """def load(x): return x
def nested(load):
    match 42:
        case load: pass
class Other:
    load = 5
f = lambda load: load
values = [load for load in range(2) if load]
"""
        result, = inspect(request(text, example="api(data)"))
        self.assertTrue(result["projection"])

    def test_invalid_ambiguous_and_unsupported_definitions(self):
        cases = [
            (request("def load(x): pass\ndef load(x): pass"), "AMBIGUOUS_SYMBOL"),
            (request("def load(x): pass\nif ready:\n    def load(x): pass"), "AMBIGUOUS_SYMBOL"),
            (request("def load(x): pass\nload = other"), "AMBIGUOUS_SYMBOL"),
            (request("missing = True"), "SYMBOL_NOT_FOUND"),
            (request("def load(x): pass", "x.load"), "SYMBOL_NOT_FOUND"),
            (request("def load(x): pass", "a.b.c"), "INVALID_SYMBOL"),
            (request("@overload\ndef load(x): ..."), "UNSUPPORTED_SYMBOL"),
            (request("class K:\n    @property\n    def load(self): pass", "K.load"), "UNSUPPORTED_SYMBOL"),
            (request("class K:\n    def load(data): pass", "K.load"), "UNSUPPORTED_SYMBOL"),
            (request("def load(a,a): pass"), "INVALID_SOURCE"),
            (request("def load(private:"), "INVALID_SOURCE"),
        ]
        for (case, code), value in zip(cases, inspect(*[c for c, _ in cases])):
            self.assertEqual(value, {"ok": False, "code": code})

    def test_no_state_carryover_or_raw_failures(self):
        bad = [b'{"private":', b'{"text":"", "text":"private","symbol":"load"}', b'\xff',
               request(example="api(x)", plan={})]
        inputs = [request(), *bad, request("def load(b): pass"), request("x = 1")]
        values = inspect(*inputs)
        self.assertEqual(values[0]["signature"], "api(a, b=...)")
        self.assertEqual(values[-2]["signature"], "api(b)")
        self.assertEqual(values[-1], {"ok": False, "code": "SYMBOL_NOT_FOUND"})
        for value in values[1:-2]:
            self.assertEqual(value, {"ok": False, "code": "INVALID_REQUEST"})

    def test_size_limits_and_oversized_line_recovery(self):
        bad = [b"x" * (LIMIT + 80), request("x" * (2 * 1024 * 1024 + 1)),
               request(example="a" * 2049), request(plan={"keywords": [], "positional": 257}),
               request(plan={"keywords": ["x" * 120 + str(i) for i in range(250)], "positional": 0})]
        *rejected, valid = inspect(*bad, request())
        self.assertTrue(valid["ok"])
        for value in rejected:
            self.assertEqual(value, {"ok": False, "code": "LIMIT_EXCEEDED"})


def pinned(cache, entry):
    for name, sha in [("licensePath", "licenseSha256"), ("path", "sha256")]:
        target = (cache / entry["sha"] / entry[name]).resolve()
        if not target.is_relative_to(cache):
            raise ValueError("cache boundary")
        raw = target.read_bytes()
        if hashlib.sha256(raw).hexdigest() != entry[sha]:
            raise ValueError("cache digest")
    return raw.decode("utf-8-sig")


def corpus(cache):
    """Recheck every pinned release with the real executable and a saved shape."""
    raw = (ROOT / "research/utility/data/tasks.json").read_bytes()
    if hashlib.sha256(raw).hexdigest() != "769a74ae75f30214674cff8dd4c0f5f6ce65fc1109c2dbb9e2c528f11ae00d46":
        raise ValueError("corpus changed")
    tasks = json.loads(raw)
    counts = Counter()
    for offset in range(0, len(tasks), 8):
        batch = tasks[offset:offset+8]
        previous = inspect(*[request(pinned(cache, t["old"]), t["symbol"], example=t["oldCall"]) for t in batch])
        queries = []
        for t, prior in zip(batch, previous):
            if not prior["ok"] or not prior["projection"]:
                raise ValueError("missing original: " + t["id"])
            new = pinned(cache, t["new"])
            queries.append(request(new, t["symbol"], plan=prior["plan"]))
            queries.append(request(new, t["symbol"], example=t["newCall"]))
        current = inspect(*queries)
        for t, prior, recheck, proposed in zip(batch, previous, current[::2], current[1::2]):
            if not recheck["ok"] or not proposed["ok"] or not proposed["projection"]:
                raise ValueError("missing current: " + t["id"])
            if recheck["signature"] != proposed["signature"] or prior["plan"] != recheck["plan"]:
                raise ValueError("shape contract: " + t["id"])
            same = prior["projection"] == recheck["projection"]
            if t["oldCall"] != t["newCall"]:
                if same:
                    raise ValueError("missed migration: " + t["id"])
                counts["migrationsBlocked"] += 1
            elif not same:
                if t["id"] != "c05-stable":
                    raise ValueError("unexpected recheck: " + t["id"])
                counts["conservativeRechecks"] += 1
            else:
                counts["reused"] += 1
    if counts != {"migrationsBlocked": 23, "conservativeRechecks": 1, "reused": 63}:
        raise ValueError("unexpected roster")
    print(json.dumps(dict(counts), sort_keys=True))


if __name__ == "__main__":
    if "--cache" in sys.argv:
        index = sys.argv.index("--cache")
        CACHE = Path(sys.argv[index + 1]).resolve()
        del sys.argv[index:index + 2]
    result = unittest.main(exit=False)
    if not result.result.wasSuccessful():
        raise SystemExit(1)
    if CACHE is not None:
        corpus(CACHE)

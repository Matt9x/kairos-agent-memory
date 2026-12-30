"""Offline, in-memory tamper tests. No workspace, corpus or model required."""
import ast
import importlib.util
import io
import unittest
from pathlib import Path
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("recheck", Path(__file__).with_name("recheck.py"))
r = importlib.util.module_from_spec(spec)
spec.loader.exec_module(r)

CASE = "k0000000000"
CALL = "api(x, y, limit=cap)"
CONTRACT = dict(prefix="# kairos: k0000000000\ndef adapt(api, x, y, cap):\n    return ", suffix="\n",
                variables=["x", "y", "cap"], sourceSha256="a" * 64,
                params=[["a", "pos", True], ["b", "both", True], ["items", "args", False], ["limit", "kw", False]],
                expected={"a": "x", "b": "y", "limit": "cap"})


class Input:
    def __init__(self, *values):
        self.data = b"".join(map(r.canonical, values))

    def open(self, mode):
        return io.BytesIO(self.data)

    def read_bytes(self):
        return self.data


def fixture(call=CALL, *, applied=True, passed=True, prefix=CONTRACT["prefix"], suffix=CONTRACT["suffix"]):
    adapter = prefix + call + suffix
    sha = r.digest(adapter.encode())
    return (dict(id=CASE, pair=0, fileDigest=sha, passed=passed, applied=applied),
            dict(id=CASE, pair=0, adapter=adapter, sha256=sha))


def score(row, submission):
    return r.verify({CASE: CONTRACT}, r.records(Input(row)), r.records(Input(submission)))


class Recheck(unittest.TestCase):
    def test_contract_retains_no_values_annotations_or_body(self):
        fn = ast.parse("def run(self, a: Hidden, /, b=private(), *v, cap, size='private'):\n"
                       "    raise RuntimeError('private')").body[0]
        self.assertEqual(r.parameters(fn, "Worker.run"),
                         [["a", "pos", True], ["b", "both", False], ["v", "args", False],
                          ["cap", "kw", True], ["size", "kw", False]])
        static = ast.parse("@staticmethod\ndef run(a): ...").body[0]
        self.assertEqual(r.parameters(static, "Worker.run"), [["a", "both", True]])

    def test_tampered_contract(self):
        document = dict(schema=r.SCHEMA, cases={CASE: CONTRACT})
        with patch.object(r, "CONTRACT_SHA256", r.digest(r.canonical(document))):
            self.assertEqual(r.read_contracts(Input(document)), {CASE: CONTRACT})
            for change in (dict(sourceSha256="b" * 64), dict(expected={"a": "y"}), dict(params=[])):
                modified = dict(document, cases={CASE: {**CONTRACT, **change}})
                with self.assertRaisesRegex(r.Invalid, "contract_mismatch"):
                    r.read_contracts(Input(modified))

    def test_keyword_reordering_and_placeholder(self):
        good, answer = fixture("api(x, limit = cap, b=y,)")
        blank, no_answer = fixture("...", applied=False, passed=False)
        blank["pair"] = no_answer["pair"] = 1
        result = r.verify({CASE: CONTRACT}, r.records(Input(good, blank)), r.records(Input(no_answer, answer)))
        self.assertEqual(result, dict(ok=True, rows=2, pairs=2, contracts=1, applied=1, passed=1))

    def test_bound_but_wrong_and_unbound(self):
        for code in ["api(y,x,limit=cap)", "api(x,y,cap)", "api(a=x,b=y,limit=cap)",
                     "api(x,y,b=cap)", "api(x,y,items=cap)", "api(x,y,unknown=cap)"]:
            with self.subTest(code=code):
                self.assertEqual(score(*fixture(code, passed=False))["passed"], 0)
                with self.assertRaisesRegex(r.Invalid, "passed_mismatch"):
                    score(*fixture(code))

    def test_required_optional_and_variadic_order(self):
        params = CONTRACT["params"]
        self.assertEqual(r.destinations("api(x,y)", ["x", "y"], params), {"a": "x", "b": "y"})
        self.assertIsNone(r.destinations("api(x)", ["x"], params))
        self.assertIsNone(r.destinations("api(x,y)", ["x", "y"], params + [["cap", "kw", True]]))
        self.assertIsNone(r.destinations("api(x,y,z)", ["x", "y", "z"], params[:2]))
        expected = {"a": "x", "b": "y", "items[0]": "z", "items[1]": "w"}
        for call, correct in [("api(x,y,z,w)", True), ("api(x,y,w,z)", False)]:
            self.assertIs(r.destinations(call, list("xyzw"), params) == expected, correct)

    def test_bad_arguments_rejected_even_if_claimed_failure(self):
        for code in ["api(x,y,x)", "api(x,y)", "api(x,y,z)", "api(x,b=y,b=cap)", "api(x,b=y,cap)",
                     "api(x,y,limit=cap())", "api(*x,y,cap)", "api(x,,y,cap)", "other(x,y,cap)",
                     " " + CALL, CALL + " # note", CALL + "\n    raise Exception()", "api(x,y,limit=cap or cap)"]:
            with self.subTest(code=code), self.assertRaises(r.Invalid):
                score(*fixture(code, passed=False))

    def test_rehashed_edits_outside_hole(self):
        for change in [dict(prefix="\n" + CONTRACT["prefix"]), dict(suffix="\r\n"), dict(suffix="")]:
            with self.subTest(change=change), self.assertRaises(r.Invalid):
                score(*fixture(**change))

    def test_both_digest_fields_checked_against_actual_bytes(self):
        row, submission = fixture()
        for key, obj in [("fileDigest", row), ("sha256", submission), ("adapter", submission)]:
            with patch.dict(obj, {key: obj[key] + " "}), self.assertRaisesRegex(r.Invalid, "adapter_digest"):
                score(row, submission)

    def test_claims_are_exact_booleans(self):
        for field in ["applied", "passed"]:
            for value in (0, 1, None, False, "true"):
                with self.assertRaisesRegex(r.Invalid, field + "_mismatch"):
                    score(*fixture(**{field: value}))
        with self.assertRaisesRegex(r.Invalid, "applied_mismatch"):
            score(*fixture("...", passed=False))

    def test_duplicate_missing_and_invalid_pairs(self):
        row, sub = fixture()
        for args in [(), (row, row), (sub, sub), (dict(row, pair=True),), (dict(row, pair=-1),)]:
            with self.assertRaises(r.Invalid):
                r.records(Input(*args))
        with self.assertRaisesRegex(r.Invalid, "roster_mismatch"):
            score(row, dict(sub, pair=1))
        with self.assertRaisesRegex(r.Invalid, "unknown_case"):
            score(dict(row, id="unknown"), dict(sub, id="unknown"))

    def test_noncanonical_json_values(self):
        for raw in [b'{"pair":0,"pair":1}', b'{"pair":NaN}', b'{"extras":{"a":1,"a":2}}']:
            with self.assertRaises(r.Invalid):
                r.decode(raw)


if __name__ == "__main__":
    unittest.main()

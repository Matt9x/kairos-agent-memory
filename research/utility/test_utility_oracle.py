"""Standard-library regression tests for the binding oracle.

Run this file directly for synthetic checks. Append --cache DIR for an
optional read-only check of the final 87-task corpus and pinned files.
These directories are never needed for the unit suite.
"""
import hashlib
import ast
import itertools
import json
from pathlib import Path
import random
import string
import sys
import unittest

if __package__:
    from .utility_oracle import verify
else:
    from utility_oracle import verify

ROOT = None

TASK = {
    "symbol": "transform",
    "variables": ["left", "right"],
    "oldCall": "api(left, old_option=right)",
    "newCall": "api(left, flag=right)",
}
OLD = "def transform(x, old_option=False, spare=None): pass"
NEW = "def transform(x, flag=False, spare=None): pass"


class OracleTests(unittest.TestCase):
    def test_equivalent_bindings_and_old_syntax(self):
        for code in ("api(left, right)", "api(x=left, flag=right)", "api(flag=right, x=left)"):
            self.assertEqual(verify(TASK, NEW, code), {
                "passed": True, "reason": "ok", "checks": 3, "matchesOldSyntax": False,
            })
        old = verify(TASK, OLD, " api((left), old_option = right, ) ", era="old")
        self.assertEqual(old, {"passed": True, "checks": 3, "matchesOldSyntax": True, "reason": "ok"})
        self.assertEqual(verify(TASK, NEW, TASK["oldCall"]), {
            "passed": False, "checks": 3, "reason": "binding_rejected", "matchesOldSyntax": True,
        })

    def test_permutation_or_changed_defaults_fail_even_when_arity_matches(self):
        for code in ["api(right, left)", "api(left, spare=right)"]:
            result = verify(TASK, NEW, code)
            self.assertFalse(result["passed"])
            self.assertEqual(result["reason"], "binding_mismatch")
            self.assertEqual(result["checks"], 3)
        self.assertEqual(verify(TASK, NEW, "api(left, x=right)")["reason"], "binding_rejected")

    def test_receiver_class_and_static_method(self):
        method = dict(TASK, symbol="Unit.transform")
        for method_text in [
            "class Unit:\n    def transform(self, x, flag): pass",
            "class Unit:\n    @classmethod\n    def transform(cls, x, flag): pass",
            "class Unit:\n    @staticmethod\n    def transform(x, flag): pass",
            "class Unit:\n    async def transform(self, x, flag): pass",
        ]:
            self.assertTrue(verify(method, method_text, "api(left, right)")["passed"])
        self.assertTrue(verify(TASK, "def transform(cls, flag): pass", TASK["newCall"])["passed"])

    def test_positional_only_and_keyword_only(self):
        params = "def transform(x, /, *, flag, spare=3): pass"
        self.assertTrue(verify(TASK, params, "api(left, flag=right)")["passed"])
        for code in ["api(x=left, flag=right)", "api(left, right)"]:
            self.assertEqual(verify(TASK, params, code)["reason"], "binding_rejected")
        optional = "def transform(x, /, alt=1, *, spare=2, flag): pass"
        self.assertTrue(verify(TASK, optional, TASK["newCall"])["passed"])

    def test_star_tail_preserves_order_and_missing_optional_defaults(self):
        task = dict(TASK, newCall="api(left, right)")
        sig = "def transform(x, *values, option=None): pass"
        self.assertTrue(verify(task, sig, task["newCall"])["passed"])
        self.assertEqual(verify(task, sig, "api(right, left)")["reason"], "binding_mismatch")
        self.assertEqual(verify(task, sig, "api(left, option=right)")["reason"], "binding_mismatch")
        empty = dict(TASK, variables=[], oldCall="api()", newCall="api()")
        self.assertTrue(verify(empty, "def transform(*values, flag=True): pass", "api()")["passed"])

    def test_model_text_never_runs_or_echoes(self):
        cases = [
            "api(left, left)", "api(left)", "api(also, right)", "api(left, flag=right, flag=right)",
            "api(left, flag=marker_secret)", "module.api(left, right)", "other(left,right)",
            "api(left, **right)", "api(*left, right)", "api(left + right)", "api(left, (right,))",
            "api(left, right())", "api(left, right.foo)", "api(left, flag=(a := right))",
            "api(left, flag=right) # marker_secret", "api(left, flag=right); print('marker_secret')",
            "api(left,\nflag=right)", "api(left, flag=right)\x00", "api(‘left’, right)",
            "api(left, 1234)", "api(left, False)", "api(left, flag=[v for v in right])",
            "api(left, flag=(lambda: right)())", "api(left, flag=1/0)", "api(" + "(" * 1200,
            "api(left, flag=right)" + " " * 3000, None, True, 42, b"api(left, flag=right)",
            {"code": "api(left, flag=right)"}, ["marker_secret"], "",
        ]
        for code in cases:
            with self.subTest(case=type(code).__name__):
                result = verify(TASK, NEW, code)
                self.assertFalse(result["passed"])
                self.assertEqual(result["checks"], 0)
                self.assertTrue(result["reason"].startswith("invalid_"))
                self.assertNotIn("marker_secret", json.dumps(result))

    def test_defaults_annotations_decorators_and_module_are_inert(self):
        text = """
raise RuntimeError('not executed')
@undefined_decorator(1 / 0)
def transform(x: unknown() = 1 / 0, flag: unknown[2] = explode(), *, spare=boom()):
    raise RuntimeError('not executed')
"""
        self.assertTrue(verify(TASK, text, TASK["newCall"])["passed"])

    def test_ambiguous_or_missing_inputs_are_not_scored_as_agent_errors(self):
        for source, reason in [
            ("def transform(x, **rest): pass", "ambiguous_kwargs"),
            ("def elsewhere(): pass", "missing_definition"),
            ("class transform: pass", "not_callable"),
            ("@typing.overload\ndef transform(x,flag): ...", "ambiguous_definition"),
            (NEW + "\n" + NEW, "ambiguous_definition"),
            ("def transform(x, flag, extra): pass", "unbound_reference"),
            ("def transform(marker_secret", "invalid_source"),
        ]:
            with self.subTest(reason=reason):
                with self.assertRaisesRegex(ValueError, "^" + reason + "$"):
                    verify(TASK, source, "marker_secret")

    def test_bad_reference_does_not_turn_invalid_samples_into_negative_results(self):
        for task, reason in [
            (dict(TASK, variables=["x", "x"]), "invalid_variables"),
            (dict(TASK, newCall="api(x, y)"), "invalid_reference"),
            (dict(TASK, oldCall="secret_source()"), "invalid_reference"),
            (dict(TASK, symbol="../transform"), "invalid_symbol"),
        ]:
            with self.assertRaisesRegex(ValueError, "^" + reason + "$"):
                verify(task, NEW, "arbitrary output")
        with self.assertRaisesRegex(ValueError, "^invalid_task$"):
            verify(TASK, NEW, TASK["newCall"], era="future")

    def test_shape_fuzz_fails_closed(self):
        random_source = random.Random(13297)
        for _ in range(200):
            sample = "X" + "".join(random_source.choices(string.printable, k=random_source.randint(0, 512)))
            self.assertFalse(verify(TASK, NEW, sample)["passed"])


def from_cache(directory, version):
    for field, h in (("licensePath", "licenseSha256"), ("path", "sha256")):
        path = directory / version["sha"] / version[field]
        if not path.resolve().is_relative_to(directory.resolve()):
            raise ValueError("input_path")
        raw = path.read_bytes()
        if hashlib.sha256(raw).hexdigest() != version[h]:
            raise ValueError("input_hash")
    return raw.decode("utf-8-sig")

def mutate_calls(task, era, text):
    """Independently perturb the call on its intended release using inert identifiers."""
    expr = ast.parse(task[era + "Call"], mode="eval").body
    args = [(None, v.id) for v in expr.args]
    named = [(kw.arg, kw.value.id) for kw in expr.keywords]
    original = args + named
    counts = dict(equivalent=0, swap=0, unknown_kw=0, missing=0)

    def check(items, label):
        trial = "api(" + ", ".join(v if key is None else key + "=" + v for key, v in items) + ")"
        outcome = verify(task, text, trial, era=era)
        expected = {"equivalent": "ok", "swap": "binding_mismatch",
                    "unknown_kw": "binding_rejected", "missing": "invalid_variables"}[label]
        if outcome["reason"] != expected:
            raise ValueError("mutation_mismatch")
        counts[label] += 1

    for order in itertools.islice(itertools.permutations(named), 24):
        check(args + list(order), "equivalent")
    for left, right in itertools.combinations(task["variables"], 2):
        changes = {left: right, right: left}
        check([(key, changes.get(variable, variable)) for key, variable in original], "swap")
    check(original[:-1] + [("nonexistingkey", original[-1][1])], "unknown_kw")
    check(original[:-1], "missing")
    return counts


def audit_sources(root):
    from collections import Counter
    rows = json.loads((Path(__file__).parent / "data" / "tasks.json").read_bytes())
    counts = Counter()
    for task in rows:
        old = from_cache(root, task["old"])
        new = from_cache(root, task["new"])
        valid = verify(task, old, task["oldCall"], era="old")
        target = verify(task, new, task["newCall"])
        candidate = verify(task, new, task["oldCall"])
        assert valid["passed"] and target["passed"] and candidate["matchesOldSyntax"]
        assert candidate["passed"] == (task["oldCall"] == task["newCall"])
        counts["tasks"] += 1
        counts["migrated"] += int(not candidate["passed"])
        counts["runtime_checks"] += sum(item["checks"] for item in [valid, target, candidate])
        for era, text in [("old", old), ("new", new)]:
            counts.update(mutate_calls(task, era, text))
    assert counts["tasks"] == 87 and counts["migrated"] == 23
    assert counts["runtime_checks"] == 783
    assert counts["missing"] == counts["unknown_kw"] == 174
    return counts


if __name__ == "__main__":
    if "--cache" in sys.argv:
        idx = sys.argv.index("--cache")
        ROOT = Path(sys.argv[idx+1])
        del sys.argv[idx:idx+2]
    result = unittest.main(exit=False)
    if not result.result.wasSuccessful():
        raise SystemExit(1)
    if ROOT is not None:
        print(json.dumps(audit_sources(ROOT), indent=2))

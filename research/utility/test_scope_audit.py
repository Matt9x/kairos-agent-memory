"""Offline regression and supplementary static checks; no third-party code runs."""
import argparse
import ast
import json
import sys
import unittest
import warnings
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import scope_audit as subject


class UnitChecks(unittest.TestCase):
    def omitted(self, signature, call):
        fn = subject.locate("def f(" + signature + "): pass", "f")
        return subject.omitted(fn, call, "f")

    def compare(self, old, new, call):
        a, x = self.omitted(old, call)
        b, y = self.omitted(new, call)
        return subject.compare_defaults(a, b, x, y)

    def test_supplied_defaults_do_not_count(self):
        self.assertEqual(self.compare("a=1,b=2", "a=4,b=6", "api(x,b=y)"), [])

    def test_match_same_name_with_distinct_types(self):
        rows = self.compare("x,/,*,y=False", "x,/,*,y=0", "api(v)")
        self.assertEqual(len(rows), 1)
        self.assertEqual((rows[0]["old"]["type"], rows[0]["new"]["type"]), ("bool", "int"))

    def test_no_eval_and_separate_one_sided_defaults(self):
        old = "x,y=never_run(),z=1"
        new = "x,*,y=None,b=4"
        rows = self.compare(old, new, "api(v)")
        self.assertEqual([(r["parameter"],r["kind"]) for r in rows],
                         [("b", "added"), ("y", "expression"), ("z", "removed")])

    def test_diff_ignores_docstring_and_whitespace(self):
        fn = subject.locate("def f(a):\n 'old'\n return a + 1", "f")
        other = subject.locate("def f(a):\n 'new'\n # comment\n return a+1", "f")
        self.assertEqual(subject.body_info(fn), subject.body_info(other))

    def test_method_bound_receiver_removed(self):
        fn = subject.locate("class M:\n def f(self,x=1,*,y=None): pass", "M.f")
        omitted, names = subject.omitted(fn, "api(v)", "M.f")
        self.assertEqual(names, {"x"})
        self.assertEqual(list(omitted), ["y"])

    def test_overloads_excluded(self):
        with self.assertRaises(ValueError):
            subject.locate("def f(): pass\ndef f(x=1): pass", "f")


def direct_warnings(fn):
    """Identify an explicit warning as the first non-docstring statement only."""
    body=fn.body[1:] if ast.get_docstring(fn,clean=False) is not None else fn.body
    if not body or not isinstance(body[0],ast.Expr):
        return []
    call=body[0].value
    if not isinstance(call,ast.Call) or subject.leaf(call.func)!="warn":
        return []
    return [(call.lineno,call.end_lineno,subject.leaf(k.value))
            for k in call.keywords if k.arg=="category"]


def static_examples(library,cache):
    """Exploratory cases selected after the main static counts, with pinned line checks."""
    binding=subject.load_helper(library,"binding")
    index={r["id"]:r for r in json.loads(subject.pinned(library,"data/tasks.json"))}
    for key,old_line,new_line,warning in [
        ("sci-24",1093,1389,[(1425,1431,"DeprecationWarning")]),
        ("b-pydantic-copy",627,1460,[(1490,1495,"PydanticDeprecatedSince20")]),
        ("b-starlette-file",286,292,[]),
    ]:
        task = index[key]
        texts = [binding.load_pinned(cache, task[k]).decode("utf-8-sig") for k in ("old","new")]
        old,new=[subject.locate(t,task["symbol"]) for t in texts]
        subject.check((old.lineno,new.lineno)==(old_line,new_line),"Wrong definitions")
        subject.check(not direct_warnings(old) and direct_warnings(new)==warning,"Direct warning mismatch")
        if key=="b-starlette-file":
            skipped,bound = subject.omitted(new,task["oldCall"],task["symbol"])
            subject.check("method" not in bound and isinstance(skipped["method"],ast.Constant)
                          and skipped["method"].value is None and skipped["method"].lineno==301,
                          "Expected omitted method")
            branch=next(n for n in new.body if isinstance(n,ast.If))
            subject.check((branch.lineno,branch.end_lineno)==(307,311)
                          and subject.syntax(branch.test)==subject.syntax(ast.parse("method is not None", mode="eval").body)
                          and any(isinstance(c,ast.Call) and subject.leaf(c.func)=="warn" for c in ast.walk(branch)),
                          "Expected a guarded warning")
            subject.check(not any(isinstance(n,ast.Name) and n.id=="method" and isinstance(n.ctx,ast.Store)
                                  and n.lineno<branch.lineno for n in ast.walk(new)),"Earlier assignment")
        print(key,"declaration and warning structure checked")


if __name__=="__main__":
    p=argparse.ArgumentParser()
    p.add_argument("--library",type=Path,default=HERE)
    p.add_argument("--cache",type=Path)
    args=p.parse_args()
    report=unittest.main(argv=[sys.argv[0]],exit=False)
    if not report.result.wasSuccessful():
        raise SystemExit(1)
    if args.cache:
        with warnings.catch_warnings():
            warnings.simplefilter("ignore",SyntaxWarning)
            static_examples(args.library,args.cache)

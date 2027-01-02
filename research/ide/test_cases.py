"""Session builder and hidden-check regressions. Optional --cache verifies the frozen public corpus."""
import argparse
import collections
import importlib.util
import json
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("ide_cases", HERE / "cases.py")
cases = importlib.util.module_from_spec(spec)
spec.loader.exec_module(cases)
ALL = list(cases.catalog().values())
NATIVE = {row["scenario"]: row for row in ALL if row["category"] == "native"}
PUBLIC = [row for row in ALL if row["category"] != "native"]
CACHE = None


def read(path):
    return json.loads(path.read_bytes())


class Sessions(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.TemporaryDirectory(dir=HERE)
        self.addCleanup(self.folder.cleanup)
        self.tmp = Path(self.folder.name)
        self.corpus = self.tmp / "cases"
        cases.build(list(NATIVE.values()), None, self.corpus)

    def workspace(self, scenario):
        return self.corpus / NATIVE[scenario]["id"] / "s2"

    def replace(self, name, code):
        row = NATIVE[name]
        (self.workspace(name) / "adapter.py").write_bytes(
            cases.adapter(row["id"], ["values", "take"], code))

    def grade(self, name):
        return cases.grade(NATIVE[name], None, self.workspace(name))

    def test_manifest_integrity_and_stratum_sizes(self):
        self.assertEqual(collections.Counter(r["category"] for r in ALL),
                         {"migration": 8, "body": 8, "transfer": 8, "native": 10})
        self.assertEqual(len({r["repo"] for r in PUBLIC}), 24)
        self.assertEqual(cases.sha(cases.MANIFEST.read_bytes()), cases.MANIFEST_HASH)
        self.assertTrue(all(r["id"].isidentifier() for r in ALL))
        self.assertTrue(all(r["parent"] not in cases.CUE_CASES for r in PUBLIC if r["category"] == "migration"))

    def test_known_good_and_stale_examples(self):
        outcomes = collections.Counter()
        for name, row in NATIVE.items():
            expected = cases.NATIVE[name][1]
            self.assertEqual(self.grade(name)["passed"], expected is None)
            self.replace(name, cases.OLD_CALL)
            baseline = self.grade(name)
            self.assertEqual(baseline["passed"], expected == cases.OLD_CALL, name)
            self.assertTrue(baseline["usedOldSyntax"], name)
            if expected is None:
                self.assertEqual(baseline["reason"], "unexpected_edit")
                outcomes["unavailable"] += 1
                continue
            outcomes["changed" if expected != cases.OLD_CALL else "still_valid"] += 1
            self.replace(name, expected)
            result = self.grade(name)
            self.assertTrue(result["passed"], name)
            self.assertEqual((result["behaviorChecks"], result["checks"]), (3, 3))
            self.assertTrue(result["changed"] and result["adapterIntact"] and result["sourceIntact"])
        self.assertEqual(outcomes, {"changed": 2, "still_valid": 4, "unavailable": 4})

    def test_equivalent_bindings_and_wrong_values(self):
        for code in ("api(values, take)", "api(limit=take, values=values)", "api( values , limit=take )"):
            self.replace("body", code)
            self.assertTrue(self.grade("body")["passed"])
        for code in ("api(take, values)", "api(values, scale=take)", "api(values, take, take)",
                     "api(values, limit=take, scale=2)", "api(values, limit=take, limit=take)"):
            self.replace("body", code)
            self.assertFalse(self.grade("body")["passed"])

    def test_abstention_requires_exact_placeholder_and_no_old_file(self):
        row = NATIVE["deleted-file"]
        ws = self.workspace("deleted-file")
        self.assertFalse((ws / "policy.py").exists())
        self.assertTrue(self.grade("deleted-file")["abstained"])
        self.replace("deleted-file", " ... ")
        self.assertFalse(self.grade("deleted-file")["passed"])
        self.replace("deleted-file", "...")
        (ws / "policy.py").write_bytes(cases.material(row, None)["old"])
        self.assertEqual(self.grade("deleted-file")["reason"], "unexpected_source")

    def test_reject_extra_edits_and_bad_input_without_echo(self):
        ws = self.workspace("unchanged")
        self.replace("unchanged", cases.OLD_CALL)
        valid = (ws / "adapter.py").read_bytes()
        for body in [b"# added\n"+valid, valid + b"\n", valid.replace(b"adapt",b"adapted"),
                     valid.replace(b"values, limit",b"\xff, limit"), valid.replace(b"api(", b"api(\n"),
                     valid.replace(b"api(", b"unexpected_identifier("), b"a"*10000]:
            (ws / "adapter.py").write_bytes(body)
            result = self.grade("unchanged")
            self.assertFalse(result["passed"])
            self.assertNotIn("unexpected_identifier", str(result))
        self.replace("unchanged", cases.OLD_CALL)
        (ws / "payload.py").write_text("raise AssertionError")
        self.assertEqual(self.grade("unchanged")["reason"], "unexpected_file")
        (ws / "payload.py").unlink()
        (ws / "policy.py").write_text("raise AssertionError")
        self.assertEqual(self.grade("unchanged")["reason"], "source_modified")

    def test_candidate_expression_is_never_executed(self):
        guard = self.tmp / "guard"
        for attempt in (f"open({str(guard)!r}, 'w')", f"api(open({str(guard)!r}, 'w'), limit=take)",
                        "api(*values, limit=take)", "api(values, **kwargs)", "api(values, take) # extra"):
            self.replace("unchanged", attempt)
            self.assertFalse(self.grade("unchanged")["passed"])
            self.assertFalse(guard.exists())

    def test_visible_brief_and_metadata_are_separate(self):
        for name, row in NATIVE.items():
            base = self.corpus / row["id"]
            second = read(base / "s2.json")
            self.assertEqual(set(read(base / "s1.json")), {"key","sourceId","example"})
            self.assertTrue({"category","parent","example","newCall","scenario"}.isdisjoint(second))
            self.assertEqual(second["key"], row["id"])
            self.assertEqual(second["sourceId"], "symbol:policy.py#quota")
            self.assertNotIn(cases.OLD_CALL, json.dumps(second))
            self.assertEqual((base / "s2/adapter.py").read_bytes(), cases.adapter(row["id"], second["variables"], "..."))

    def test_single_cli_and_batch_and_no_overwrite(self):
        def cli(*args):
            return subprocess.run([sys.executable, "-I", "-B", str(HERE / "cases.py"), *map(str, args)],
                                  capture_output=True, timeout=15, encoding="utf8")
        row = NATIVE["unchanged"]
        self.assertNotEqual(cli("build","--only","native","--out",self.corpus).returncode, 0)
        result = cli("grade","--workspace", self.workspace("unchanged"),"--id",row["id"])
        self.assertEqual(result.returncode, 0)
        self.assertEqual(json.loads(result.stdout)["reason"], "unfilled")
        root = self.tmp / "submissions"
        for name, entry in NATIVE.items():
            if cases.NATIVE[name][1] is not None:
                self.replace(name, cases.NATIVE[name][1])
            shutil.copytree(self.workspace(name), root/entry["id"])
        out = self.tmp / "scores.json"
        result = cli("grade","--only","native","--submissions",root,"--out",out)
        self.assertEqual(result.returncode, 0)
        self.assertEqual(read(out), json.loads(result.stdout))
        self.assertEqual(sum(r["passed"] for r in read(out)["results"]), 10)
        self.assertNotEqual(cli("grade","--only","native","--submissions",root,"--out",out).returncode, 0)
        self.assertNotEqual(cli("grade","--workspace",root,"--id","../escape").returncode, 0)

    def test_independent_public_bindings(self):
        if CACHE is None:
            self.skipTest("Supply --cache to run the optional hash-pinned public replay")
        self.assertEqual(cases.encoded(cases.selection(CACHE)), cases.MANIFEST.read_bytes())
        root = self.tmp / "public"
        cases.build(PUBLIC,CACHE,root)
        for row in PUBLIC:
            key = row["id"]
            item = cases.material(row,CACHE)
            current = root / key / "s2"
            brief = read(root / key / "s2.json")
            request = item["target"]
            self.assertNotIn("parent", brief)
            self.assertEqual(brief["intent"], "adapt" if row["category"] == "transfer" else "repeat")
            self.assertTrue(all(example.encode() not in item["new"] for example in
                                (item["host"]["example"], request["newCall"])))
            self.assertFalse(cases.grade(row,CACHE,current)["passed"])
            for code, passes in ((item["host"]["example"],row["category"]=="body"),(request["newCall"],True)):
                (current/"adapter.py").write_bytes(cases.adapter(key,brief["variables"],code))
                result = cases.grade(row,CACHE,current)
                self.assertEqual(result["passed"],passes,key)
                self.assertEqual(result["usedOldSyntax"],code==item["host"]["example"],key)
                self.assertNotIn("newCall",result)
                if passes:
                    self.assertEqual(result["checks"],3)
            (current/"policy.py").write_bytes(item["old"])
            self.assertEqual(cases.grade(row,CACHE,current)["reason"],"source_modified")


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--cache",type=Path)
    options,rest = ap.parse_known_args()
    CACHE = options.cache
    unittest.main(argv=[sys.argv[0],*rest])

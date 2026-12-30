"""Synthetic-only tests for the public IDE scoring contract. No model records."""
import hashlib
import importlib.util
import itertools
import json
import math
from pathlib import Path
import random
import subprocess
import sys
import tempfile
import unittest

import numpy as np

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("ide_analysis", HERE / "analyze.py")
analysis = importlib.util.module_from_spec(spec)
spec.loader.exec_module(analysis)
MARKER = "OMITTED_SYNTHETIC_FIELD"


def synthetic():
    cases = sorted(analysis.public_cases().values(), key=lambda c: c["repo"])
    result = []
    for i, case in enumerate(cases):
        for trial, (model, seed) in enumerate(itertools.product(analysis.MODELS, analysis.SEEDS)):
            for arm in analysis.ARMS:
                success = {
                    "current": i < 16,
                    "binding": i < 12 or i >= 16,
                    "symbol": False,
                    "mapped": model == analysis.MODELS[0],
                    "mapped_plus": seed == analysis.SEEDS[0] or model == analysis.MODELS[0],
                }[arm]
                token_cost = (100 if success else 50) if arm == "current" else 60
                migration = case["category"] == "migration"
                delivered = arm == "symbol" and trial < 2 or arm == "binding"
                result.append(dict(
                    id=case["id"], repo=case["repo"], category=case["category"],
                    arm=arm, model=model, seed=seed, client="vscode",
                    passed=success, applied=success or trial != 3,
                    usedOldSyntax=arm == "symbol" and migration and trial != 2,
                    evidence=arm != "symbol", delivered=delivered,
                    exampleUsed=(True if trial == 0 else None) if delivered else False,
                    tokens=token_cost, inputTokens=token_cost-10, outputTokens=10,
                    deliveryMs=1.5, modelMs=20, elapsedMs=100 + 4*i + trial - 5*(arm == "binding"),
                    extra={"ignored": MARKER},
                ))
    return result


class AnalysisTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.summary = analysis.analyze(synthetic())

    def test_balanced_roster_and_strata(self):
        full = self.summary
        self.assertEqual((full["rows"], full["pairs"], full["repositories"]), (480, 96, 24))
        self.assertEqual(set(full["comparisons"]), {
            "binding_vs_current", "binding_vs_symbol", "mapped_plus_vs_mapped", "mapped_plus_vs_binding",
        })
        self.assertEqual(set(full["bySeed"]), {"30101", "30102"})
        self.assertEqual(set(full["byCategory"]), {"body", "migration", "transfer"})
        self.assertEqual(set(full["byModel"]), set(analysis.MODELS))
        for model, m in full["byModel"].items():
            self.assertEqual(m["pairs"], 48)
            self.assertEqual(m["arms"]["mapped"]["passed"], 48 if model == analysis.MODELS[0] else 0)
        for seed, s in full["bySeed"].items():
            self.assertEqual(s["arms"]["mapped_plus"]["passed"], 48 if seed == "30101" else 24)
        for cat, s in full["byCategory"].items():
            self.assertEqual((s["pairs"], s["repositories"]), (32, 8))
            metric = s["arms"]["symbol"]["migrationOldSyntaxRate"]
            self.assertEqual(metric, .75 if cat == "migration" else None)

    def test_pairing_preserves_previously_failing_attempt_costs(self):
        full = self.summary
        current, proposal = (full["arms"][arm] for arm in ["current", "binding"])
        self.assertEqual((current["passed"], current["tokens"], current["perSuccess"]), (64, 8000, 125.))
        self.assertEqual((proposal["passed"], proposal["tokens"], proposal["perSuccess"]), (80, 5760, 72.))
        pair = full["comparisons"]["binding_vs_current"]
        self.assertEqual((pair["wins"],pair["losses"],pair["ties"]), (32,16,48))
        self.assertAlmostEqual(pair["passDelta"]["estimate"], 1/6)
        self.assertAlmostEqual(pair["costRatio"]["estimate"], 72/125)
        self.assertAlmostEqual(pair["tokenSaving"]["estimate"], 1-72/125)

    def test_repository_bootstrap_independent_frequency_check(self):
        # Reconstruct the distribution directly from 24 repository outcomes.
        # Repeated seed/model records are intentionally not sampled separately.
        rng = np.random.default_rng(12071)
        counts = np.asarray([np.bincount(draw,minlength=24)
                             for draw in rng.integers(0,24,size=(10_000,24))])
        diffs = (counts[:,16:].sum(1) - counts[:,12:16].sum(1))/24
        pair = self.summary["comparisons"]["binding_vs_current"]
        np.testing.assert_allclose(pair["passDelta"]["ci95"],np.quantile(diffs,[.025,.975]))
        now = counts[:,:16].sum(1)
        new = counts[:,:12].sum(1) + counts[:,16:].sum(1)
        expected = ((24*60)/new) / ((now*100+(24-now)*50)/now)
        np.testing.assert_allclose(pair["costRatio"]["ci95"],np.quantile(expected,[.025,.975]))
        self.assertEqual(pair["passDelta"]["validResamples"], 10000)

    def test_timing_and_order_invariance(self):
        rows = synthetic()
        random.Random(37).shuffle(rows)
        report = analysis.analyze(rows)
        self.assertEqual(report, self.summary)
        self.assertNotIn(MARKER,json.dumps(report))
        arms = report["arms"]
        self.assertEqual(arms["current"]["elapsedMs"], {"mean":147.5,"median":147.5,"p95":191.})
        pair = report["comparisons"]["binding_vs_current"]
        for field in ("elapsedDeltaMs","medianElapsedDeltaMs","p95ElapsedDeltaMs"):
            self.assertEqual(pair[field], {"estimate":-5., "ci95":[-5.,-5.], "validResamples":10000})
        self.assertEqual(pair["modelDeltaMs"]["estimate"],0)
        self.assertEqual(pair["deliveryDeltaMs"]["estimate"],0)

    def test_unknown_reuse_and_syntax_overlap(self):
        group = self.summary["arms"]["symbol"]
        self.assertEqual(group["delivered"], 48)
        self.assertEqual(group["exampleUsed"], 24)
        self.assertEqual(group["exampleUsedUnknown"], 24)
        self.assertEqual(group["deliveredUseKnown"], 24)
        self.assertEqual(group["useAmongKnownDelivered"],1)
        self.assertIsNone(self.summary["arms"]["current"]["useAmongKnownDelivered"])
        self.assertEqual(group["migrationOldSyntaxErrors"], 24)
        self.assertEqual(group["migrationErrorWithDelivery"],16)
        self.assertEqual(group["migrationErrorWithoutDelivery"],8)
        self.assertEqual(group["migrationErrorWithExplicitUse"],8)
        self.assertEqual(group["migrationErrorApplied"],16)

    def test_zero_success_rare_success_and_zero_cost(self):
        self.assertIsNone(self.summary["arms"]["symbol"]["perSuccess"])
        skip = {"estimate":None,"ci95":None,"validResamples":0}
        self.assertEqual(self.summary["comparisons"]["binding_vs_symbol"]["costRatio"],skip)
        rows = synthetic()
        for row in rows:
            if row["arm"]=="current":
                row.update(tokens=0,inputTokens=0,outputTokens=0)
            if row["arm"]=="symbol":
                row.update(passed=row["id"]==rows[0]["id"],usedOldSyntax=False,applied=True)
        pairs = analysis.analyze(rows)["comparisons"]
        self.assertEqual(pairs["binding_vs_current"]["tokenSaving"],skip)
        rare = pairs["binding_vs_symbol"]["costRatio"]
        self.assertGreater(rare["estimate"],0)
        self.assertIsNone(rare["ci95"])
        self.assertLess(rare["validResamples"], 10000)
        self.assertGreater(rare["validResamples"], 0)
        json.dumps(pairs, allow_nan=False)

    def test_invalid_membership_schemas_and_totals(self):
        data = synthetic()
        for field,bad in [
            ("arm","invented"),("model","other"),("client","other"),
            ("repo","incorrect/repo"),("category","native"),("id","unknown"),
            ("seed",True),("seed",30101.0),("seed",1),("exampleUsed","false"),
            ("passed",1),("delivered",1),("usedOldSyntax",0),("evidence",None),
            ("inputTokens",.5),("outputTokens",-1),("tokens",121),("tokens",False),
            ("elapsedMs",-1),("deliveryMs",math.nan),("modelMs",math.inf),
            ("modelMs",True),("modelMs","4.3"),
        ]:
            with self.subTest(field=field,value=bad):
                with self.assertRaises(ValueError):
                    analysis.validate([{**data[0],field:bad},*data[1:]])
        for replacement in ({"passed":True,"applied":False},{"delivered":False,"exampleUsed":True}):
            with self.assertRaises(ValueError):
                analysis.validate([{**data[0],**replacement},*data[1:]])
        with self.assertRaisesRegex(ValueError,"required_fields"):
            analysis.validate([{k:v for k,v in data[0].items() if k!="evidence"},*data[1:]])

    def test_duplicate_or_incomplete_roster(self):
        rows=synthetic()
        for bad in [rows[:-1],rows[20:],rows[1:]+rows[:0],[r for r in rows if r["seed"]!=30101]]:
            with self.assertRaisesRegex(ValueError,"incomplete_roster"):
                analysis.validate(bad)
        for bad in [rows[1:]+[rows[1]],rows+[rows[0]]]:
            with self.assertRaisesRegex(ValueError,"duplicate_assignment"):
                analysis.validate(bad)
        with self.assertRaisesRegex(ValueError,"invalid_json_line_1"):
            list(analysis._parse(b'{"id":"x","id":"y"}'))

    def test_cli_rejects_invalid_and_refuses_overwrite(self):
        with tempfile.TemporaryDirectory(dir=HERE) as directory:
            work=Path(directory)
            source=work/"run.jsonl"
            target=work/"output.json"
            def invoke():
                return subprocess.run([sys.executable,"-I","-B",str(HERE/"analyze.py"),
                                       "--input",str(source),"--out",str(target)],
                                      capture_output=True,encoding="utf8",timeout=60)
            source.write_bytes((MARKER+"\n").encode())
            failed=invoke()
            self.assertNotEqual(failed.returncode,0)
            self.assertFalse(target.exists())
            self.assertNotIn(MARKER,failed.stderr)
            source.write_bytes(("".join(json.dumps(r)+"\n" for r in synthetic())).encode())
            healthy=invoke()
            self.assertEqual(healthy.returncode,0,healthy.stderr)
            info=json.loads(healthy.stdout)
            raw=target.read_bytes()
            self.assertEqual(info["sha256"], hashlib.sha256(raw).hexdigest())
            report=json.loads(raw)
            self.assertEqual(report["inputSha256"], hashlib.sha256(source.read_bytes()).hexdigest())
            self.assertEqual(report["arms"],self.summary["arms"])
            self.assertNotIn(MARKER,raw.decode())
            self.assertNotEqual(invoke().returncode,0)
            self.assertEqual(raw,target.read_bytes())


if __name__=="__main__":
    unittest.main()

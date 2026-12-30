"""Offline synthetic-only checks of effect_analysis.py, without IDE or observed task inputs."""
import contextlib
import hashlib
import importlib.util
import io
import itertools
import json
from pathlib import Path
import random
import sys
import unittest
from unittest import mock

MODULE = Path(__file__).with_name("effect_analysis.py")
SPEC = importlib.util.spec_from_file_location("ide_effects", MODULE)
effects = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(effects)


def synthetic():
    rows = []
    conditions = itertools.product(effects.MODELS, effects.SEEDS, effects.ARMS)
    for pair, (model, seed, arm) in enumerate(conditions, 1):
        for i in range(30):
            category = "migration" if i < 14 else "body" if i < 22 else "transfer"
            passed = {"push": i < 6 or i >= 22, "no_context": 6 <= i < 14, "forced": False,
                      "discretionary": i % 2 == 0, "product": True}[arm]
            inspected = arm == "forced" or (arm == "discretionary" and i % 2 == 0)
            context = inspected or arm in ("push", "product")
            applied = passed or i % 2 == 0
            proposed = i in (6, 7) and not passed
            extra = 20 if arm == "push" and i < 6 else 0
            rows.append(dict(
                pair=pair, id=f"case{i}", repo=f"r{0 if i < 6 else i:02}", category=category,
                model=model, seed=seed, arm=arm, passed=passed, applied=applied,
                delivered=context and category != "migration", evidence=context, inspected=inspected,
                calls=1+int(inspected), tokens=80+extra, inputTokens=60+extra, outputTokens=20,
                elapsedMs=100+i+(5 if arm == "push" else 0)-extra/2,
                proposalOld=proposed, usedOldSyntax=applied and proposed,
                reason="synthetic_reason", extra="ignored_marker"))
    return rows


def independent_interval(values):
    values.sort()
    def q(position):
        point = (len(values)-1) * position
        i = int(point)
        return values[i] * (i+1-point) + values[i+1] * (point-i)
    return [q(.025), q(.975)]


class EffectTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.summary = effects.analyze(synthetic())

    def test_roster_and_descriptive_slices(self):
        full = self.summary
        self.assertEqual((full["rows"], full["pairs"], full["repositories"], full["tasks"]), (600, 120, 25, 30))
        self.assertEqual(full["reusable"]["pairs"], 64)
        for name, n in [("migration", 56), ("body", 32), ("transfer", 32)]:
            piece = full["byCategory"][name]
            self.assertEqual(piece["pairs"], n)
            self.assertEqual("comparisons" in piece, name == "migration")
        for piece in full["byModel"].values():
            self.assertEqual(piece["arms"]["push"]["n"], 60)
            self.assertNotIn("comparisons", piece)
        for piece in (full, full["reusable"], full["byCategory"]["migration"]):
            self.assertEqual(set(piece["arms"]), set(effects.ARMS))
            self.assertEqual(set(piece["comparisons"]), {"push_vs_" + k for k in ("forced", "no_context", "discretionary")})
        self.assertNotIn("ignored_marker", json.dumps(full))
        self.assertNotIn("synthetic_reason", json.dumps(full))

    def test_costs_misuse_and_inspection(self):
        arms = self.summary["arms"]
        push = arms["push"]
        self.assertEqual((push["passed"], push["tokens"], push["perSuccess"]), (56, 10080, 180))
        self.assertEqual((push["appliedErrors"], push["rejected"]), (32, 32))
        self.assertEqual((push["migrationOldProposals"], push["migrationOldSyntaxErrors"]), (8, 4))
        self.assertEqual(push["migrationOldSyntaxRate"], 4/56)
        self.assertEqual((push["delivered"], push["evidence"]), (64, 120))
        self.assertEqual(push["elapsedMs"], dict(mean=117.5, median=119.5))
        self.assertEqual((arms["discretionary"]["inspected"], arms["discretionary"]["calls"]), (60, 180))
        self.assertEqual(arms["discretionary"]["inspectedRate"], .5)
        self.assertIsNone(self.summary["reusable"]["arms"]["push"]["migrationOldSyntaxRate"])

    def test_paired_observation_and_repository_estimands(self):
        result = self.summary["comparisons"]["push_vs_no_context"]
        self.assertEqual((result["wins"], result["losses"], result["ties"]), (56, 32, 32))
        self.assertEqual((result["bothPass"], result["bothFail"]), (0, 32))
        self.assertAlmostEqual(result["rawPassDelta"]["estimate"], .2)
        self.assertAlmostEqual(result["passDelta"]["estimate"], .04)
        self.assertEqual(result["totalTokenDelta"]["estimate"], 480)
        self.assertAlmostEqual(result["costRatio"]["estimate"], .6)
        self.assertEqual(result["elapsedDeltaMs"]["estimate"], 3)

    def test_unequal_clusters_against_direct_resampling(self):
        # One 6-task repository, then 24 single-task repositories.
        # The first repository and last eight win, the next eight lose.
        rng = random.Random(71031)
        equal, raw, cost, tokens, delays = [], [], [], [], []
        for _ in range(10_000):
            indices = sorted(rng.randrange(25) for _ in range(25))
            a = indices.count(0)
            b = sum(1 <= i <= 8 for i in indices)
            c = sum(i >= 17 for i in indices)
            n = 25 + 5*a
            equal.append((a+c-b) / 25)
            raw.append((6*a+c-b) / n)
            tokens.append((120 * 6*a * 20) / n)
            delays.append(5 - 10*6*a / n)
            if b and (6*a+c):
                cost.append((80*n+120*a)*b / (80*n*(6*a+c)))
        result = self.summary["comparisons"]["push_vs_no_context"]
        for field, values in [("rawPassDelta", raw), ("passDelta", equal), ("totalTokenDelta", tokens),
                              ("costRatio", cost), ("elapsedDeltaMs", delays)]:
            self.assertEqual(result[field]["validResamples"], len(values))
            if len(values) == 10_000:
                for x, y in zip(result[field]["ci95"], independent_interval(values)):
                    self.assertAlmostEqual(x, y)
            else:
                self.assertIsNone(result[field]["ci95"])

    def test_incomplete_or_undefined_ratios(self):
        self.assertIsNone(self.summary["arms"]["forced"]["perSuccess"])
        self.assertEqual(self.summary["comparisons"]["push_vs_forced"]["costRatio"],
                         {"estimate": None, "ci95": None, "validResamples": 0})
        few = self.summary["byCategory"]["migration"]["comparisons"]["push_vs_no_context"]["costRatio"]
        self.assertIsNotNone(few["estimate"])
        self.assertIsNone(few["ci95"])
        self.assertTrue(0 < few["validResamples"] < 10000)
        rows = synthetic()
        for row in rows:
            if row["arm"] == "no_context":
                row.update(tokens=0, inputTokens=0, outputTokens=0)
        group = effects.groups(effects.validate(rows), "arm")
        result = effects.compare(group["push"], group["no_context"])
        self.assertIsNone(result["costRatio"]["estimate"])
        self.assertIsNone(result["costRatio"]["ci95"])

    def test_order_invariance(self):
        rows = synthetic()
        random.Random(55).shuffle(rows)
        self.assertEqual(effects.analyze(rows), self.summary)

    def test_reject_missing_duplicate_and_relabelled_tasks(self):
        rows = synthetic()
        for bad in (rows[:-1], rows+[rows[0]], rows[30:], [r for r in rows if r["id"] != "case0"]):
            with self.assertRaises(ValueError):
                effects.validate(bad)
        for change in (dict(repo="another"), dict(category="transfer"), dict(id="duplicate"),
                       dict(pair=2), dict(pair=0), dict(model="unknown"), dict(arm="unknown"),
                       dict(seed=False), dict(seed=40113), dict(id=" ")):
            with self.subTest(change=change), self.assertRaises(ValueError):
                effects.validate([{**rows[0], **change}, *rows[1:]])
        for r in rows:
            if r["id"] == "case0":
                r["category"] = "transfer"
        with self.assertRaisesRegex(ValueError, "task_roster"):
            effects.validate(rows)

    def test_reject_bad_cost_flags_and_context(self):
        rows = synthetic()
        for change in (dict(tokens=79), dict(inputTokens=-10, outputTokens=90), dict(tokens=80.0),
                       dict(calls=False), dict(calls=0), dict(elapsedMs=-1), dict(elapsedMs=float("nan")),
                       dict(elapsedMs=float("inf")), dict(inspected=1), dict(inspected=True), dict(delivered=True),
                       dict(evidence=True), dict(passed=True, applied=False), dict(usedOldSyntax=True, passed=True)):
            with self.subTest(change=change), self.assertRaises(ValueError):
                effects.validate([{**rows[0], **change}, *rows[1:]])
        for index, change in ((31, dict(evidence=True)), (60, dict(inspected=False))):
            bad = rows.copy()
            bad[index] = {**bad[index], **change}
            with self.assertRaises(ValueError):
                effects.validate(bad)

    def test_json_and_exclusive_output_without_disk_writes(self):
        for raw in (b'{"a":1,"a":2}', b'bad', b'{}\n\n{}'):
            with self.assertRaisesRegex(ValueError, "invalid_json_line"):
                list(effects.parse(raw))
        raw = ("\n".join(map(json.dumps, synthetic())) + "\n").encode()
        args = ["effect_analysis.py", "--input", "in.jsonl", "--out", "new.json"]
        with mock.patch.object(sys, "argv", args), mock.patch.object(Path, "exists", return_value=True):
            with self.assertRaises(FileExistsError):
                effects.main()
        with mock.patch.object(sys, "argv", args), mock.patch.object(Path, "exists", return_value=False), \
                mock.patch.object(Path, "read_bytes", return_value=raw), mock.patch.object(Path, "open") as opened, \
                contextlib.redirect_stdout(io.StringIO()) as stdout:
            effects.main()
            opened.assert_called_once_with("xb")
            payload = opened.return_value.__enter__.return_value.write.call_args.args[0]
        self.assertEqual(json.loads(payload)["inputSha256"], hashlib.sha256(raw).hexdigest())
        self.assertEqual(json.loads(stdout.getvalue())["sha256"], hashlib.sha256(payload).hexdigest())


if __name__ == "__main__":
    unittest.main()
